begin;

-- AUTO 9 — Rappels et relances planifiés.
--
-- Reuses the existing automation_outbox delivery engine (claim / snapshot /
-- provider acceptance / ACK / NACK / quarantine) for every new rule. Nothing
-- in this migration enqueues anything: rules start disabled and only apply to
-- business facts that happen after their activation (no retroactive sends).
--
-- New pieces:
--   * outbox: dedup_key (one row per rule occurrence, enforced by a unique
--     index), channel (email | push), payload, cancellation columns;
--   * cancel_automation_outbox: settle a leased event as obsolete without
--     delivering it (rescheduled appointment, accepted quote, opt-out...);
--   * enqueue_automation_outbox: idempotent insert by dedup_key;
--   * automation_rule_settings: per-rule switch + activation timestamp;
--   * customers.email_opt_out_at / marketing_opt_out_at: customer consent;
--   * crm_push_subscriptions: Web Push endpoints of the owner's devices.

alter table public.automation_outbox
  add column if not exists dedup_key text,
  add column if not exists channel text not null default 'email',
  add column if not exists payload jsonb not null default '{}'::jsonb,
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancel_reason text;

alter table public.automation_outbox
  add constraint ck_automation_outbox_channel
    check (channel in ('email', 'push'));

alter table public.automation_outbox
  add constraint ck_automation_outbox_dedup_key
    check (dedup_key is null or (length(dedup_key) between 1 and 500));

alter table public.automation_outbox
  add constraint ck_automation_outbox_cancellation
    check (
      (cancelled_at is null and cancel_reason is null)
      or (cancelled_at is not null and processed_at is not null
          and provider_accepted_at is null
          and cancel_reason is not null and length(cancel_reason) <= 200)
    );

create unique index if not exists ux_automation_outbox_dedup_key
  on public.automation_outbox (business_id, dedup_key)
  where dedup_key is not null;

alter table public.automation_outbox
  drop constraint ck_automation_outbox_event_type;

alter table public.automation_outbox
  add constraint ck_automation_outbox_event_type
    check (
      event_type in (
        'review.requested.v1',
        'appointment.confirmed.v1',
        'owner.daily_digest.v1',
        'owner.previous_evening.v1',
        'owner.one_hour.v1',
        'owner.missing_date.v1',
        'appointment.reminder.v1',
        'calendar.booking_confirmed.v1',
        'quote.followup.v1',
        'customer.retention.v1'
      )
    );

alter table public.automation_outbox
  drop constraint ck_automation_outbox_event_reference;

alter table public.automation_outbox
  add constraint ck_automation_outbox_event_reference
    check (
      (
        event_type = 'review.requested.v1'
        and review_request_id is not null
        and appointment_id is null
      )
      or (
        event_type = 'appointment.confirmed.v1'
        and review_request_id is null
        and appointment_id is not null
      )
      or (
        event_type not in ('review.requested.v1', 'appointment.confirmed.v1')
        and review_request_id is null
        and appointment_id is null
        and dedup_key is not null
      )
    );

alter table public.automation_outbox
  add constraint ck_automation_outbox_push_owner_only
    check (channel = 'email' or event_type like 'owner.%');

-- delivery_review_url belongs only to review.requested.v1 (unchanged rule,
-- generalized from "appointment.confirmed.v1" to every other event type).
alter table public.automation_outbox
  drop constraint ck_automation_outbox_delivery_snapshot;

alter table public.automation_outbox
  add constraint ck_automation_outbox_delivery_snapshot
    check (
      (
        delivery_recipient_email is null
        and delivery_customer_name is null
        and delivery_review_url is null
        and delivery_sender_email is null
        and delivery_subject is null
        and delivery_text is null
        and delivery_html is null
      )
      or (
        delivery_recipient_email is not null
        and length(trim(delivery_recipient_email)) > 0
        and delivery_customer_name is not null
        and length(trim(delivery_customer_name)) > 0
        and delivery_sender_email is not null
        and length(trim(delivery_sender_email)) > 0
        and delivery_subject is not null
        and length(trim(delivery_subject)) > 0
        and delivery_text is not null
        and length(delivery_text) > 0
        and delivery_html is not null
        and length(delivery_html) > 0
        and (
          (event_type = 'review.requested.v1'
            and delivery_review_url is not null
            and length(trim(delivery_review_url)) > 0)
          or (event_type <> 'review.requested.v1'
            and delivery_review_url is null)
        )
      )
    );

alter table public.automation_outbox
  drop constraint ck_automation_outbox_acceptance_requires_snapshot;

alter table public.automation_outbox
  add constraint ck_automation_outbox_acceptance_requires_snapshot
    check (
      provider_accepted_at is null
      or (
        delivery_recipient_email is not null
        and delivery_customer_name is not null
        and delivery_sender_email is not null
        and delivery_subject is not null
        and delivery_text is not null
        and delivery_html is not null
        and (
          (event_type = 'review.requested.v1' and delivery_review_url is not null)
          or (event_type <> 'review.requested.v1' and delivery_review_url is null)
        )
      )
    );

-- Snapshot RPC: same body as migration 036, generalized review_url rule.
create or replace function public.record_automation_outbox_delivery_snapshot(
  p_business_id uuid,
  p_outbox_id uuid,
  p_lease_token uuid,
  p_recipient_email text,
  p_customer_name text,
  p_review_url text,
  p_sender_email text,
  p_subject text,
  p_text text,
  p_html text
)
returns public.automation_outbox
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_outbox public.automation_outbox;
  v_recipient_email text;
  v_customer_name text;
  v_review_url text;
  v_sender_email text;
  v_subject text;
  v_text text;
  v_html text;
begin
  if p_business_id is null
     or p_outbox_id is null
     or p_lease_token is null then
    raise exception using
      errcode = '22023',
      message = 'business_id, outbox_id and lease_token are required';
  end if;

  v_recipient_email := nullif(trim(p_recipient_email), '');
  v_customer_name := nullif(trim(p_customer_name), '');
  v_review_url := nullif(trim(p_review_url), '');
  v_sender_email := nullif(trim(p_sender_email), '');
  v_subject := nullif(trim(p_subject), '');
  v_text := nullif(p_text, '');
  v_html := nullif(p_html, '');

  if v_recipient_email is null
     or v_customer_name is null
     or v_sender_email is null
     or v_subject is null
     or v_text is null
     or v_html is null then
    raise exception using
      errcode = '22023',
      message = 'delivery snapshot fields are required';
  end if;

  if length(v_recipient_email) > 500
     or length(v_customer_name) > 500
     or length(coalesce(v_review_url, '')) > 2000
     or length(v_sender_email) > 500
     or length(v_subject) > 1000
     or length(v_text) > 20000
     or length(v_html) > 100000 then
    raise exception using
      errcode = '22023',
      message = 'delivery snapshot field is too long';
  end if;

  select *
    into v_outbox
    from public.automation_outbox
   where business_id = p_business_id
     and id = p_outbox_id
   for update;

  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'Outbox event not found';
  end if;

  if v_outbox.processed_at is not null
     or v_outbox.quarantined_at is not null then
    raise exception using
      errcode = '40001',
      message = 'Outbox event is already terminal';
  end if;

  if v_outbox.provider_accepted_at is not null then
    raise exception using
      errcode = '40001',
      message = 'Provider acceptance already exists';
  end if;

  if v_outbox.lease_token is distinct from p_lease_token
     or v_outbox.leased_until is null
     or v_outbox.leased_until <= now() then
    raise exception using
      errcode = '40001',
      message = 'Outbox lease is not owned or has expired';
  end if;

  if v_outbox.event_type = 'review.requested.v1'
     and v_review_url is null then
    raise exception using
      errcode = '22023',
      message = 'review_url is required for review.requested.v1';
  end if;

  if v_outbox.event_type <> 'review.requested.v1'
     and v_review_url is not null then
    raise exception using
      errcode = '22023',
      message = format('review_url must be null for %s', v_outbox.event_type);
  end if;

  if v_outbox.delivery_recipient_email is not null then
    if v_outbox.delivery_recipient_email is distinct from v_recipient_email
       or v_outbox.delivery_customer_name is distinct from v_customer_name
       or v_outbox.delivery_review_url is distinct from v_review_url
       or v_outbox.delivery_sender_email is distinct from v_sender_email
       or v_outbox.delivery_subject is distinct from v_subject
       or v_outbox.delivery_text is distinct from v_text
       or v_outbox.delivery_html is distinct from v_html then
      raise exception using
        errcode = '40001',
        message = 'Outbox delivery snapshot does not match';
    end if;

    return v_outbox;
  end if;

  update public.automation_outbox
     set delivery_recipient_email = v_recipient_email,
         delivery_customer_name = v_customer_name,
         delivery_review_url = v_review_url,
         delivery_sender_email = v_sender_email,
         delivery_subject = v_subject,
         delivery_text = v_text,
         delivery_html = v_html
   where business_id = p_business_id
     and id = p_outbox_id
  returning * into v_outbox;

  return v_outbox;
end
$$;

revoke all on function public.record_automation_outbox_delivery_snapshot(
  uuid, uuid, uuid, text, text, text, text, text, text, text
) from public, anon, authenticated;

grant execute on function public.record_automation_outbox_delivery_snapshot(
  uuid, uuid, uuid, text, text, text, text, text, text, text
) to service_role;

-- Provider acceptance RPC: same body as migration 036, generalized rule.
create or replace function public.record_automation_outbox_provider_acceptance(
  p_business_id uuid,
  p_outbox_id uuid,
  p_lease_token uuid,
  p_provider_message_id text
)
returns public.automation_outbox
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_outbox public.automation_outbox;
  v_provider_message_id text;
begin
  if p_business_id is null
     or p_outbox_id is null
     or p_lease_token is null then
    raise exception using
      errcode = '22023',
      message = 'business_id, outbox_id and lease_token are required';
  end if;

  v_provider_message_id := nullif(trim(p_provider_message_id), '');

  if v_provider_message_id is null
     or length(v_provider_message_id) > 500 then
    raise exception using
      errcode = '22023',
      message = 'provider_message_id is required and must be at most 500 characters';
  end if;

  select *
    into v_outbox
    from public.automation_outbox
   where business_id = p_business_id
     and id = p_outbox_id
   for update;

  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'Outbox event not found';
  end if;

  if v_outbox.processed_at is not null then
    raise exception using
      errcode = '40001',
      message = 'Outbox event is already processed';
  end if;

  if v_outbox.quarantined_at is not null then
    raise exception using
      errcode = '40001',
      message = 'Outbox event is already quarantined';
  end if;

  if v_outbox.lease_token is distinct from p_lease_token
     or v_outbox.leased_until is null
     or v_outbox.leased_until <= now() then
    raise exception using
      errcode = '40001',
      message = 'Outbox lease is not owned or has expired';
  end if;

  if v_outbox.delivery_recipient_email is null
     or v_outbox.delivery_customer_name is null
     or v_outbox.delivery_sender_email is null
     or v_outbox.delivery_subject is null
     or v_outbox.delivery_text is null
     or v_outbox.delivery_html is null
     or (
       v_outbox.event_type = 'review.requested.v1'
       and v_outbox.delivery_review_url is null
     )
     or (
       v_outbox.event_type <> 'review.requested.v1'
       and v_outbox.delivery_review_url is not null
     ) then
    raise exception using
      errcode = '40001',
      message = 'Delivery snapshot must exist before provider acceptance';
  end if;

  if v_outbox.provider_accepted_at is not null then
    if v_outbox.provider_message_id is distinct from v_provider_message_id then
      raise exception using
        errcode = '40001',
        message = 'Outbox provider acceptance identity does not match';
    end if;

    return v_outbox;
  end if;

  update public.automation_outbox
     set provider_message_id = v_provider_message_id,
         provider_accepted_at = now()
   where business_id = p_business_id
     and id = p_outbox_id
  returning * into v_outbox;

  return v_outbox;
end
$$;

revoke all on function public.record_automation_outbox_provider_acceptance(
  uuid, uuid, uuid, text
) from public, anon, authenticated;

grant execute on function public.record_automation_outbox_provider_acceptance(
  uuid, uuid, uuid, text
) to service_role;

-- Idempotent enqueue. A second call with the same dedup_key is a no-op,
-- whatever the state of the first row (pending, sent, cancelled).
create or replace function public.enqueue_automation_outbox(
  p_business_id uuid,
  p_event_type text,
  p_dedup_key text,
  p_channel text,
  p_payload jsonb,
  p_available_at timestamptz
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_id uuid;
begin
  if p_business_id is null
     or p_event_type is null
     or nullif(trim(p_dedup_key), '') is null
     or p_channel is null
     or p_available_at is null then
    raise exception using
      errcode = '22023',
      message = 'business_id, event_type, dedup_key, channel and available_at are required';
  end if;

  if p_event_type in ('review.requested.v1', 'appointment.confirmed.v1') then
    raise exception using
      errcode = '22023',
      message = 'Legacy event types are enqueued by their own domain RPCs';
  end if;

  insert into public.automation_outbox (
    business_id, event_type, dedup_key, channel, payload, available_at
  ) values (
    p_business_id, p_event_type, trim(p_dedup_key), p_channel,
    coalesce(p_payload, '{}'::jsonb), p_available_at
  )
  on conflict (business_id, dedup_key) where dedup_key is not null
  do nothing
  returning id into v_id;

  return jsonb_build_object('outbox_id', v_id, 'inserted', v_id is not null);
end
$$;

revoke all on function public.enqueue_automation_outbox(uuid, text, text, text, jsonb, timestamptz)
  from public, anon, authenticated;

grant execute on function public.enqueue_automation_outbox(uuid, text, text, text, jsonb, timestamptz)
  to service_role;

-- Settle a leased, not-yet-delivered event as obsolete. Terminal: claim
-- skips it because processed_at is set.
create or replace function public.cancel_automation_outbox(
  p_business_id uuid,
  p_outbox_id uuid,
  p_lease_token uuid,
  p_reason text
)
returns public.automation_outbox
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_outbox public.automation_outbox;
  v_reason text := nullif(trim(p_reason), '');
begin
  if p_business_id is null or p_outbox_id is null or p_lease_token is null or v_reason is null then
    raise exception using
      errcode = '22023',
      message = 'business_id, outbox_id, lease_token and reason are required';
  end if;

  select * into v_outbox
    from public.automation_outbox
   where business_id = p_business_id and id = p_outbox_id
   for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Outbox event not found';
  end if;

  if v_outbox.processed_at is not null or v_outbox.quarantined_at is not null then
    raise exception using errcode = '40001', message = 'Outbox event is already terminal';
  end if;

  if v_outbox.provider_accepted_at is not null then
    raise exception using errcode = '40001', message = 'Delivered events cannot be cancelled';
  end if;

  if v_outbox.lease_token is distinct from p_lease_token
     or v_outbox.leased_until is null
     or v_outbox.leased_until <= now() then
    raise exception using errcode = '40001', message = 'Outbox lease is not owned or has expired';
  end if;

  update public.automation_outbox
     set processed_at = now(),
         cancelled_at = now(),
         cancel_reason = left(v_reason, 200),
         lease_token = null,
         leased_until = null,
         last_error = null
   where business_id = p_business_id and id = p_outbox_id
  returning * into v_outbox;

  return v_outbox;
end
$$;

revoke all on function public.cancel_automation_outbox(uuid, uuid, uuid, text)
  from public, anon, authenticated;

grant execute on function public.cancel_automation_outbox(uuid, uuid, uuid, text)
  to service_role;

create table if not exists public.automation_rule_settings (
  business_id uuid not null references public.businesses (id) on delete restrict,
  rule_id text not null check (rule_id in (
    'daily_digest', 'previous_evening', 'one_hour', 'missing_date',
    'booking_confirmation', 'appointment_reminder',
    'quote_followup_2', 'quote_followup_7', 'review', 'retention_60'
  )),
  enabled boolean not null default false,
  activated_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (business_id, rule_id),
  constraint ck_automation_rule_settings_activation
    check (not enabled or activated_at is not null)
);

alter table public.automation_rule_settings enable row level security;

revoke all on table public.automation_rule_settings
  from public, anon, authenticated;

grant select, insert, update on table public.automation_rule_settings
  to service_role;

alter table public.customers
  add column if not exists email_opt_out_at timestamptz,
  add column if not exists marketing_opt_out_at timestamptz;

create table if not exists public.crm_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete restrict,
  user_id uuid,
  endpoint text not null check (endpoint ~ '^https://' and length(endpoint) <= 2000),
  p256dh text not null check (length(p256dh) between 20 and 200),
  auth text not null check (length(auth) between 8 and 100),
  user_agent text check (user_agent is null or length(user_agent) <= 500),
  created_at timestamptz not null default now(),
  last_success_at timestamptz,
  revoked_at timestamptz
);

create unique index if not exists ux_crm_push_subscriptions_endpoint
  on public.crm_push_subscriptions (business_id, endpoint);

alter table public.crm_push_subscriptions enable row level security;

revoke all on table public.crm_push_subscriptions
  from public, anon, authenticated;

grant select, insert, update on table public.crm_push_subscriptions
  to service_role;

commit;

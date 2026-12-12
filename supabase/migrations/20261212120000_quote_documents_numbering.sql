begin;

-- AUTO 9 — Devis détaillés.
--
-- 1. Numérotation unique et atomique par entreprise et par année civile
--    (Europe/Paris) : D-2026-0001, D-2026-0002, ...
--    Attribuée à la création de tout nouveau devis, quel que soit le canal
--    (CRM, site). Les devis historiques ne sont pas renumérotés : ils
--    reçoivent un numéro la première fois que leur document est enregistré.
-- 2. sent_at : horodatage du premier passage au statut SENT (sert aux
--    relances J+2 / J+7). Jamais rempli rétroactivement.
-- 3. save_crm_quote_document : enregistre le document détaillé (véhicules,
--    lignes, remise, mentions) dans payload_json->'document' et recalcule
--    total_price côté base. Brouillons uniquement, mêmes invariants que
--    update_draft_quote_amount (verrou devis puis dossier).

alter table public.quotes
  add column if not exists quote_number text,
  add column if not exists sent_at timestamptz;

alter table public.quotes
  drop constraint if exists chk_quotes_quote_number_format;

alter table public.quotes
  add constraint chk_quotes_quote_number_format
    check (quote_number is null or quote_number ~ '^D-[0-9]{4}-[0-9]{4,}$');

create unique index if not exists ux_quotes_business_quote_number
  on public.quotes (business_id, quote_number)
  where quote_number is not null;

create index if not exists idx_quotes_business_sent_at
  on public.quotes (business_id, sent_at)
  where sent_at is not null;

create table if not exists public.quote_number_counters (
  business_id uuid not null references public.businesses (id) on delete restrict,
  year integer not null check (year between 2000 and 9999),
  last_value integer not null check (last_value >= 0),
  primary key (business_id, year)
);

alter table public.quote_number_counters enable row level security;

revoke all on table public.quote_number_counters
  from public, anon, authenticated;

grant select, insert, update on table public.quote_number_counters
  to service_role;

create or replace function public.next_quote_number(p_business_id uuid)
returns text
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_year integer := extract(year from (now() at time zone 'Europe/Paris'))::integer;
  v_value integer;
begin
  if p_business_id is null then
    raise exception using errcode = '22023', message = 'business_id is required';
  end if;

  -- Atomic under concurrency: the upsert takes the counter row lock.
  insert into public.quote_number_counters as c (business_id, year, last_value)
  values (p_business_id, v_year, 1)
  on conflict (business_id, year)
  do update set last_value = c.last_value + 1
  returning c.last_value into v_value;

  return format('D-%s-%s', v_year, lpad(v_value::text, 4, '0'));
end
$$;

revoke all on function public.next_quote_number(uuid)
  from public, anon, authenticated;

grant execute on function public.next_quote_number(uuid)
  to service_role;

create or replace function public.quotes_assign_number_and_sent_at()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'INSERT' then
    if new.quote_number is null then
      new.quote_number := public.next_quote_number(new.business_id);
    end if;

    if new.status = 'SENT' and new.sent_at is null then
      new.sent_at := now();
    end if;

    return new;
  end if;

  -- UPDATE: a number, once assigned, is immutable.
  if old.quote_number is not null
     and new.quote_number is distinct from old.quote_number then
    raise exception using errcode = '23514', message = 'quote_number is immutable';
  end if;

  if new.status = 'SENT'
     and old.status is distinct from 'SENT'
     and old.sent_at is null
     and new.sent_at is null then
    new.sent_at := now();
  end if;

  if old.sent_at is not null and new.sent_at is distinct from old.sent_at then
    new.sent_at := old.sent_at;
  end if;

  return new;
end
$$;

drop trigger if exists trg_quotes_assign_number_and_sent_at on public.quotes;

create trigger trg_quotes_assign_number_and_sent_at
  before insert or update on public.quotes
  for each row
  execute function public.quotes_assign_number_and_sent_at();

-- Detailed document save. Returns a status object (never raises for
-- business outcomes) like update_draft_quote_amount.
create or replace function public.save_crm_quote_document(
  p_business_id uuid,
  p_quote_id uuid,
  p_expected_revision integer,
  p_document jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_quote public.quotes%rowtype;
  v_lead public.leads%rowtype;
  v_customer public.customers%rowtype;
  v_current_revision integer;
  v_vehicle jsonb;
  v_line jsonb;
  v_vehicle_count integer;
  v_line_count integer;
  v_subtotal_cents bigint := 0;
  v_discount_cents bigint;
  v_total_cents bigint;
  v_document jsonb;
begin
  if p_business_id is null or p_quote_id is null or p_expected_revision is null then
    raise exception using errcode = '22023', message = 'business_id, quote_id and expected_revision are required';
  end if;

  if p_document is null
     or jsonb_typeof(p_document) <> 'object'
     or jsonb_typeof(p_document->'vehicles') <> 'array'
     or length(p_document::text) > 200000 then
    return jsonb_build_object('status', 'invalid_document', 'quote_id', p_quote_id);
  end if;

  v_vehicle_count := jsonb_array_length(p_document->'vehicles');

  if v_vehicle_count < 1 or v_vehicle_count > 20 then
    return jsonb_build_object('status', 'invalid_document', 'quote_id', p_quote_id);
  end if;

  for v_vehicle in select value from jsonb_array_elements(p_document->'vehicles') loop
    if jsonb_typeof(v_vehicle) <> 'object'
       or jsonb_typeof(v_vehicle->'lines') <> 'array' then
      return jsonb_build_object('status', 'invalid_document', 'quote_id', p_quote_id);
    end if;

    v_line_count := jsonb_array_length(v_vehicle->'lines');

    if v_line_count > 50 then
      return jsonb_build_object('status', 'invalid_document', 'quote_id', p_quote_id);
    end if;

    for v_line in select value from jsonb_array_elements(v_vehicle->'lines') loop
      if jsonb_typeof(v_line) <> 'object'
         or jsonb_typeof(v_line->'cents') <> 'number'
         or (v_line->>'cents')::numeric <> trunc((v_line->>'cents')::numeric)
         or (v_line->>'cents')::numeric < 0
         or (v_line->>'cents')::numeric > 100000000
         or nullif(trim(coalesce(v_line->>'name', '')), '') is null then
        return jsonb_build_object('status', 'invalid_document', 'quote_id', p_quote_id);
      end if;

      v_subtotal_cents := v_subtotal_cents + (v_line->>'cents')::bigint;
    end loop;
  end loop;

  if jsonb_typeof(p_document->'discount_cents') <> 'number'
     or (p_document->>'discount_cents')::numeric <> trunc((p_document->>'discount_cents')::numeric)
     or (p_document->>'discount_cents')::numeric < 0 then
    return jsonb_build_object('status', 'invalid_document', 'quote_id', p_quote_id);
  end if;

  v_discount_cents := least((p_document->>'discount_cents')::bigint, v_subtotal_cents);
  v_total_cents := v_subtotal_cents - v_discount_cents;

  if v_total_cents <= 0 or v_total_cents > 1000000000 then
    return jsonb_build_object('status', 'invalid_amount', 'quote_id', p_quote_id);
  end if;

  -- Quote first, then lead. Never the reverse.
  select * into v_quote
    from public.quotes
   where business_id = p_business_id and id = p_quote_id
   for update;

  if not found then
    return jsonb_build_object('status', 'not_found', 'quote_id', p_quote_id);
  end if;

  select * into v_lead
    from public.leads
   where business_id = p_business_id and id = v_quote.lead_id
   for update;

  if not found then
    raise exception using errcode = '23503', message = 'Quote lead does not belong to the requested business';
  end if;

  select * into v_customer
    from public.customers
   where business_id = p_business_id and id = v_lead.customer_id;

  if not found then
    raise exception using errcode = '23503', message = 'Lead customer does not belong to the requested business';
  end if;

  if v_quote.status <> 'DRAFT'
     or v_lead.lifecycle_status not in ('NEW', 'QUALIFIED', 'CONTACTED')
     or exists (
       select 1 from public.jobs
        where business_id = p_business_id and quote_id = v_quote.id
     ) then
    return jsonb_build_object('status', 'invalid_lifecycle', 'quote_id', v_quote.id, 'lead_id', v_lead.id);
  end if;

  v_current_revision := coalesce((v_quote.payload_json->'document'->>'revision')::integer, 0);

  if v_current_revision <> p_expected_revision then
    return jsonb_build_object('status', 'conflict', 'quote_id', v_quote.id, 'lead_id', v_lead.id, 'revision', v_current_revision);
  end if;

  v_document := (p_document - 'revision' - 'subtotal_cents' - 'total_cents')
    || jsonb_build_object(
         'revision', v_current_revision + 1,
         'subtotal_cents', v_subtotal_cents,
         'discount_cents', v_discount_cents,
         'total_cents', v_total_cents
       );

  update public.quotes
     set payload_json = coalesce(payload_json, '{}'::jsonb) || jsonb_build_object('document', v_document),
         total_price = round(v_total_cents::numeric / 100, 2),
         quote_number = coalesce(quote_number, public.next_quote_number(p_business_id))
   where business_id = p_business_id and id = v_quote.id
  returning * into v_quote;

  insert into public.activity_log (business_id, customer_id, lead_id, event_type, event_data)
  values (
    p_business_id, v_customer.id, v_lead.id, 'quote.document_saved',
    jsonb_build_object(
      'source', 'crm_quote_editor',
      'quote_id', v_quote.id,
      'quote_number', v_quote.quote_number,
      'revision', v_current_revision + 1,
      'total_price', v_quote.total_price
    )
  );

  return jsonb_build_object(
    'status', 'saved',
    'quote_id', v_quote.id,
    'lead_id', v_lead.id,
    'quote_number', v_quote.quote_number,
    'revision', v_current_revision + 1,
    'total_price', v_quote.total_price
  );
end
$$;

revoke all on function public.save_crm_quote_document(uuid, uuid, integer, jsonb)
  from public, anon, authenticated;

grant execute on function public.save_crm_quote_document(uuid, uuid, integer, jsonb)
  to service_role;

commit;

-- Opt-in PostgreSQL lab test for migrations 20261212120000 and 20261212121000.
-- Never run against a real project. Run against a throwaway database where
-- every migration has been replayed, e.g.:
--   psql -v ON_ERROR_STOP=1 -d <lab> -f tests/sql/quote-automation-lab.sql
-- Everything runs inside a transaction that is rolled back.

begin;
set local role service_role;

do $$
declare
  b uuid := gen_random_uuid();
  c uuid := gen_random_uuid();
  l uuid := gen_random_uuid();
  l2 uuid := gen_random_uuid();
  q jsonb;
  q2 jsonb;
  r jsonb;
  v_num text;
  v_num2 text;
  v_year text := extract(year from (now() at time zone 'Europe/Paris'))::text;
  v_doc jsonb;
  v_quote public.quotes%rowtype;
  e jsonb;
  o public.automation_outbox%rowtype;
  failed boolean;
begin
  insert into public.businesses (id, name, slug) values (b, 'Lab', 'lab-' || b);
  insert into public.customers (id, business_id, full_name, email) values (c, b, 'Client Lab', 'client@example.com');
  insert into public.leads (id, business_id, customer_id, source, lifecycle_status) values (l, b, c, 'crm', 'CONTACTED');
  insert into public.leads (id, business_id, customer_id, source, lifecycle_status) values (l2, b, c, 'crm', 'CONTACTED');
  insert into public.lead_services (business_id, lead_id, service_name) values (b, l, 'Formule Duo'), (b, l2, 'Formule Duo');

  -- 1. Numbering: sequential, unique, per year.
  q := public.create_crm_quote(b, gen_random_uuid(), l, 169, null);
  q2 := public.create_crm_quote(b, gen_random_uuid(), l2, 89, null);
  select quote_number into v_num from public.quotes where id = (q->>'quote_id')::uuid;
  select quote_number into v_num2 from public.quotes where id = (q2->>'quote_id')::uuid;
  assert v_num = 'D-' || v_year || '-0001', 'first number ' || coalesce(v_num, 'null');
  assert v_num2 = 'D-' || v_year || '-0002', 'second number ' || coalesce(v_num2, 'null');

  -- 2. Number is immutable.
  failed := false;
  begin
    update public.quotes set quote_number = 'D-2000-9999' where id = (q->>'quote_id')::uuid;
  exception when check_violation then failed := true;
  end;
  assert failed, 'quote_number must be immutable';

  -- 3. Document save recomputes totals server-side and bumps revision.
  v_doc := jsonb_build_object(
    'vehicles', jsonb_build_array(
      jsonb_build_object('name', 'Clio', 'lines', jsonb_build_array(
        jsonb_build_object('name', 'Duo', 'description', '', 'cents', 16900),
        jsonb_build_object('name', 'Cuirs', 'description', '', 'cents', 3000)))),
    'discount_cents', 1900,
    'total_cents', 1);
  r := public.save_crm_quote_document(b, (q->>'quote_id')::uuid, 0, v_doc);
  assert r->>'status' = 'saved', 'save status ' || r::text;
  assert (r->>'revision')::int = 1, 'revision';
  select * into v_quote from public.quotes where id = (q->>'quote_id')::uuid;
  assert v_quote.total_price = 180.00, 'total ' || v_quote.total_price;
  assert (v_quote.payload_json->'document'->>'total_cents')::int = 18000, 'client total ignored';
  assert v_quote.payload_json ? 'services', 'existing payload preserved';

  -- 4. Stale revision is a conflict, invalid documents are rejected.
  r := public.save_crm_quote_document(b, (q->>'quote_id')::uuid, 0, v_doc);
  assert r->>'status' = 'conflict', 'conflict ' || r::text;
  r := public.save_crm_quote_document(b, (q->>'quote_id')::uuid, 1, jsonb_build_object('vehicles', '[]'::jsonb, 'discount_cents', 0));
  assert r->>'status' = 'invalid_document', 'empty vehicles';
  r := public.save_crm_quote_document(b, (q->>'quote_id')::uuid, 1,
    jsonb_set(v_doc, '{vehicles,0,lines,0,cents}', '12.5'));
  assert r->>'status' = 'invalid_document', 'fractional cents';
  r := public.save_crm_quote_document(b, (q->>'quote_id')::uuid, 1,
    jsonb_set(v_doc, '{discount_cents}', '999999'));
  assert r->>'status' = 'invalid_amount', 'zero total';

  -- 5. sent_at set once on first SENT, never moved; non-draft not editable.
  perform public.issue_quote_share_token(b, (q->>'quote_id')::uuid);
  select * into v_quote from public.quotes where id = (q->>'quote_id')::uuid;
  assert v_quote.status = 'SENT' and v_quote.sent_at is not null, 'sent_at on SENT';
  update public.quotes set sent_at = now() + interval '3 days' where id = v_quote.id;
  assert (select sent_at from public.quotes where id = v_quote.id) = v_quote.sent_at, 'sent_at immutable';
  r := public.save_crm_quote_document(b, v_quote.id, 1, v_doc);
  assert r->>'status' = 'invalid_lifecycle', 'sent quote locked ' || r::text;

  -- 6. Enqueue is idempotent by dedup key.
  e := public.enqueue_automation_outbox(b, 'quote.followup.v1', 'quote_followup_2:' || v_quote.id, 'email', '{}'::jsonb, now() - interval '1 minute');
  assert (e->>'inserted')::boolean, 'first enqueue';
  e := public.enqueue_automation_outbox(b, 'quote.followup.v1', 'quote_followup_2:' || v_quote.id, 'email', '{}'::jsonb, now());
  assert not (e->>'inserted')::boolean, 'duplicate enqueue is a no-op';
  assert (select count(*) from public.automation_outbox where business_id = b) = 1, 'single row';

  -- 7. Push is owner-only; legacy types cannot be enqueued generically.
  failed := false;
  begin
    perform public.enqueue_automation_outbox(b, 'quote.followup.v1', 'x-push', 'push', '{}'::jsonb, now());
  exception when check_violation then failed := true;
  end;
  assert failed, 'customer push rejected';
  failed := false;
  begin
    perform public.enqueue_automation_outbox(b, 'review.requested.v1', 'x-rev', 'email', '{}'::jsonb, now());
  exception when invalid_parameter_value then failed := true;
  end;
  assert failed, 'legacy type rejected';

  -- 8. Claim -> cancel is terminal and never re-claimed.
  select * into o from public.claim_automation_outbox(b, 10, 60) limit 1;
  assert o.id is not null, 'claimed';
  o := public.cancel_automation_outbox(b, o.id, o.lease_token, 'quote_no_longer_sent');
  assert o.cancelled_at is not null and o.processed_at is not null, 'cancelled';
  assert not exists (select 1 from public.claim_automation_outbox(b, 10, 60)), 'cancelled not reclaimed';

  -- 9. Push owner event goes through snapshot -> acceptance -> ack with null review_url.
  perform public.enqueue_automation_outbox(b, 'owner.one_hour.v1', 'one_hour:x', 'push', '{"title":"t"}'::jsonb, now() - interval '1 second');
  select * into o from public.claim_automation_outbox(b, 10, 60) limit 1;
  o := public.record_automation_outbox_delivery_snapshot(b, o.id, o.lease_token, 'push:owner', 'AUTO 9', null, 'push', 'Titre', 'Texte', '<p>Texte</p>');
  o := public.record_automation_outbox_provider_acceptance(b, o.id, o.lease_token, 'push:1');
  o := public.ack_automation_outbox(b, o.id, o.lease_token);
  assert o.processed_at is not null and o.cancelled_at is null, 'push acked';

  -- 10. Concurrency-safe counter: 50 more numbers are unique and gapless.
  for i in 1..50 loop perform public.next_quote_number(b); end loop;
  assert (select last_value from public.quote_number_counters where business_id = b) = 52, 'counter';

  raise notice 'quote-automation-lab: ALL ASSERTIONS PASSED';
end
$$;

rollback;

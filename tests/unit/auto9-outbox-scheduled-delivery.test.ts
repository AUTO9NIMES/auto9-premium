import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const supabaseRest = vi.fn();
vi.mock("../../app/lib/supabase", () => ({
  supabaseRest: (...args: unknown[]) => supabaseRest(...args),
  hasSupabaseWriteConfig: () => true,
}));
vi.mock("../../app/lib/business", () => ({
  resolveCurrentBusinessContext: async () => ({ businessId: "00000000-0000-0000-0000-000000000001", slug: "auto9" }),
}));
const send = vi.fn();
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));
const resolveScheduledDelivery = vi.fn();
const legacyEventCancelReason = vi.fn();
vi.mock("../../app/lib/automation-delivery", () => ({
  OWNER_PUSH_RECIPIENT: "push:owner",
  ownerEmail: () => "owner@example.com",
  resolveScheduledDelivery: (...args: unknown[]) => resolveScheduledDelivery(...args),
  legacyEventCancelReason: (...args: unknown[]) => legacyEventCancelReason(...args),
  listUnsubscribeHeaders: () => undefined,
}));
const sendOwnerPush = vi.fn();
vi.mock("../../app/lib/owner-push", () => ({
  pushConfig: () => ({ publicKey: "p", privateKey: "k", subject: "mailto:x" }),
  listActivePushSubscriptions: async () => [{ id: "s" }],
  sendOwnerPush: (...args: unknown[]) => sendOwnerPush(...args),
}));

const BIZ = "00000000-0000-0000-0000-000000000001";
const lease = new Date(Date.now() + 240_000).toISOString();

function row(patch: Record<string, unknown>) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    business_id: BIZ,
    event_type: "owner.one_hour.v1",
    review_request_id: null,
    appointment_id: null,
    created_at: new Date().toISOString(),
    available_at: new Date().toISOString(),
    attempt_count: 1,
    lease_token: "22222222-2222-4222-8222-222222222222",
    leased_until: lease,
    processed_at: null,
    quarantined_at: null,
    provider_message_id: null,
    provider_accepted_at: null,
    delivery_recipient_email: null,
    delivery_customer_name: null,
    delivery_review_url: null,
    delivery_sender_email: null,
    delivery_subject: null,
    delivery_text: null,
    delivery_html: null,
    last_error: null,
    dedup_key: "one_hour:calendar-e1:2026-12-12T13:00:00.000Z",
    channel: "push",
    payload: { rule: "one_hour" },
    ...patch,
  };
}

function rpcCalls(name: string) {
  return supabaseRest.mock.calls.filter((call) => call[0] === `rpc/${name}`);
}

beforeEach(() => {
  vi.resetModules();
  supabaseRest.mockReset();
  send.mockReset();
  resolveScheduledDelivery.mockReset();
  legacyEventCancelReason.mockReset().mockResolvedValue(null);
  sendOwnerPush.mockReset();
  process.env.RESEND_API_KEY = "re_test";
  process.env.RESEND_FROM_EMAIL = "AUTO 9 <contact@example.com>";
});

async function runWith(claimed: Record<string, unknown>[]) {
  supabaseRest.mockImplementation(async (path: string, _method: string, body: Record<string, unknown>) => {
    if (path === "rpc/claim_automation_outbox") return claimed;
    if (path === "rpc/record_automation_outbox_delivery_snapshot") {
      return row({
        delivery_recipient_email: body.p_recipient_email,
        delivery_customer_name: body.p_customer_name,
        delivery_review_url: body.p_review_url,
        delivery_sender_email: body.p_sender_email,
        delivery_subject: body.p_subject,
        delivery_text: body.p_text,
        delivery_html: body.p_html,
      });
    }
    if (path === "rpc/record_automation_outbox_provider_acceptance") return row({ provider_message_id: body.p_provider_message_id, provider_accepted_at: new Date().toISOString() });
    if (path === "rpc/ack_automation_outbox") return row({ processed_at: new Date().toISOString() });
    if (path === "rpc/cancel_automation_outbox") return row({ processed_at: new Date().toISOString(), cancelled_at: new Date().toISOString(), cancel_reason: body.p_reason });
    if (path === "rpc/nack_automation_outbox") return row({ last_error: body.p_error });
    throw new Error(`unexpected ${path}`);
  });
  const { processAutomationOutbox } = await import("../../app/lib/automation-outbox-worker");
  return processAutomationOutbox();
}

describe("scheduled outbox delivery", () => {
  it("cancels an obsolete occurrence instead of sending or retrying it", async () => {
    resolveScheduledDelivery.mockResolvedValue({ action: "cancel", reason: "rescheduled_or_cancelled" });
    const result = await runWith([row({})]);
    expect(result).toMatchObject({ claimed: 1, cancelled: 1, acknowledged: 0, retried: 0, settlementFailures: 0 });
    expect(rpcCalls("cancel_automation_outbox")[0][2]).toMatchObject({ p_reason: "rescheduled_or_cancelled" });
    expect(rpcCalls("record_automation_outbox_delivery_snapshot")).toHaveLength(0);
    expect(rpcCalls("nack_automation_outbox")).toHaveLength(0);
    expect(sendOwnerPush).not.toHaveBeenCalled();
  });

  it("pushes to the owner with snapshot -> provider acceptance -> ack", async () => {
    resolveScheduledDelivery.mockResolvedValue({ action: "deliver", recipient: "push:owner", customerName: "AUTO 9", subject: "Dans 1h · 14:00", text: "Duo\n\nhttps://x/crm/calendar", html: "<p>Duo</p>", url: "https://x/crm/calendar" });
    sendOwnerPush.mockResolvedValue(2);
    const result = await runWith([row({})]);
    expect(result).toMatchObject({ acknowledged: 1, cancelled: 0 });
    expect(rpcCalls("record_automation_outbox_delivery_snapshot")[0][2]).toMatchObject({ p_recipient_email: "push:owner", p_review_url: null });
    expect(rpcCalls("record_automation_outbox_provider_acceptance")[0][2]).toMatchObject({ p_provider_message_id: "push:2" });
    expect(sendOwnerPush.mock.calls[0][1]).toMatchObject({ body: "Duo", tag: "one_hour:calendar-e1:2026-12-12T13:00:00.000Z" });
    expect(send).not.toHaveBeenCalled();
  });

  it("falls back to the owner's email when no device accepts the push", async () => {
    resolveScheduledDelivery.mockResolvedValue({ action: "deliver", recipient: "push:owner", customerName: "AUTO 9", subject: "S", text: "T", html: "<p>T</p>", url: "u" });
    sendOwnerPush.mockResolvedValue(0);
    send.mockResolvedValue({ data: { id: "re_1" }, error: null });
    const result = await runWith([row({})]);
    expect(result.acknowledged).toBe(1);
    expect(send.mock.calls[0][0]).toMatchObject({ to: ["owner@example.com"] });
    expect(send.mock.calls[0][1]).toEqual({ idempotencyKey: `owner-email-fallback/${row({}).id}` });
  });

  it("sends customer emails with the stable outbox idempotency key", async () => {
    resolveScheduledDelivery.mockResolvedValue({ action: "deliver", recipient: "client@example.com", customerName: "Paul", subject: "Rappel", text: "T", html: "<p>T</p>", url: "u", optOut: { customerId: "c", scope: "all" } });
    send.mockResolvedValue({ data: { id: "re_2" }, error: null });
    const result = await runWith([row({ event_type: "appointment.reminder.v1", channel: "email" })]);
    expect(result.acknowledged).toBe(1);
    expect(send.mock.calls[0][1]).toEqual({ idempotencyKey: `automation-outbox/${row({}).id}` });
  });

  it("replays the recorded snapshot instead of rebuilding a different message", async () => {
    resolveScheduledDelivery.mockResolvedValue({ action: "deliver", recipient: "new@example.com", customerName: "Paul", subject: "NEW", text: "NEW", html: "NEW", url: "u" });
    send.mockResolvedValue({ data: { id: "re_3" }, error: null });
    await runWith([row({ event_type: "quote.followup.v1", channel: "email", delivery_recipient_email: "old@example.com", delivery_customer_name: "Paul", delivery_sender_email: "s", delivery_subject: "OLD", delivery_text: "OLD", delivery_html: "OLD" })]);
    expect(send.mock.calls[0][0]).toMatchObject({ to: ["old@example.com"], subject: "OLD" });
    expect(rpcCalls("record_automation_outbox_delivery_snapshot")).toHaveLength(0);
  });

  it("no longer rejects a batch that contains an appointment confirmation (claim validator fix)", async () => {
    legacyEventCancelReason.mockResolvedValue("customer_opted_out");
    const result = await runWith([row({ event_type: "appointment.confirmed.v1", appointment_id: "33333333-3333-4333-8333-333333333333", dedup_key: null, channel: "email", payload: {} })]);
    expect(result).toMatchObject({ claimed: 1, cancelled: 1 });
  });
});

describe("customer consent links", () => {
  it("signs opt-out links and rejects tampering", async () => {
    process.env.AUTO9_UNSUBSCRIBE_SECRET = "test-secret";
    const { optOutUrl, verifyOptOutSignature } = await import("../../app/lib/consent");
    const url = new URL(optOutUrl("44444444-4444-4444-8444-444444444444", "marketing")!);
    const k = url.searchParams.get("k")!;
    expect(url.pathname).toBe("/desinscription");
    expect(verifyOptOutSignature("44444444-4444-4444-8444-444444444444", "marketing", k)).toBe(true);
    expect(verifyOptOutSignature("44444444-4444-4444-8444-444444444444", "all", k)).toBe(false);
    expect(verifyOptOutSignature("55555555-5555-4555-8555-555555555555", "marketing", k)).toBe(false);
  });
});

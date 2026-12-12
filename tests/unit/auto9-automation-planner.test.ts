import { describe, expect, it } from "vitest";
import { planAutomations, type PlannerInput } from "../../app/lib/automation-planner";
import { automationPolicy, resolveRuleSettings, type AutomationRuleId, type RuleSettings } from "../../app/lib/automation-policy";

const ACTIVATED = "2026-12-01T00:00:00.000Z";

function settings(enabled: AutomationRuleId[], activatedAt = ACTIVATED): RuleSettings {
  return resolveRuleSettings(automationPolicy.map((rule) => ({
    rule_id: rule.id,
    enabled: enabled.includes(rule.id),
    activated_at: enabled.includes(rule.id) ? activatedAt : null,
  })));
}

function input(now: string, patch: Partial<PlannerInput> = {}): PlannerInput {
  return { now: new Date(now), settings: settings(automationPolicy.map((r) => r.id)), entries: [], quotes: [], jobs: [], ...patch };
}

const rules = (output: ReturnType<typeof planAutomations>) => output.events.map((event) => event.rule).sort();
const ownerRules = new Set(["daily_digest", "missing_date", "previous_evening", "one_hour"]);
const customerKeys = (output: ReturnType<typeof planAutomations>) =>
  output.events.filter((event) => !ownerRules.has(event.rule)).map((event) => event.dedupKey);

describe("owner schedule (Europe/Paris)", () => {
  it("plans the 8h digest and missing-date alert only between 8h and noon, Paris time", () => {
    expect(rules(planAutomations(input("2026-12-12T06:59:00Z")))).toEqual([]); // 07:59 Paris
    const morning = planAutomations(input("2026-12-12T07:05:00Z"));
    expect(rules(morning)).toEqual(["daily_digest", "missing_date"]);
    expect(morning.events[0].dedupKey).toBe("daily_digest:2026-12-12");
    expect(rules(planAutomations(input("2026-12-12T11:00:00Z")))).toEqual([]); // 12:00 Paris
  });

  it("follows daylight saving time for the 8h digest", () => {
    const summer = settings(["daily_digest"], "2026-06-01T00:00:00Z");
    expect(rules(planAutomations({ ...input("2026-07-01T06:01:00Z"), settings: summer }))).toContain("daily_digest"); // 08:01 CEST
    expect(rules(planAutomations({ ...input("2026-07-01T05:59:00Z"), settings: summer }))).not.toContain("daily_digest");
  });

  it("plans tomorrow's programme at 18h", () => {
    const evening = planAutomations(input("2026-12-12T17:10:00Z"));
    expect(evening.events.map((e) => e.dedupKey)).toEqual(["previous_evening:2026-12-13"]);
  });

  it("notifies one hour before, keyed by the scheduled instant", () => {
    const entry = { source: "calendar" as const, id: "e1", customerId: null, startsAt: "2026-12-12T13:00:00.000Z", createdAt: "2026-12-10T10:00:00Z", title: "Duo" };
    expect(rules(planAutomations(input("2026-12-12T11:59:00Z", { entries: [entry] })))).toEqual([]);
    const due = planAutomations(input("2026-12-12T12:10:00Z", { entries: [entry] }));
    expect(due.events[0].dedupKey).toBe("one_hour:calendar-e1:2026-12-12T13:00:00.000Z");
    const moved = planAutomations(input("2026-12-12T13:10:00Z", { entries: [{ ...entry, startsAt: "2026-12-12T14:00:00.000Z" }] }));
    expect(moved.events[0].dedupKey).not.toBe(due.events[0].dedupKey);
    expect(rules(planAutomations(input("2026-12-12T13:00:00Z", { entries: [entry] })))).toEqual([]);
  });
});

describe("customer reminders", () => {
  const appointment = { source: "appointment" as const, id: "a1", customerId: "c1", startsAt: "2026-12-14T09:00:00.000Z", createdAt: "2026-12-05T10:00:00Z", title: "Rendez-vous" };

  it("sends the J-1 reminder from 10h the day before until 2h before", () => {
    expect(rules(planAutomations(input("2026-12-13T08:59:00Z", { entries: [appointment] })))).not.toContain("appointment_reminder");
    const due = planAutomations(input("2026-12-13T09:00:00Z", { entries: [appointment] }));
    expect(due.events.find((e) => e.rule === "appointment_reminder")?.dedupKey).toBe("appointment_reminder:c1:2026-12-14T09:00:00.000Z");
    expect(rules(planAutomations(input("2026-12-14T07:30:00Z", { entries: [appointment] })))).not.toContain("appointment_reminder");
  });

  it("does not remind twice when the same visit is in the pipeline and the calendar", () => {
    const duplicate = { ...appointment, source: "calendar" as const, id: "cal1" };
    const out = planAutomations(input("2026-12-13T09:30:00Z", { entries: [appointment, duplicate] }));
    expect(out.events.filter((e) => e.rule === "appointment_reminder")).toHaveLength(1);
    expect(out.events.filter((e) => e.rule === "booking_confirmation")).toHaveLength(0);
  });

  it("never reminds about appointments created before activation", () => {
    const old = { ...appointment, createdAt: "2026-11-20T10:00:00Z" };
    expect(rules(planAutomations(input("2026-12-13T09:30:00Z", { entries: [old] })))).not.toContain("appointment_reminder");
  });

  it("confirms calendar bookings once, for future visits only", () => {
    const booking = { source: "calendar" as const, id: "cal2", customerId: "c2", startsAt: "2026-12-20T09:00:00.000Z", createdAt: "2026-12-12T10:00:00Z", title: "Intérieur" };
    const out = planAutomations(input("2026-12-12T10:05:00Z", { entries: [booking] }));
    expect(out.events.find((e) => e.rule === "booking_confirmation")?.dedupKey).toBe("booking_confirmation:calendar-cal2:2026-12-20T09:00:00.000Z");
  });
});

describe("quote follow-ups", () => {
  const quote = { id: "q1", sentAt: "2026-12-05T15:00:00Z", status: "SENT", hasJob: false };

  it("follows up at J+2 and J+7 at 10h, never before", () => {
    expect(customerKeys(planAutomations(input("2026-12-07T08:59:00Z", { quotes: [quote] })))).toEqual([]);
    expect(customerKeys(planAutomations(input("2026-12-07T09:00:00Z", { quotes: [quote] })))).toEqual(["quote_followup_2:q1"]);
    expect(customerKeys(planAutomations(input("2026-12-12T09:30:00Z", { quotes: [quote] })))).toEqual(["quote_followup_7:q1"]);
  });

  it("stops once the quote is accepted, converted or older than the window", () => {
    expect(customerKeys(planAutomations(input("2026-12-07T09:30:00Z", { quotes: [{ ...quote, status: "ACCEPTED" }] })))).toEqual([]);
    expect(customerKeys(planAutomations(input("2026-12-07T09:30:00Z", { quotes: [{ ...quote, hasJob: true }] })))).toEqual([]);
    expect(customerKeys(planAutomations(input("2026-12-30T09:30:00Z", { quotes: [quote] })))).toEqual([]);
  });

  it("is not retroactive: quotes sent before activation are ignored", () => {
    const before = { ...quote, sentAt: "2026-11-29T15:00:00Z" };
    expect(customerKeys(planAutomations(input("2026-12-01T09:30:00Z", { quotes: [before] })))).toEqual([]);
  });

  it("includes older quotes only when the owner picked an earlier activation date", () => {
    const before = { ...quote, sentAt: "2026-11-29T15:00:00Z" };
    const backfill = { ...input("2026-12-01T09:30:00Z", { quotes: [before] }), settings: settings(["quote_followup_2"], "2026-11-25T00:00:00Z") };
    expect(customerKeys(planAutomations(backfill))).toEqual(["quote_followup_2:q1"]);
  });
});

describe("after the service", () => {
  const paid = { id: "j1", customerId: "c1", status: "PAID", completedAt: "2026-12-10T15:00:00Z", hasReviewRequest: false };

  it("requests a Google review the next day at 10h through the canonical RPC", () => {
    expect(planAutomations(input("2026-12-11T08:59:00Z", { jobs: [paid] })).reviewJobIds).toEqual([]);
    expect(planAutomations(input("2026-12-11T09:00:00Z", { jobs: [paid] })).reviewJobIds).toEqual(["j1"]);
    expect(planAutomations(input("2026-12-11T09:00:00Z", { jobs: [{ ...paid, hasReviewRequest: true }] })).reviewJobIds).toEqual([]);
    expect(planAutomations(input("2026-12-11T09:00:00Z", { jobs: [{ ...paid, status: "COMPLETED" }] })).reviewJobIds).toEqual([]);
  });

  it("plans the J+60 loyalty email once", () => {
    const out = planAutomations(input("2027-02-08T09:30:00Z", { jobs: [paid] }));
    expect(customerKeys(out)).toEqual(["retention_60:j1"]);
  });
});

describe("switches", () => {
  it("plans nothing for disabled rules", () => {
    const off = { ...input("2026-12-12T07:05:00Z"), settings: settings([]) };
    expect(planAutomations(off)).toEqual({ events: [], reviewJobIds: [] });
  });

  it("keeps the historical booking confirmation enabled by default without activating new rules", () => {
    const defaults = resolveRuleSettings([]);
    expect(defaults.booking_confirmation).toEqual({ enabled: true, activatedAt: null });
    expect(defaults.quote_followup_2.enabled).toBe(false);
    const booking = { source: "calendar" as const, id: "cal3", customerId: "c3", startsAt: "2026-12-20T09:00:00.000Z", createdAt: "2026-12-12T10:00:00Z", title: "x" };
    expect(planAutomations({ ...input("2026-12-12T10:05:00Z", { entries: [booking] }), settings: defaults }).events).toEqual([]);
  });

  it("produces identical dedup keys on every tick (idempotent planning)", () => {
    const quote = { id: "q9", sentAt: "2026-12-05T15:00:00Z", status: "SENT", hasJob: false };
    const a = planAutomations(input("2026-12-07T09:01:00Z", { quotes: [quote] }));
    const b = planAutomations(input("2026-12-07T09:11:00Z", { quotes: [quote] }));
    expect(a.events.map((e) => [e.dedupKey, e.availableAt])).toEqual(b.events.map((e) => [e.dedupKey, e.availableAt]));
  });
});

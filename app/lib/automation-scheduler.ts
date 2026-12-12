import "server-only";

import { createHash } from "node:crypto";
import { requestJobReview } from "./crm";
import { supabaseRest } from "./supabase";
import {
  automationPolicy,
  isAutomationRuleId,
  resolveRuleSettings,
  type AutomationRuleId,
  type RuleSettings,
} from "./automation-policy";
import { planAutomations, type PlannerEntry, type PlannerJob, type PlannerQuote } from "./automation-planner";
import { parisToUtc } from "./paris-time";
import { TIME_TO_DEFINE_NOTE } from "../crm-v2/calendar/quick-add";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function rows<T>(table: string, query: URLSearchParams): Promise<T[]> {
  const result = await supabaseRest<T>(table, "GET", null, query.toString());
  if (!Array.isArray(result)) throw new Error(`Unexpected response for ${table}.`);
  return result as T[];
}

export async function loadRuleSettings(businessId: string): Promise<RuleSettings> {
  const data = await rows<{ rule_id: string; enabled: boolean; activated_at: string | null }>(
    "automation_rule_settings",
    new URLSearchParams({ business_id: `eq.${businessId}`, select: "rule_id,enabled,activated_at" }),
  );
  return resolveRuleSettings(data);
}

// Active une règle à partir de `activatedAt` (par défaut maintenant) ou la
// coupe. Une date passée vaut validation explicite d'inclure les dossiers
// existants depuis cette date ; elle est bornée à 120 jours.
export async function updateRuleSetting(input: {
  businessId: string;
  ruleId: AutomationRuleId;
  enabled: boolean;
  activatedAt?: Date | null;
  now?: Date;
}) {
  if (!isAutomationRuleId(input.ruleId)) throw new Error("Unknown automation rule.");
  const now = input.now ?? new Date();
  const floor = now.getTime() - 120 * 24 * 3_600_000;
  const requested = input.activatedAt?.getTime();
  const activation = requested && Number.isFinite(requested) ? Math.min(now.getTime(), Math.max(floor, requested)) : now.getTime();
  const values = {
    enabled: input.enabled,
    activated_at: input.enabled ? new Date(activation).toISOString() : null,
    updated_at: now.toISOString(),
  };
  const updated = await supabaseRest<{ rule_id: string }>(
    "automation_rule_settings",
    "PATCH",
    values,
    `business_id=eq.${input.businessId}&rule_id=eq.${input.ruleId}&select=rule_id`,
  );
  if (!updated) {
    await supabaseRest("automation_rule_settings", "POST", { business_id: input.businessId, rule_id: input.ruleId, ...values }, "select=rule_id");
  }
}

type AppointmentRow = { id: string; customer_id: string; scheduled_at: string | null; status: string; created_at: string; lead_id: string | null };
type CalendarRow = { id: string; customer_id: string | null; event_date: string; event_time: string; status: string; notes: string | null; service_name: string | null; title: string; created_at: string };

export async function loadPlannerEntries(businessId: string, from: Date, to: Date): Promise<PlannerEntry[]> {
  const appointmentsQuery = new URLSearchParams({
    business_id: `eq.${businessId}`,
    status: "in.(REQUESTED,CONFIRMED)",
    order: "scheduled_at.asc",
    limit: "500",
    select: "id,customer_id,scheduled_at,status,created_at,lead_id",
  });
  appointmentsQuery.append("scheduled_at", `gte.${from.toISOString()}`);
  appointmentsQuery.append("scheduled_at", `lt.${to.toISOString()}`);
  const dayFrom = from.toISOString().slice(0, 10);
  const dayTo = new Date(to.getTime() + 24 * 3_600_000).toISOString().slice(0, 10);
  const calendarQuery = new URLSearchParams({
    business_id: `eq.${businessId}`,
    status: "eq.CONFIRMED",
    order: "event_date.asc,event_time.asc",
    limit: "500",
    select: "id,customer_id,event_date,event_time,status,notes,service_name,title,created_at",
  });
  calendarQuery.append("event_date", `gte.${dayFrom}`);
  calendarQuery.append("event_date", `lte.${dayTo}`);

  const [appointments, calendar] = await Promise.all([
    rows<AppointmentRow>("appointments", appointmentsQuery),
    rows<CalendarRow>("crm_calendar_events", calendarQuery),
  ]);

  const entries: PlannerEntry[] = [];
  for (const item of appointments) {
    if (!item.scheduled_at) continue;
    // Customer reminders only for confirmed appointments; owner alerts for both.
    entries.push({
      source: "appointment",
      id: item.id,
      customerId: item.status === "CONFIRMED" ? item.customer_id : null,
      startsAt: item.scheduled_at,
      createdAt: item.created_at,
      title: "Rendez-vous AUTO 9",
    });
  }
  for (const item of calendar) {
    if (item.notes?.startsWith(TIME_TO_DEFINE_NOTE)) continue; // horaire à définir
    const start = parisToUtc(item.event_date, item.event_time.slice(0, 5));
    if (start < from || start >= to) continue;
    entries.push({
      source: "calendar",
      id: item.id,
      customerId: item.customer_id,
      startsAt: start.toISOString(),
      createdAt: item.created_at,
      title: (item.service_name || item.title || "Rendez-vous AUTO 9").slice(0, 160),
    });
  }
  return entries;
}

async function loadPlannerQuotes(businessId: string, now: Date): Promise<PlannerQuote[]> {
  const quotes = await rows<{ id: string; sent_at: string; status: string }>("quotes", new URLSearchParams({
    business_id: `eq.${businessId}`,
    status: "eq.SENT",
    sent_at: `gte.${new Date(now.getTime() - 16 * 24 * 3_600_000).toISOString()}`,
    limit: "500",
    select: "id,sent_at,status",
  }));
  if (!quotes.length) return [];
  const jobs = await rows<{ quote_id: string }>("jobs", new URLSearchParams({
    business_id: `eq.${businessId}`,
    quote_id: `in.(${quotes.map((q) => q.id).filter((id) => UUID.test(id)).join(",")})`,
    select: "quote_id",
  }));
  const withJob = new Set(jobs.map((job) => job.quote_id));
  return quotes.map((quote) => ({ id: quote.id, sentAt: quote.sent_at, status: quote.status, hasJob: withJob.has(quote.id) }));
}

async function loadPlannerJobs(businessId: string, now: Date): Promise<PlannerJob[]> {
  const jobs = await rows<{ id: string; customer_id: string; status: string; completed_at: string }>("jobs", new URLSearchParams({
    business_id: `eq.${businessId}`,
    status: "in.(COMPLETED,PAID)",
    completed_at: `gte.${new Date(now.getTime() - 95 * 24 * 3_600_000).toISOString()}`,
    limit: "1000",
    select: "id,customer_id,status,completed_at",
  }));
  if (!jobs.length) return [];
  const reviews = await rows<{ job_id: string }>("review_requests", new URLSearchParams({
    business_id: `eq.${businessId}`,
    job_id: `in.(${jobs.map((job) => job.id).filter((id) => UUID.test(id)).join(",")})`,
    select: "job_id",
  }));
  const reviewed = new Set(reviews.map((review) => review.job_id));
  return jobs.map((job) => ({ id: job.id, customerId: job.customer_id, status: job.status, completedAt: job.completed_at, hasReviewRequest: reviewed.has(job.id) }));
}

// Deterministic UUID (v4 layout) from a stable string: same job -> same
// idempotency key for request_job_review, whatever the number of ticks.
export function stableUuid(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex").slice(0, 32).split("");
  hex[12] = "4";
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const value = hex.join("");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

export type SchedulerResult = { planned: number; enqueued: number; reviews: number; errors: number };

export async function runAutomationScheduler(businessId: string, now: Date = new Date()): Promise<SchedulerResult> {
  const settings = await loadRuleSettings(businessId);
  const anyScheduled = automationPolicy.some((rule) => settings[rule.id].enabled && settings[rule.id].activatedAt);
  if (!anyScheduled) return { planned: 0, enqueued: 0, reviews: 0, errors: 0 };

  const [entries, quotes, jobs] = await Promise.all([
    loadPlannerEntries(businessId, new Date(now.getTime() - 2 * 3_600_000), new Date(now.getTime() + 3 * 24 * 3_600_000)),
    loadPlannerQuotes(businessId, now),
    loadPlannerJobs(businessId, now),
  ]);
  const plan = planAutomations({ now, settings, entries, quotes, jobs });

  let enqueued = 0;
  let errors = 0;
  for (const event of plan.events) {
    try {
      const result = await supabaseRest<{ inserted?: boolean }>("rpc/enqueue_automation_outbox", "POST", {
        p_business_id: businessId,
        p_event_type: event.eventType,
        p_dedup_key: event.dedupKey,
        p_channel: event.channel,
        p_payload: { ...event.payload, rule: event.rule },
        p_available_at: event.availableAt,
      });
      if (result && !Array.isArray(result) && result.inserted) enqueued += 1;
    } catch {
      errors += 1;
    }
  }

  let reviews = 0;
  for (const jobId of plan.reviewJobIds) {
    try {
      if (!(await customerAcceptsMarketingForJob(businessId, jobId))) continue;
      await requestJobReview({ idempotencyKey: stableUuid(`auto9-review:${jobId}`), jobId });
      reviews += 1;
    } catch {
      // Lifecycle not eligible (e.g. lead not BOOKED) or already requested.
      errors += 1;
    }
  }

  return { planned: plan.events.length + plan.reviewJobIds.length, enqueued, reviews, errors };
}

async function customerAcceptsMarketingForJob(businessId: string, jobId: string): Promise<boolean> {
  const [job] = await rows<{ customer_id: string }>("jobs", new URLSearchParams({ business_id: `eq.${businessId}`, id: `eq.${jobId}`, limit: "1", select: "customer_id" }));
  if (!job) return false;
  const [customer] = await rows<{ email: string | null; email_opt_out_at: string | null; marketing_opt_out_at: string | null }>("customers", new URLSearchParams({
    business_id: `eq.${businessId}`, id: `eq.${job.customer_id}`, limit: "1", select: "email,email_opt_out_at,marketing_opt_out_at",
  }));
  return Boolean(customer?.email?.trim() && !customer.email_opt_out_at && !customer.marketing_opt_out_at);
}

// Planificateur pur : à partir d'un instantané des données et de l'heure
// courante, liste les envois dus maintenant. Aucune E/S ici (testable).
//
// Principe « juste à temps » : rien n'est mis en file à l'avance. À chaque
// passage, chaque occurrence due est proposée avec une clé de déduplication
// stable ; la base garantit qu'elle n'est insérée qu'une fois. Une occurrence
// devenue obsolète (rendez-vous déplacé, devis accepté...) n'est plus
// proposée, et celle déjà en file est annulée au moment de l'envoi.
//
// Non-rétroactivité : une règle ne concerne que les faits survenus après sa
// date d'activation (rendez-vous créé, devis envoyé, prestation terminée).

import {
  automationDedupKey,
  type AutomationEventType,
  type AutomationRuleId,
  type RuleSettings,
} from "./automation-policy";
import { addDays, parisDay, parisToUtc } from "./paris-time";

export type PlannerEntry = {
  source: "appointment" | "calendar";
  id: string;
  customerId: string | null;
  startsAt: string; // ISO instant
  createdAt: string;
  title: string;
};

export type PlannerQuote = { id: string; sentAt: string; status: string; hasJob: boolean };

export type PlannerJob = {
  id: string;
  customerId: string;
  status: string;
  completedAt: string;
  hasReviewRequest: boolean;
};

export type PlannerInput = {
  now: Date;
  settings: RuleSettings;
  entries: PlannerEntry[]; // non-cancelled, timed, around now
  quotes: PlannerQuote[]; // SENT quotes with sent_at
  jobs: PlannerJob[]; // COMPLETED / PAID with completed_at
};

export type PlannedEvent = {
  rule: AutomationRuleId;
  eventType: AutomationEventType;
  dedupKey: string;
  channel: "push" | "email";
  availableAt: string;
  payload: Record<string, unknown>;
};

export type PlannerOutput = { events: PlannedEvent[]; reviewJobIds: string[] };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function activeAt(settings: RuleSettings, rule: AutomationRuleId, anchor: Date): boolean {
  const setting = settings[rule];
  if (!setting?.enabled || !setting.activatedAt) return false;
  const activation = Date.parse(setting.activatedAt);
  return Number.isFinite(activation) && anchor.getTime() >= activation;
}

function inWindow(now: Date, due: Date, until: Date): boolean {
  return now.getTime() >= due.getTime() && now.getTime() < until.getTime();
}

export function planAutomations(input: PlannerInput): PlannerOutput {
  const { now, settings } = input;
  const events: PlannedEvent[] = [];
  const reviewJobIds: string[] = [];
  const today = parisDay(now);

  // Owner — programme du jour et dossiers sans date, à 8h (fenêtre jusqu'à midi).
  const morning = parisToUtc(today, "08:00");
  if (inWindow(now, morning, parisToUtc(today, "12:00"))) {
    if (activeAt(settings, "daily_digest", morning)) {
      events.push({ rule: "daily_digest", eventType: "owner.daily_digest.v1", dedupKey: automationDedupKey("daily_digest", today), channel: "push", availableAt: morning.toISOString(), payload: { day: today } });
    }
    if (activeAt(settings, "missing_date", morning)) {
      events.push({ rule: "missing_date", eventType: "owner.missing_date.v1", dedupKey: automationDedupKey("missing_date", today), channel: "push", availableAt: morning.toISOString(), payload: { day: today } });
    }
  }

  // Owner — la veille à 18h (fenêtre jusqu'à 23h).
  const evening = parisToUtc(today, "18:00");
  if (inWindow(now, evening, parisToUtc(today, "23:00")) && activeAt(settings, "previous_evening", evening)) {
    const tomorrow = addDays(today, 1);
    events.push({ rule: "previous_evening", eventType: "owner.previous_evening.v1", dedupKey: automationDedupKey("previous_evening", tomorrow), channel: "push", availableAt: evening.toISOString(), payload: { day: tomorrow } });
  }

  const seenCustomerStarts = new Set<string>();
  const appointmentStarts = new Set(
    input.entries.filter((entry) => entry.source === "appointment" && entry.customerId).map((entry) => `${entry.customerId}|${Date.parse(entry.startsAt)}`),
  );

  for (const entry of input.entries) {
    const start = new Date(entry.startsAt);
    if (!Number.isFinite(start.getTime())) continue;
    const startIso = start.toISOString();

    // Owner — 1h avant.
    const oneHour = new Date(start.getTime() - HOUR);
    if (inWindow(now, oneHour, start) && activeAt(settings, "one_hour", oneHour)) {
      events.push({
        rule: "one_hour", eventType: "owner.one_hour.v1", channel: "push", availableAt: oneHour.toISOString(),
        dedupKey: automationDedupKey("one_hour", `${entry.source}-${entry.id}`, startIso),
        payload: { source: entry.source, entryId: entry.id, startsAt: startIso, title: entry.title },
      });
    }

    if (!entry.customerId) continue;
    const created = new Date(entry.createdAt);
    const customerStart = `${entry.customerId}|${start.getTime()}`;

    // Client — confirmation d'un rendez-vous saisi au calendrier (les rendez-vous
    // du pipeline ont déjà leur confirmation transactionnelle historique).
    if (entry.source === "calendar" && start.getTime() > now.getTime() && !appointmentStarts.has(customerStart) && activeAt(settings, "booking_confirmation", created)) {
      events.push({
        rule: "booking_confirmation", eventType: "calendar.booking_confirmed.v1", channel: "email", availableAt: created.toISOString(),
        dedupKey: automationDedupKey("booking_confirmation", `calendar-${entry.id}`, startIso),
        payload: { source: entry.source, entryId: entry.id, customerId: entry.customerId, startsAt: startIso, title: entry.title },
      });
    }

    // Client — rappel J-1 à 10h, jusqu'à 2h avant le rendez-vous.
    if (seenCustomerStarts.has(customerStart)) continue;
    seenCustomerStarts.add(customerStart);
    const reminder = parisToUtc(addDays(parisDay(start), -1), "10:00");
    if (inWindow(now, reminder, new Date(start.getTime() - 2 * HOUR)) && activeAt(settings, "appointment_reminder", created)) {
      events.push({
        rule: "appointment_reminder", eventType: "appointment.reminder.v1", channel: "email", availableAt: reminder.toISOString(),
        dedupKey: automationDedupKey("appointment_reminder", entry.customerId, startIso),
        payload: { source: entry.source, entryId: entry.id, customerId: entry.customerId, startsAt: startIso, title: entry.title },
      });
    }
  }

  // Client — relances devis J+2 (jusqu'à J+7) et J+7 (jusqu'à J+14), à 10h.
  for (const quote of input.quotes) {
    if (quote.status !== "SENT" || quote.hasJob) continue;
    const sent = new Date(quote.sentAt);
    if (!Number.isFinite(sent.getTime())) continue;
    for (const [rule, days, windowDays] of [["quote_followup_2", 2, 5], ["quote_followup_7", 7, 7]] as const) {
      const due = parisToUtc(addDays(parisDay(sent), days), "10:00");
      if (inWindow(now, due, new Date(due.getTime() + windowDays * DAY)) && activeAt(settings, rule, sent)) {
        events.push({
          rule, eventType: "quote.followup.v1", channel: "email", availableAt: due.toISOString(),
          dedupKey: automationDedupKey(rule, quote.id),
          payload: { quoteId: quote.id, stage: days, sentAt: sent.toISOString() },
        });
      }
    }
  }

  for (const job of input.jobs) {
    const completed = new Date(job.completedAt);
    if (!Number.isFinite(completed.getTime())) continue;

    // Client — avis Google le lendemain à 10h (fenêtre 14 jours), via la RPC
    // canonique request_job_review (prestation payée uniquement).
    const reviewDue = parisToUtc(addDays(parisDay(completed), 1), "10:00");
    if (job.status === "PAID" && !job.hasReviewRequest && inWindow(now, reviewDue, new Date(reviewDue.getTime() + 14 * DAY)) && activeAt(settings, "review", completed)) {
      reviewJobIds.push(job.id);
    }

    // Client — fidélisation J+60 à 10h (fenêtre 30 jours).
    const retentionDue = parisToUtc(addDays(parisDay(completed), 60), "10:00");
    if (["COMPLETED", "PAID"].includes(job.status) && inWindow(now, retentionDue, new Date(retentionDue.getTime() + 30 * DAY)) && activeAt(settings, "retention_60", completed)) {
      events.push({
        rule: "retention_60", eventType: "customer.retention.v1", channel: "email", availableAt: retentionDue.toISOString(),
        dedupKey: automationDedupKey("retention_60", job.id),
        payload: { jobId: job.id, customerId: job.customerId, completedAt: completed.toISOString() },
      });
    }
  }

  return { events, reviewJobIds };
}

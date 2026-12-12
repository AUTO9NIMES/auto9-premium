// Proposed schedule; no delivery is enabled by this module alone.
export const automationPolicy = [
  { id: "daily_digest", audience: "owner", schedule: "daily 08:00", channel: "email" },
  { id: "previous_evening", audience: "owner", schedule: "previous day 18:00", channel: "push" },
  { id: "one_hour", audience: "owner", schedule: "appointment -60m", channel: "push" },
  { id: "missing_date", audience: "owner", schedule: "daily 08:00", channel: "email" },
  { id: "booking_confirmation", audience: "customer", schedule: "on confirmation", channel: "email" },
  { id: "appointment_reminder", audience: "customer", schedule: "appointment -24h", channel: "email" },
  { id: "quote_followup_2", audience: "customer", schedule: "sent +2d", channel: "email" },
  { id: "quote_followup_7", audience: "customer", schedule: "sent +7d", channel: "email" },
  { id: "review", audience: "customer", schedule: "completed +1d", channel: "email" },
  { id: "retention_60", audience: "customer", schedule: "completed +60d", channel: "email" },
] as const;
export const automationTimeZone = "Europe/Paris";
export type AutomationRuleId = typeof automationPolicy[number]["id"];
// Include the appointment revision or quote version in the occurrence ID.
export function automationDedupKey(businessId: string, rule: AutomationRuleId, occurrenceId: string): string {
  return JSON.stringify([businessId, rule, occurrenceId]);
}

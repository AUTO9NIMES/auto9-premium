// Catalogue des rappels et relances AUTO 9 (reprend et complète la
// configuration préparée sur feature/auto9-automation-controls).
// Toutes les heures sont des heures de Paris.

export const automationTimeZone = "Europe/Paris";

export type AutomationRuleId =
  | "daily_digest"
  | "previous_evening"
  | "one_hour"
  | "missing_date"
  | "booking_confirmation"
  | "appointment_reminder"
  | "quote_followup_2"
  | "quote_followup_7"
  | "review"
  | "retention_60";

export type AutomationEventType =
  | "owner.daily_digest.v1"
  | "owner.previous_evening.v1"
  | "owner.one_hour.v1"
  | "owner.missing_date.v1"
  | "appointment.reminder.v1"
  | "calendar.booking_confirmed.v1"
  | "quote.followup.v1"
  | "customer.retention.v1";

export type AutomationRule = {
  id: AutomationRuleId;
  label: string;
  description: string;
  audience: "owner" | "customer";
  channel: "push" | "email";
  // transactional: lié à une prestation ou un devis en cours ;
  // marketing: sollicitation (avis, fidélisation), bloquée par l'opposition marketing.
  consent: "internal" | "transactional" | "marketing";
  // Règle active sans réglage explicite (comportement historique préservé).
  enabledByDefault: boolean;
};

export const automationPolicy: readonly AutomationRule[] = [
  { id: "daily_digest", label: "Programme du jour à 8h", description: "Les rendez-vous du jour sur ton iPhone à 8h.", audience: "owner", channel: "push", consent: "internal", enabledByDefault: false },
  { id: "previous_evening", label: "Rappel la veille à 18h", description: "Le programme du lendemain à 18h.", audience: "owner", channel: "push", consent: "internal", enabledByDefault: false },
  { id: "one_hour", label: "Notification 1h avant", description: "Une notification une heure avant chaque rendez-vous horodaté.", audience: "owner", channel: "push", consent: "internal", enabledByDefault: false },
  { id: "missing_date", label: "Alerte dossier sans date", description: "Chaque matin à 8h, les dossiers actifs sans date d’intervention.", audience: "owner", channel: "push", consent: "internal", enabledByDefault: false },
  { id: "booking_confirmation", label: "Confirmation de réservation", description: "Email au client dès qu’un rendez-vous est confirmé.", audience: "customer", channel: "email", consent: "transactional", enabledByDefault: true },
  { id: "appointment_reminder", label: "Rappel client J-1", description: "Email au client la veille du rendez-vous à 10h.", audience: "customer", channel: "email", consent: "transactional", enabledByDefault: false },
  { id: "quote_followup_2", label: "Relance devis J+2", description: "Si le devis envoyé n’a pas de réponse après 2 jours (envoi à 10h).", audience: "customer", channel: "email", consent: "transactional", enabledByDefault: false },
  { id: "quote_followup_7", label: "Relance devis J+7", description: "Dernière relance 7 jours après l’envoi (10h).", audience: "customer", channel: "email", consent: "transactional", enabledByDefault: false },
  { id: "review", label: "Demande d’avis Google", description: "Le lendemain d’une prestation payée, à 10h.", audience: "customer", channel: "email", consent: "marketing", enabledByDefault: false },
  { id: "retention_60", label: "Fidélisation J+60", description: "60 jours après la prestation, si le client n’est pas revenu.", audience: "customer", channel: "email", consent: "marketing", enabledByDefault: false },
];

export const automationRuleIds = automationPolicy.map((rule) => rule.id);

export function isAutomationRuleId(value: unknown): value is AutomationRuleId {
  return typeof value === "string" && (automationRuleIds as string[]).includes(value);
}

export function automationRule(id: AutomationRuleId): AutomationRule {
  return automationPolicy.find((rule) => rule.id === id)!;
}

export const scheduledEventTypes: readonly AutomationEventType[] = [
  "owner.daily_digest.v1",
  "owner.previous_evening.v1",
  "owner.one_hour.v1",
  "owner.missing_date.v1",
  "appointment.reminder.v1",
  "calendar.booking_confirmed.v1",
  "quote.followup.v1",
  "customer.retention.v1",
];

export function isScheduledEventType(value: string): value is AutomationEventType {
  return (scheduledEventTypes as readonly string[]).includes(value);
}

// One outbox row per rule occurrence. Occurrence identities include the
// scheduled instant, so a rescheduled appointment gets a new key and the old
// one is cancelled at delivery time.
export function automationDedupKey(rule: AutomationRuleId, ...occurrence: string[]): string {
  return [rule, ...occurrence].join(":").slice(0, 500);
}

export type RuleSetting = { enabled: boolean; activatedAt: string | null };
export type RuleSettings = Record<AutomationRuleId, RuleSetting>;

export function resolveRuleSettings(rows: { rule_id: string; enabled: boolean; activated_at: string | null }[]): RuleSettings {
  const settings = {} as RuleSettings;
  for (const rule of automationPolicy) {
    const row = rows.find((item) => item.rule_id === rule.id);
    settings[rule.id] = row
      ? { enabled: row.enabled, activatedAt: row.activated_at }
      : { enabled: rule.enabledByDefault, activatedAt: null };
  }
  return settings;
}

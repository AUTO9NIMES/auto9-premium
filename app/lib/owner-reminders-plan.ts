// Rappels internes du gérant (notifications iPhone), version lecture seule.
// Module pur : à partir du planning et de l'heure courante, liste les
// notifications dues maintenant. Toutes les heures sont celles de Paris.

import { addDays, parisDay, parisToUtc } from "./paris-time";

export type OwnerPlanningEntry = {
  id: string; // "appointment:<uuid>" | "calendar:<uuid>"
  title: string;
  date: string; // YYYY-MM-DD (Paris)
  time: string | null; // HH:MM (Paris) or null = horaire à définir
};

export type OwnerReminder = {
  key: string; // stable occurrence key (deduplication)
  title: string;
  body: string;
  url: string;
};

export type OwnerReminderInput = {
  now: Date;
  today: OwnerPlanningEntry[];
  tomorrow: OwnerPlanningEntry[];
  missingDateNames: string[] | null; // null = not loaded (outside 8h window)
};

const HOUR = 3_600_000;

function sortByTime(entries: OwnerPlanningEntry[]) {
  return [...entries].sort((a, b) => (a.time ?? "99:99").localeCompare(b.time ?? "99:99"));
}

function list(entries: OwnerPlanningEntry[]) {
  const lines = sortByTime(entries).slice(0, 6).map((entry) => `${entry.time ?? "Horaire à définir"} · ${entry.title}`);
  if (entries.length > 6) lines.push(`+ ${entries.length - 6} autre(s)`);
  return lines.join("\n");
}

function plural(count: number, word: string) {
  return `${count} ${word}${count > 1 ? "s" : ""}`;
}

export function inMorningWindow(now: Date): boolean {
  const today = parisDay(now);
  return now >= parisToUtc(today, "08:00") && now < parisToUtc(today, "12:00");
}

export function inEveningWindow(now: Date): boolean {
  const today = parisDay(now);
  return now >= parisToUtc(today, "18:00") && now < parisToUtc(today, "23:00");
}

export function planOwnerReminders(input: OwnerReminderInput): OwnerReminder[] {
  const { now } = input;
  const today = parisDay(now);
  const reminders: OwnerReminder[] = [];

  // 8h — programme du jour (rien s'il n'y a aucun rendez-vous).
  if (inMorningWindow(now) && input.today.length) {
    reminders.push({
      key: `daily_digest:${today}`,
      title: `Aujourd’hui : ${input.today.length} rendez-vous`,
      body: list(input.today),
      url: "/crm/calendar",
    });
  }

  // 8h — dossiers actifs sans date.
  if (inMorningWindow(now) && input.missingDateNames?.length) {
    const names = input.missingDateNames;
    reminders.push({
      key: `missing_date:${today}`,
      title: `${plural(names.length, "dossier")} sans date`,
      body: names.slice(0, 6).join(", ") + (names.length > 6 ? "…" : ""),
      url: "/crm/pipeline",
    });
  }

  // 18h — programme du lendemain.
  if (inEveningWindow(now) && input.tomorrow.length) {
    const tomorrow = addDays(today, 1);
    reminders.push({
      key: `previous_evening:${tomorrow}`,
      title: `Demain : ${input.tomorrow.length} rendez-vous`,
      body: list(input.tomorrow),
      url: "/crm/calendar",
    });
  }

  // 1h avant chaque rendez-vous horodaté. La clé contient l'horaire : un
  // rendez-vous déplacé produit une nouvelle notification au bon moment,
  // et l'ancien horaire n'est plus proposé.
  for (const entry of [...input.today, ...input.tomorrow]) {
    if (!entry.time) continue;
    const start = parisToUtc(entry.date, entry.time);
    if (now.getTime() >= start.getTime() - HOUR && now.getTime() < start.getTime()) {
      reminders.push({
        key: `one_hour:${entry.id}:${entry.date}T${entry.time}`,
        title: `Dans 1h · ${entry.time}`,
        body: entry.title,
        url: "/crm/calendar",
      });
    }
  }

  return reminders;
}

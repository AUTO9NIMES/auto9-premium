import "server-only";

import { createHash, createHmac } from "node:crypto";
import { BlobNotFoundError, del, head, put } from "@vercel/blob";
import webpush from "web-push";
import { loadSharedPlanning } from "./shared-planning";
import { supabaseRest } from "./supabase";
import { addDays, parisDay } from "./paris-time";
import { inMorningWindow, planOwnerReminders, type OwnerReminder } from "./owner-reminders-plan";
import { TIME_TO_DEFINE_NOTE } from "../crm-v2/calendar/quick-add";

// Rappels internes du gérant — version LECTURE SEULE de la base.
// Rien n'est écrit dans Supabase. La seule mémoire (appareils inscrits,
// notifications déjà envoyées) vit dans le stockage Vercel Blob du projet,
// sous un chemin dérivé d'un secret (le store est public).
//
// Variables : AUTO9_REMINDERS_SECRET (déclencheur + chemin de stockage),
// VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT,
// AUTO9_OWNER_REMINDERS=off pour tout couper.

export type PushSubscriptionRecord = { endpoint: string; keys: { p256dh: string; auth: string }; addedAt: string };

function secret(): string {
  const value = process.env.AUTO9_REMINDERS_SECRET?.trim();
  if (!value) throw new Error("AUTO9_REMINDERS_SECRET is not configured.");
  return value;
}

function storageRoot(): string {
  const folder = createHmac("sha256", secret()).update("auto9-owner-reminders:v1").digest("hex").slice(0, 32);
  return `owner-reminders/${folder}`;
}

export function pushConfig(): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: process.env.VAPID_SUBJECT?.trim() || "mailto:contact@auto9nimes.com" };
}

export function remindersEnabled(): boolean {
  return process.env.AUTO9_OWNER_REMINDERS?.trim().toLowerCase() !== "off";
}

// ---------- Appareils inscrits ----------

const subscriptionsPath = () => `${storageRoot()}/subscriptions.json`;

export async function loadSubscriptions(): Promise<PushSubscriptionRecord[]> {
  try {
    const meta = await head(subscriptionsPath());
    const response = await fetch(`${meta.url}?v=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) return [];
    const data = (await response.json()) as unknown;
    return Array.isArray(data) ? (data as PushSubscriptionRecord[]).filter((item) => typeof item?.endpoint === "string") : [];
  } catch {
    return []; // not found yet
  }
}

async function saveSubscriptions(items: PushSubscriptionRecord[]) {
  await put(subscriptionsPath(), JSON.stringify(items.slice(-10)), {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
  });
}

export async function addSubscription(subscription: { endpoint: string; keys: { p256dh: string; auth: string } }) {
  const items = (await loadSubscriptions()).filter((item) => item.endpoint !== subscription.endpoint);
  items.push({ endpoint: subscription.endpoint, keys: subscription.keys, addedAt: new Date().toISOString() });
  await saveSubscriptions(items);
}

export async function removeSubscription(endpoint: string) {
  const items = await loadSubscriptions();
  const next = items.filter((item) => item.endpoint !== endpoint);
  if (next.length !== items.length) await saveSubscriptions(next);
}

// Returns how many devices accepted the notification. Expired devices
// (404/410) are removed so they are never retried.
export async function pushToOwner(reminder: Pick<OwnerReminder, "title" | "body" | "url" | "key">): Promise<number> {
  const config = pushConfig();
  if (!config) return 0;
  const subscriptions = await loadSubscriptions();
  const expired: string[] = [];
  let delivered = 0;
  const payload = JSON.stringify({ title: reminder.title.slice(0, 120), body: reminder.body.slice(0, 600), url: reminder.url, tag: reminder.key.slice(0, 120) });
  for (const subscription of subscriptions) {
    try {
      await webpush.sendNotification(subscription, payload, { vapidDetails: config, TTL: 6 * 3600, urgency: "high" });
      delivered += 1;
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) expired.push(subscription.endpoint);
    }
  }
  if (expired.length) {
    await saveSubscriptions(subscriptions.filter((item) => !expired.includes(item.endpoint))).catch(() => null);
  }
  return delivered;
}

// ---------- Anti-doublon ----------

function markerPath(key: string) {
  return `${storageRoot()}/sent/${createHash("sha256").update(key).digest("hex").slice(0, 40)}.json`;
}

// Claims an occurrence. Returns false if it was already sent or if the
// claim cannot be confirmed (fail closed: better miss than send twice).
async function claim(key: string): Promise<boolean> {
  const path = markerPath(key);
  try {
    await head(path);
    return false; // already sent
  } catch (error) {
    if (!(error instanceof BlobNotFoundError)) return false;
  }
  try {
    await put(path, JSON.stringify({ key, at: new Date().toISOString() }), {
      access: "public",
      addRandomSuffix: false,
      allowOverwrite: false,
      contentType: "application/json",
    });
    return true;
  } catch {
    return false;
  }
}

async function release(key: string) {
  await del(markerPath(key)).catch(() => null);
}

// ---------- Lecture du CRM (aucune écriture) ----------

async function loadMissingDateNames(businessId: string): Promise<string[]> {
  const leads = await supabaseRest<{ id: string; customer_id: string }>(
    "leads",
    "GET",
    null,
    `business_id=eq.${businessId}&lifecycle_status=in.(QUALIFIED,CONTACTED,QUOTE_SENT,BOOKED)&performance_date=is.null&order=created_at.asc&limit=200&select=id,customer_id`,
  );
  if (!Array.isArray(leads) || !leads.length) return [];
  const ids = leads.map((lead) => lead.id).join(",");
  const [appointments, events] = await Promise.all([
    supabaseRest<{ lead_id: string }>("appointments", "GET", null, `business_id=eq.${businessId}&lead_id=in.(${ids})&status=neq.CANCELLED&select=lead_id`),
    supabaseRest<{ lead_id: string; notes: string | null }>("crm_calendar_events", "GET", null, `business_id=eq.${businessId}&lead_id=in.(${ids})&status=neq.CANCELLED&select=lead_id,notes`),
  ]);
  const dated = new Set([
    ...(Array.isArray(appointments) ? appointments : []).map((row) => row.lead_id),
    ...(Array.isArray(events) ? events : []).filter((row) => !row.notes?.startsWith(TIME_TO_DEFINE_NOTE)).map((row) => row.lead_id),
  ]);
  const missing = leads.filter((lead) => !dated.has(lead.id));
  if (!missing.length) return [];
  const customers = await supabaseRest<{ id: string; full_name: string }>(
    "customers",
    "GET",
    null,
    `business_id=eq.${businessId}&id=in.(${[...new Set(missing.map((lead) => lead.customer_id))].join(",")})&select=id,full_name`,
  );
  const byId = new Map((Array.isArray(customers) ? customers : []).map((c) => [c.id, c.full_name]));
  return missing.map((lead) => byId.get(lead.customer_id)?.trim() || "Client");
}

export type OwnerRemindersResult = {
  enabled: boolean;
  devices: number;
  due: number;
  sent: number;
  skipped: number;
  failed: number;
};

export async function runOwnerReminders(businessId: string, now: Date = new Date()): Promise<OwnerRemindersResult> {
  const result: OwnerRemindersResult = { enabled: remindersEnabled(), devices: 0, due: 0, sent: 0, skipped: 0, failed: 0 };
  if (!result.enabled || !pushConfig()) return result;
  result.devices = (await loadSubscriptions()).length;
  if (!result.devices) return result;

  const today = parisDay(now);
  const tomorrow = addDays(today, 1);
  const [todayEntries, tomorrowEntries, missingDateNames] = await Promise.all([
    loadSharedPlanning(businessId, today, tomorrow),
    loadSharedPlanning(businessId, tomorrow, addDays(today, 2)),
    inMorningWindow(now) ? loadMissingDateNames(businessId) : Promise.resolve(null),
  ]);

  const reminders = planOwnerReminders({ now, today: todayEntries, tomorrow: tomorrowEntries, missingDateNames });
  result.due = reminders.length;

  for (const reminder of reminders) {
    if (!(await claim(reminder.key))) {
      result.skipped += 1;
      continue;
    }
    const delivered = await pushToOwner(reminder).catch(() => 0);
    if (delivered > 0) {
      result.sent += 1;
    } else {
      // Nothing reached a device: free the slot so the next run retries
      // while the reminder is still in its window.
      await release(reminder.key);
      result.failed += 1;
    }
  }
  return result;
}

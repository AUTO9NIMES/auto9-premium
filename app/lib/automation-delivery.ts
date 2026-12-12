import "server-only";

import { supabaseRest } from "./supabase";
import { loadSharedPlanning } from "./shared-planning";
import { loadCustomerConsent, oneClickOptOutUrl, optOutUrl, type OptOutScope } from "./consent";
import { emeraldEmail, escapeHtml } from "./quote-email";
import { addDays, formatParisDateLong, formatParisTime, parisToUtc } from "./paris-time";
import { formatCents } from "./quote-document";
import { site, siteOrigin } from "./site";
import { loadRuleSettings } from "./automation-scheduler";
import type { AutomationOutboxEvent } from "./crm";
import type { AutomationRuleId } from "./automation-policy";
import { TIME_TO_DEFINE_NOTE } from "../crm-v2/calendar/quick-add";

// Résolution d'un envoi planifié au moment de la livraison.
// Chaque résolution revérifie que l'occurrence est toujours valable ; sinon
// l'envoi est annulé (jamais envoyé) avec une raison lisible.

export const OWNER_PUSH_RECIPIENT = "push:owner";

export type ResolvedDelivery =
  | { action: "cancel"; reason: string }
  | {
      action: "deliver";
      recipient: string; // email, or OWNER_PUSH_RECIPIENT
      customerName: string;
      subject: string;
      text: string;
      html: string;
      url: string;
      optOut?: { customerId: string; scope: OptOutScope };
    };

type Payload = Record<string, unknown>;

function str(payload: Payload, key: string): string {
  const value = payload[key];
  return typeof value === "string" ? value : "";
}

async function one<T>(table: string, query: string): Promise<T | null> {
  const result = await supabaseRest<T>(table, "GET", null, query);
  return Array.isArray(result) ? ((result[0] as T) ?? null) : null;
}

async function many<T>(table: string, query: string): Promise<T[]> {
  const result = await supabaseRest<T>(table, "GET", null, query);
  return Array.isArray(result) ? (result as T[]) : [];
}

export function ownerEmail(): string | null {
  return process.env.AUTO9_OWNER_EMAIL?.trim() || process.env.RESEND_REPLY_TO?.trim() || null;
}

async function ownerRecipient(businessId: string, hasPush: (businessId: string) => Promise<boolean>): Promise<string | null> {
  if (await hasPush(businessId)) return OWNER_PUSH_RECIPIENT;
  return ownerEmail();
}

function ownerDelivery(recipient: string, title: string, lines: string[], path: string): ResolvedDelivery {
  const url = `${siteOrigin}${path}`;
  return {
    action: "deliver",
    recipient,
    customerName: "AUTO 9",
    subject: title,
    text: [...lines, "", url].join("\n"),
    html: `<div style="font-family:Arial,Helvetica,sans-serif;color:#20372c"><h2 style="color:#0b211a">${escapeHtml(title)}</h2>${lines.map((line) => `<p style="margin:4px 0">${escapeHtml(line)}</p>`).join("")}<p><a href="${escapeHtml(url)}">Ouvrir le CRM</a></p></div>`,
    url,
  };
}

// Revalidates a planned appointment occurrence against current data.
async function entryStillPlanned(businessId: string, payload: Payload): Promise<boolean> {
  const startsAt = Date.parse(str(payload, "startsAt"));
  const id = str(payload, "entryId");
  if (!Number.isFinite(startsAt) || !id) return false;
  if (str(payload, "source") === "appointment") {
    const row = await one<{ status: string; scheduled_at: string | null }>(
      "appointments",
      `business_id=eq.${businessId}&id=eq.${id}&limit=1&select=status,scheduled_at`,
    );
    return Boolean(row && row.status !== "CANCELLED" && row.status !== "COMPLETED" && row.scheduled_at && Date.parse(row.scheduled_at) === startsAt);
  }
  const row = await one<{ status: string; event_date: string; event_time: string; notes: string | null }>(
    "crm_calendar_events",
    `business_id=eq.${businessId}&id=eq.${id}&limit=1&select=status,event_date,event_time,notes`,
  );
  if (!row || row.status !== "CONFIRMED" || row.notes?.startsWith(TIME_TO_DEFINE_NOTE)) return false;
  return parisToUtc(row.event_date, row.event_time.slice(0, 5)).getTime() === startsAt;
}

function optOutFooter(customerId: string, scope: OptOutScope): string {
  const url = optOutUrl(customerId, scope);
  if (!url) return "";
  const label = scope === "all" ? "Ne plus recevoir d’emails automatiques" : "Ne plus recevoir ce type d’email";
  return `<a href="${escapeHtml(url)}" style="color:#7b8c83;">${label}</a>`;
}

function customerDelivery(input: {
  email: string;
  customerName: string;
  customerId: string;
  scope: OptOutScope;
  subject: string;
  title: string;
  paragraphs: string[];
  cta?: { label: string; href: string };
}): ResolvedDelivery {
  const unsubscribe = optOutUrl(input.customerId, input.scope);
  return {
    action: "deliver",
    recipient: input.email,
    customerName: input.customerName,
    subject: input.subject,
    text: [
      ...input.paragraphs,
      ...(input.cta ? ["", `${input.cta.label} : ${input.cta.href}`] : []),
      "",
      "À bientôt,",
      "Nicolas — AUTO 9",
      ...(unsubscribe ? ["", `Se désinscrire : ${unsubscribe}`] : []),
    ].join("\n"),
    html: emeraldEmail({ title: input.title, paragraphs: input.paragraphs, cta: input.cta, footer: optOutFooter(input.customerId, input.scope) }),
    url: input.cta?.href ?? siteOrigin,
    optOut: { customerId: input.customerId, scope: input.scope },
  };
}

export async function resolveScheduledDelivery(
  event: AutomationOutboxEvent,
  businessId: string,
  deps: { hasPush: (businessId: string) => Promise<boolean>; now?: Date },
): Promise<ResolvedDelivery> {
  const payload = (event.payload ?? {}) as Payload;
  const now = deps.now ?? new Date();
  const rule = str(payload, "rule") as AutomationRuleId;

  // A rule switched off after enqueue never sends.
  if (rule) {
    const settings = await loadRuleSettings(businessId);
    if (!settings[rule]?.enabled) return { action: "cancel", reason: "rule_disabled" };
  }

  switch (event.event_type) {
    case "owner.daily_digest.v1":
    case "owner.previous_evening.v1": {
      const day = str(payload, "day");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { action: "cancel", reason: "invalid_payload" };
      const entries = (await loadSharedPlanning(businessId, day, addDays(day, 1))).sort((a, b) => (a.time ?? "99").localeCompare(b.time ?? "99"));
      if (!entries.length) return { action: "cancel", reason: "nothing_planned" };
      const recipient = await ownerRecipient(businessId, deps.hasPush);
      if (!recipient) return { action: "cancel", reason: "no_owner_channel" };
      const dayLabel = formatParisDateLong(parisToUtc(day, "12:00"));
      const title = event.event_type === "owner.daily_digest.v1"
        ? `Aujourd’hui : ${entries.length} rendez-vous`
        : `Demain (${dayLabel}) : ${entries.length} rendez-vous`;
      const lines = entries.slice(0, 8).map((entry) => `${entry.time ?? "Horaire à définir"} · ${entry.title}`);
      if (entries.length > 8) lines.push(`+ ${entries.length - 8} autre(s)`);
      return ownerDelivery(recipient, title, lines, "/crm/calendar");
    }

    case "owner.one_hour.v1": {
      const startsAt = new Date(str(payload, "startsAt"));
      if (!(startsAt.getTime() > now.getTime())) return { action: "cancel", reason: "too_late" };
      if (!(await entryStillPlanned(businessId, payload))) return { action: "cancel", reason: "rescheduled_or_cancelled" };
      const recipient = await ownerRecipient(businessId, deps.hasPush);
      if (!recipient) return { action: "cancel", reason: "no_owner_channel" };
      return ownerDelivery(recipient, `Dans 1h · ${formatParisTime(startsAt)}`, [str(payload, "title") || "Rendez-vous AUTO 9"], "/crm/calendar");
    }

    case "owner.missing_date.v1": {
      const leads = await many<{ id: string; customer_id: string }>(
        "leads",
        `business_id=eq.${businessId}&lifecycle_status=in.(QUALIFIED,CONTACTED,QUOTE_SENT,BOOKED)&performance_date=is.null&order=created_at.asc&limit=200&select=id,customer_id`,
      );
      if (!leads.length) return { action: "cancel", reason: "nothing_missing" };
      const ids = leads.map((lead) => lead.id).join(",");
      const [appointments, events] = await Promise.all([
        many<{ lead_id: string }>("appointments", `business_id=eq.${businessId}&lead_id=in.(${ids})&status=neq.CANCELLED&select=lead_id`),
        many<{ lead_id: string; notes: string | null }>("crm_calendar_events", `business_id=eq.${businessId}&lead_id=in.(${ids})&status=neq.CANCELLED&select=lead_id,notes`),
      ]);
      const dated = new Set([
        ...appointments.map((row) => row.lead_id),
        ...events.filter((row) => !row.notes?.startsWith(TIME_TO_DEFINE_NOTE)).map((row) => row.lead_id),
      ]);
      const missing = leads.filter((lead) => !dated.has(lead.id));
      if (!missing.length) return { action: "cancel", reason: "nothing_missing" };
      const customers = await many<{ id: string; full_name: string }>(
        "customers",
        `business_id=eq.${businessId}&id=in.(${[...new Set(missing.map((lead) => lead.customer_id))].join(",")})&select=id,full_name`,
      );
      const names = missing.slice(0, 6).map((lead) => customers.find((c) => c.id === lead.customer_id)?.full_name || "Client");
      const recipient = await ownerRecipient(businessId, deps.hasPush);
      if (!recipient) return { action: "cancel", reason: "no_owner_channel" };
      return ownerDelivery(
        recipient,
        `${missing.length} dossier${missing.length > 1 ? "s" : ""} sans date`,
        [names.join(", ") + (missing.length > 6 ? "…" : "")],
        "/crm/pipeline",
      );
    }

    case "appointment.reminder.v1":
    case "calendar.booking_confirmed.v1": {
      const customerId = str(payload, "customerId");
      const startsAt = new Date(str(payload, "startsAt"));
      if (!customerId || !(startsAt.getTime() > now.getTime())) return { action: "cancel", reason: "too_late" };
      if (!(await entryStillPlanned(businessId, payload))) return { action: "cancel", reason: "rescheduled_or_cancelled" };
      const consent = await loadCustomerConsent(businessId, customerId);
      if (!consent?.email) return { action: "cancel", reason: "no_customer_email" };
      if (consent.emailOptOut) return { action: "cancel", reason: "customer_opted_out" };
      const when = `${formatParisDateLong(startsAt)} à ${formatParisTime(startsAt)}`;
      const confirmation = event.event_type === "calendar.booking_confirmed.v1";
      return customerDelivery({
        email: consent.email,
        customerName: consent.fullName,
        customerId,
        scope: "all",
        subject: confirmation ? "Votre rendez-vous AUTO 9 est confirmé" : "Rappel : votre rendez-vous AUTO 9 demain",
        title: confirmation ? "Rendez-vous confirmé" : "À demain !",
        paragraphs: [
          `Bonjour ${consent.fullName},`,
          confirmation
            ? `Votre rendez-vous est confirmé le ${when}${str(payload, "title") ? ` (${str(payload, "title")})` : ""}.`
            : `Petit rappel : nous intervenons le ${when}${str(payload, "title") ? ` pour ${str(payload, "title")}` : ""}.`,
          "Merci de prévoir un accès au véhicule. Un empêchement ? Répondez simplement à cet email ou écrivez-nous sur WhatsApp.",
        ],
        cta: { label: "Nous écrire sur WhatsApp", href: site.whatsapp },
      });
    }

    case "quote.followup.v1": {
      const quoteId = str(payload, "quoteId");
      const quote = await one<{ id: string; lead_id: string; status: string; quote_number: string | null; total_price: number | null; sent_at: string | null }>(
        "quotes",
        `business_id=eq.${businessId}&id=eq.${quoteId}&limit=1&select=id,lead_id,status,quote_number,total_price,sent_at`,
      );
      if (!quote || quote.status !== "SENT") return { action: "cancel", reason: "quote_no_longer_pending" };
      const job = await one<{ id: string }>("jobs", `business_id=eq.${businessId}&quote_id=eq.${quote.id}&limit=1&select=id`);
      if (job) return { action: "cancel", reason: "quote_converted" };
      const lead = await one<{ customer_id: string }>("leads", `business_id=eq.${businessId}&id=eq.${quote.lead_id}&limit=1&select=customer_id`);
      if (!lead) return { action: "cancel", reason: "invalid_payload" };
      const consent = await loadCustomerConsent(businessId, lead.customer_id);
      if (!consent?.email) return { action: "cancel", reason: "no_customer_email" };
      if (consent.emailOptOut) return { action: "cancel", reason: "customer_opted_out" };
      const label = quote.quote_number ? `devis n° ${quote.quote_number}` : "devis";
      const amount = quote.total_price ? ` de ${formatCents(Math.round(quote.total_price * 100))}` : "";
      const finalStage = payload.stage === 7;
      return customerDelivery({
        email: consent.email,
        customerName: consent.fullName,
        customerId: lead.customer_id,
        scope: "all",
        subject: finalStage ? `Votre ${label} AUTO 9 — on garde votre créneau ?` : `Votre ${label} AUTO 9`,
        title: finalStage ? "On garde votre créneau ?" : "Avez-vous pu consulter votre devis ?",
        paragraphs: [
          `Bonjour ${consent.fullName},`,
          finalStage
            ? `Je reviens une dernière fois vers vous au sujet de votre ${label}${amount}. Souhaitez-vous que je vous réserve une date ?`
            : `Je me permets de revenir vers vous au sujet de votre ${label}${amount}. Avez-vous des questions ?`,
          "Vous pouvez l’accepter directement depuis le lien reçu, ou me répondre ici ou sur WhatsApp.",
        ],
        cta: { label: "Répondre sur WhatsApp", href: site.whatsapp },
      });
    }

    case "customer.retention.v1": {
      const jobId = str(payload, "jobId");
      const customerId = str(payload, "customerId");
      const completedAt = str(payload, "completedAt");
      if (!jobId || !customerId || !completedAt) return { action: "cancel", reason: "invalid_payload" };
      const newer = await many<{ id: string }>(
        "jobs",
        `business_id=eq.${businessId}&customer_id=eq.${customerId}&id=neq.${jobId}&created_at=gt.${encodeURIComponent(completedAt)}&status=neq.CANCELLED&limit=1&select=id`,
      );
      if (newer.length) return { action: "cancel", reason: "customer_returned" };
      const consent = await loadCustomerConsent(businessId, customerId);
      if (!consent?.email) return { action: "cancel", reason: "no_customer_email" };
      if (consent.marketingOptOut) return { action: "cancel", reason: "customer_opted_out" };
      return customerDelivery({
        email: consent.email,
        customerName: consent.fullName,
        customerId,
        scope: "marketing",
        subject: "Votre véhicule mérite un nouveau coup d’éclat",
        title: "Retrouvez la joie du neuf",
        paragraphs: [
          `Bonjour ${consent.fullName},`,
          "Cela fait deux mois que nous avons pris soin de votre véhicule. C’est le bon moment pour un entretien et garder ce rendu impeccable.",
          "Réservez en quelques clics, je me déplace chez vous.",
        ],
        cta: { label: "Réserver ma prestation", href: `${siteOrigin}/devis` },
      });
    }

    default:
      throw new Error(`Unsupported automation event type: ${event.event_type}`);
  }
}

// Garde-fou pour les envois historiques (confirmation de rendez-vous, avis) :
// interrupteur coupé explicitement ou client opposé => annulation.
// Fail-open: if settings or consent cannot be read (e.g. migration not yet
// applied), historical deliveries keep their previous behaviour.
export async function legacyEventCancelReason(event: AutomationOutboxEvent, businessId: string): Promise<string | null> {
  try {
    return await legacyEventCancelReasonUnsafe(event, businessId);
  } catch {
    return null;
  }
}

async function legacyEventCancelReasonUnsafe(event: AutomationOutboxEvent, businessId: string): Promise<string | null> {
  const settings = await loadRuleSettings(businessId);
  let customerId: string | null = null;
  let scope: OptOutScope = "all";

  if (event.event_type === "appointment.confirmed.v1" && event.appointment_id) {
    if (!settings.booking_confirmation.enabled) return "rule_disabled";
    customerId = (await one<{ customer_id: string }>("appointments", `business_id=eq.${businessId}&id=eq.${event.appointment_id}&limit=1&select=customer_id`))?.customer_id ?? null;
  } else if (event.event_type === "review.requested.v1" && event.review_request_id) {
    scope = "marketing";
    const request = await one<{ job_id: string }>("review_requests", `business_id=eq.${businessId}&id=eq.${event.review_request_id}&limit=1&select=job_id`);
    customerId = request ? (await one<{ customer_id: string }>("jobs", `business_id=eq.${businessId}&id=eq.${request.job_id}&limit=1&select=customer_id`))?.customer_id ?? null : null;
  }
  if (!customerId) return null;
  const consent = await loadCustomerConsent(businessId, customerId);
  if (!consent) return null;
  if (scope === "all" ? consent.emailOptOut : consent.marketingOptOut) return "customer_opted_out";
  return null;
}

export function listUnsubscribeHeaders(delivery: { optOut?: { customerId: string; scope: OptOutScope } }): Record<string, string> | undefined {
  if (!delivery.optOut) return undefined;
  const url = oneClickOptOutUrl(delivery.optOut.customerId, delivery.optOut.scope);
  if (!url) return undefined;
  return { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

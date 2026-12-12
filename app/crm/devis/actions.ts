"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Resend } from "resend";
import { CrmAccessError, requireCrmAccess } from "../../lib/auth/dal";
import {
  acceptQuoteAndCreateJob,
  createCrmQuote,
  findCrmQuoteReplay,
  issueQuoteShareToken,
  transitionLeadStatus,
} from "../../lib/crm";
import { buildWhatsAppLink } from "../../lib/contact";
import { resolveCurrentBusinessContext } from "../../lib/business";
import { supabaseRest } from "../../lib/supabase";
import { publicQuoteUrl } from "../../lib/site";
import { getQuoteEditorData, listQuotableLeads, saveQuoteDocument, type SaveQuoteDocumentStatus } from "../../lib/quotes";
import { normalizeQuoteDocument, quoteReadiness } from "../../lib/quote-document";
import { buildQuoteEmail } from "../../lib/quote-email";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Access = "ok" | "login" | "forbidden" | "unavailable";

async function access(): Promise<Access> {
  try {
    await requireCrmAccess();
    return "ok";
  } catch (error) {
    if (error instanceof CrmAccessError) {
      if (error.code === "UNAUTHENTICATED") return "login";
      if (error.code === "FORBIDDEN") return "forbidden";
    }
    return "unavailable";
  }
}

function refresh(quoteId?: string) {
  revalidatePath("/crm/devis");
  revalidatePath("/crm/pipeline");
  if (quoteId) revalidatePath(`/crm/devis/${quoteId}`);
}

// Nouveau devis à partir d'un dossier existant (règle canonique : un devis
// par dossier, créé par create_crm_quote, montant initial = services demandés).
export async function createQuoteForLeadAction(formData: FormData) {
  const leadId = String(formData.get("leadId") ?? "").trim();
  const idempotencyKey = String(formData.get("idempotencyKey") ?? "").trim();
  if (!UUID.test(leadId) || !UUID.test(idempotencyKey)) redirect("/crm/devis?error=invalid");

  const state = await access();
  if (state === "login") redirect("/crm/login");
  if (state !== "ok") redirect(`/crm/devis?error=${state === "forbidden" ? "access" : "unavailable"}`);

  let quoteId: string;
  try {
    const replay = await findCrmQuoteReplay(idempotencyKey);
    if (replay) {
      quoteId = replay.quoteId;
    } else {
      const lead = (await listQuotableLeads()).find((item) => item.leadId === leadId);
      if (!lead) redirect("/crm/devis?error=lead");
      const created = await createCrmQuote({ idempotencyKey, leadId, totalPrice: 0 });
      quoteId = created.quoteId;
    }
  } catch (error) {
    if (error && typeof error === "object" && "digest" in error) throw error;
    redirect("/crm/devis?error=unavailable");
  }
  refresh(quoteId);
  redirect(`/crm/devis/${quoteId}`);
}

export type SaveQuoteState = {
  status: SaveQuoteDocumentStatus | "access" | "unavailable" | "idle";
  revision?: number;
  quoteNumber?: string | null;
};

export async function saveQuoteDocumentAction(input: {
  quoteId: string;
  expectedRevision: number;
  document: unknown;
}): Promise<SaveQuoteState> {
  const state = await access();
  if (state !== "ok") return { status: state === "unavailable" ? "unavailable" : "access" };
  if (!UUID.test(input.quoteId)) return { status: "invalid_document" };
  try {
    const result = await saveQuoteDocument({
      quoteId: input.quoteId,
      expectedRevision: input.expectedRevision,
      document: normalizeQuoteDocument(input.document),
    });
    if (result.status === "saved") refresh(input.quoteId);
    return { status: result.status, revision: result.revision ?? undefined, quoteNumber: result.quoteNumber };
  } catch {
    return { status: "unavailable" };
  }
}

export type ShareQuoteState = {
  status: "shared" | "emailed" | "not_ready" | "invalid_lifecycle" | "no_email" | "email_failed" | "access" | "unavailable";
  url?: string;
  whatsapp?: string | null;
  missing?: string[];
};

// Génère (ou régénère) le lien client sécurisé. Le premier partage passe le
// devis en SENT et le dossier en QUOTE_SENT (issue_quote_share_token).
// L'email part via Resend avec une clé d'idempotence liée au lien.
export async function shareQuoteAction(input: { quoteId: string; sendEmail: boolean }): Promise<ShareQuoteState> {
  const state = await access();
  if (state !== "ok") return { status: state === "unavailable" ? "unavailable" : "access" };
  if (!UUID.test(input.quoteId)) return { status: "unavailable" };

  const data = await getQuoteEditorData(input.quoteId).catch(() => null);
  if (!data) return { status: "unavailable" };
  if (!["DRAFT", "SENT"].includes(data.quote.status) || data.hasJob) return { status: "invalid_lifecycle" };
  if (!data.quote.hasDocument) return { status: "not_ready", missing: ["enregistrer le devis"] };
  const readiness = quoteReadiness(data.document);
  if (!readiness.ready) return { status: "not_ready", missing: readiness.missing };
  if (input.sendEmail && !data.document.customer.email.trim()) return { status: "no_email" };

  try {
    if (data.quote.status === "DRAFT") {
      // Envoyer un devis vaut prise de contact : transitions canoniques uniquement.
      const lead = await transitionLeadIfNeeded(data.quote.leadId);
      if (!lead) return { status: "invalid_lifecycle" };
    }
    const { token } = await issueQuoteShareToken(input.quoteId);
    const url = publicQuoteUrl(token);
    const whatsapp = buildWhatsAppLink(
      data.customer.phone,
      `Bonjour ${data.document.customer.name}, voici votre devis AUTO 9${data.quote.number ? ` n° ${data.quote.number}` : ""} : ${url}`,
    );
    refresh(input.quoteId);

    if (!input.sendEmail) return { status: "shared", url, whatsapp };

    const sent = await sendQuoteEmail({
      to: data.document.customer.email.trim(),
      url,
      token,
      number: data.quote.number,
      customerName: data.document.customer.name,
      totalCents: data.document.total_cents,
    });
    return { status: sent ? "emailed" : "email_failed", url, whatsapp };
  } catch {
    return { status: "unavailable" };
  }
}

async function transitionLeadIfNeeded(leadId: string): Promise<boolean> {
  const { businessId } = await resolveCurrentBusinessContext();
  const rows = await supabaseRest<{ lifecycle_status: string }>(
    "leads", "GET", null,
    `business_id=eq.${businessId}&id=eq.${leadId}&limit=1&select=lifecycle_status`,
  );
  const status = Array.isArray(rows) ? rows[0]?.lifecycle_status : undefined;
  if (status === "CONTACTED") return true;
  if (status === "NEW") {
    await transitionLeadStatus({ leadId, targetStatus: "QUALIFIED", source: "crm_quote_editor" });
    await transitionLeadStatus({ leadId, targetStatus: "CONTACTED", source: "crm_quote_editor" });
    return true;
  }
  if (status === "QUALIFIED") {
    await transitionLeadStatus({ leadId, targetStatus: "CONTACTED", source: "crm_quote_editor" });
    return true;
  }
  return false;
}

async function sendQuoteEmail(input: {
  to: string; url: string; token: string; number: string | null; customerName: string; totalCents: number;
}): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  const replyTo = process.env.RESEND_REPLY_TO?.trim();
  if (!apiKey || !from) return false;
  const email = buildQuoteEmail(input);
  const { data, error } = await new Resend(apiKey).emails.send({
    from,
    to: [input.to],
    ...(replyTo ? { replyTo } : {}),
    subject: email.subject,
    text: email.text,
    html: email.html,
  }, {
    // One email per issued link: a double click never sends twice.
    idempotencyKey: `quote-share/${input.token.slice(0, 16)}`,
  });
  return !error && Boolean(data?.id);
}

export type AcceptQuoteState = { status: "accepted" | "access" | "unavailable"; jobId?: string };

// Le client a accepté (oral, WhatsApp...) : conversion canonique en intervention.
export async function acceptQuoteAction(input: { quoteId: string }): Promise<AcceptQuoteState> {
  const state = await access();
  if (state !== "ok") return { status: state === "unavailable" ? "unavailable" : "access" };
  if (!UUID.test(input.quoteId)) return { status: "unavailable" };
  try {
    const result = await acceptQuoteAndCreateJob({ quoteId: input.quoteId, source: "crm_quote_editor" });
    refresh(input.quoteId);
    revalidatePath("/crm/jobs");
    revalidatePath("/crm");
    return { status: "accepted", jobId: result.job.id ?? undefined };
  } catch {
    return { status: "unavailable" };
  }
}

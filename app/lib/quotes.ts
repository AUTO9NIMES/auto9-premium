import "server-only";

import { createHash } from "node:crypto";
import { resolveCurrentBusinessContext } from "./business";
import { hasSupabaseWriteConfig, supabaseRest } from "./supabase";
import {
  normalizeQuoteDocument,
  parisToday,
  toStoredDocument,
  type QuoteDocument,
} from "./quote-document";

// Lecture / écriture des devis détaillés. Toutes les écritures passent par
// les RPC canoniques (create_crm_quote, save_crm_quote_document,
// issue_quote_share_token, accept_quote_and_create_job).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type QuoteRow = {
  id: string;
  lead_id: string;
  quote_number: string | null;
  quote_version: number;
  status: string;
  total_price: number | null;
  payload_json: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
};
type LeadRow = { id: string; customer_id: string; lifecycle_status: string; created_at: string };
type CustomerRow = { id: string; full_name: string; email: string | null; phone: string | null; city: string | null };
type ServiceRow = { lead_id: string; service_name: string; base_price: number | null };
type VehicleRow = { id: string; customer_id: string; brand: string | null; model: string | null; plate: string | null };

export type QuoteListItem = {
  id: string;
  leadId: string;
  number: string | null;
  status: string;
  totalPrice: number | null;
  customerName: string;
  createdAt: string;
  sentAt: string | null;
  hasDocument: boolean;
};

export type QuotableLead = { leadId: string; customerName: string; services: string[]; createdAt: string };

export type QuoteEditorData = {
  quote: QuoteListItem & { revision: number };
  customer: CustomerRow;
  document: QuoteDocument;
  editable: boolean;
  hasJob: boolean;
};

function requireConfig() {
  if (!hasSupabaseWriteConfig()) throw new Error("Supabase persistence is not configured.");
}

async function businessId(): Promise<string> {
  const { businessId } = await resolveCurrentBusinessContext();
  if (!businessId) throw new Error("Unable to resolve current business tenant.");
  return businessId;
}

async function rows<T>(table: string, query: URLSearchParams): Promise<T[]> {
  const result = await supabaseRest<T>(table, "GET", null, query.toString());
  if (!Array.isArray(result)) throw new Error(`Unexpected response for ${table}.`);
  return result as T[];
}

function inList(ids: string[]) {
  return `in.(${[...new Set(ids)].filter((id) => UUID.test(id)).join(",")})`;
}

async function customersForLeads(bid: string, leads: LeadRow[]) {
  if (!leads.length) return new Map<string, CustomerRow>();
  const customers = await rows<CustomerRow>("customers", new URLSearchParams({
    business_id: `eq.${bid}`,
    id: inList(leads.map((lead) => lead.customer_id)),
    select: "id,full_name,email,phone,city",
  }));
  const byId = new Map(customers.map((customer) => [customer.id, customer]));
  return new Map(leads.flatMap((lead) => {
    const customer = byId.get(lead.customer_id);
    return customer ? [[lead.id, customer] as const] : [];
  }));
}

function toListItem(quote: QuoteRow, customer?: CustomerRow): QuoteListItem {
  return {
    id: quote.id,
    leadId: quote.lead_id,
    number: quote.quote_number,
    status: quote.status,
    totalPrice: quote.total_price,
    customerName: customer?.full_name || "Client",
    createdAt: quote.created_at,
    sentAt: quote.sent_at,
    hasDocument: Boolean(quote.payload_json && typeof quote.payload_json === "object" && "document" in quote.payload_json),
  };
}

const QUOTE_SELECT = "id,lead_id,quote_number,quote_version,status,total_price,payload_json,created_at,updated_at,sent_at";

export async function listQuotes(input: { status?: string | null; limit?: number } = {}): Promise<QuoteListItem[]> {
  requireConfig();
  const bid = await businessId();
  const query = new URLSearchParams({
    business_id: `eq.${bid}`,
    order: "created_at.desc,id.desc",
    limit: String(Math.min(Math.max(input.limit ?? 100, 1), 200)),
    select: QUOTE_SELECT,
  });
  if (input.status && ["DRAFT", "SENT", "ACCEPTED", "REJECTED", "EXPIRED"].includes(input.status)) {
    query.set("status", `eq.${input.status}`);
  }
  const quotes = await rows<QuoteRow>("quotes", query);
  if (!quotes.length) return [];
  const leads = await rows<LeadRow>("leads", new URLSearchParams({
    business_id: `eq.${bid}`, id: inList(quotes.map((quote) => quote.lead_id)), select: "id,customer_id,lifecycle_status,created_at",
  }));
  const customers = await customersForLeads(bid, leads);
  return quotes.map((quote) => toListItem(quote, customers.get(quote.lead_id)));
}

// Dossiers pouvant recevoir un premier devis (règle de create_crm_quote).
export async function listQuotableLeads(): Promise<QuotableLead[]> {
  requireConfig();
  const bid = await businessId();
  const leads = await rows<LeadRow>("leads", new URLSearchParams({
    business_id: `eq.${bid}`,
    lifecycle_status: "in.(NEW,QUALIFIED,CONTACTED)",
    order: "created_at.desc",
    limit: "100",
    select: "id,customer_id,lifecycle_status,created_at",
  }));
  if (!leads.length) return [];
  const [quotes, services, customers] = await Promise.all([
    rows<{ lead_id: string }>("quotes", new URLSearchParams({ business_id: `eq.${bid}`, lead_id: inList(leads.map((l) => l.id)), select: "lead_id" })),
    rows<ServiceRow>("lead_services", new URLSearchParams({ business_id: `eq.${bid}`, lead_id: inList(leads.map((l) => l.id)), select: "lead_id,service_name,base_price" })),
    customersForLeads(bid, leads),
  ]);
  const quoted = new Set(quotes.map((quote) => quote.lead_id));
  return leads.flatMap((lead) => {
    const names = services.filter((service) => service.lead_id === lead.id).map((service) => service.service_name);
    if (quoted.has(lead.id) || !names.length) return [];
    return [{ leadId: lead.id, customerName: customers.get(lead.id)?.full_name || "Client", services: names, createdAt: lead.created_at }];
  });
}

export async function getQuoteEditorData(quoteId: string): Promise<QuoteEditorData | null> {
  requireConfig();
  if (!UUID.test(quoteId)) return null;
  const bid = await businessId();
  const [quote] = await rows<QuoteRow>("quotes", new URLSearchParams({ business_id: `eq.${bid}`, id: `eq.${quoteId}`, limit: "1", select: QUOTE_SELECT }));
  if (!quote) return null;
  const [lead] = await rows<LeadRow>("leads", new URLSearchParams({ business_id: `eq.${bid}`, id: `eq.${quote.lead_id}`, limit: "1", select: "id,customer_id,lifecycle_status,created_at" }));
  if (!lead) return null;
  const [customers, services, vehicles, jobs] = await Promise.all([
    rows<CustomerRow>("customers", new URLSearchParams({ business_id: `eq.${bid}`, id: `eq.${lead.customer_id}`, limit: "1", select: "id,full_name,email,phone,city" })),
    rows<ServiceRow>("lead_services", new URLSearchParams({ business_id: `eq.${bid}`, lead_id: `eq.${lead.id}`, order: "created_at.asc", select: "lead_id,service_name,base_price" })),
    rows<VehicleRow>("vehicles", new URLSearchParams({ business_id: `eq.${bid}`, customer_id: `eq.${lead.customer_id}`, order: "created_at.asc", limit: "5", select: "id,customer_id,brand,model,plate" })),
    rows<{ id: string }>("jobs", new URLSearchParams({ business_id: `eq.${bid}`, quote_id: `eq.${quote.id}`, limit: "1", select: "id" })),
  ]);
  const customer = customers[0];
  if (!customer) return null;

  const stored = quote.payload_json && typeof quote.payload_json === "object" ? quote.payload_json.document : undefined;
  const vehicleName = vehicles[0] ? [vehicles[0].brand, vehicles[0].model, vehicles[0].plate ? `(${vehicles[0].plate})` : ""].filter(Boolean).join(" ") : "";
  const fallback: Partial<QuoteDocument> = {
    customer: { name: customer.full_name, address: "", city: customer.city || "", email: customer.email || "", phone: customer.phone || "" },
    issueDate: parisToday(),
    vehicles: [{
      name: vehicleName,
      lines: services.map((service) => ({
        name: service.service_name,
        description: "",
        cents: Math.max(0, Math.round((service.base_price ?? 0) * 100)),
      })),
    }],
  };
  // Historical quotes without a detailed document keep their stored total.
  if (!stored && services.length && quote.total_price !== null) {
    const sum = fallback.vehicles![0].lines.reduce((total, line) => total + line.cents, 0);
    const target = Math.round(quote.total_price * 100);
    if (sum !== target) fallback.vehicles![0].lines = [{ name: services.map((s) => s.service_name).join(" + "), description: "", cents: target }];
  }
  const document = normalizeQuoteDocument(stored ?? {}, fallback);
  const hasJob = jobs.length > 0;
  return {
    quote: { ...toListItem(quote, customer), revision: document.revision },
    customer,
    document,
    hasJob,
    editable: quote.status === "DRAFT" && ["NEW", "QUALIFIED", "CONTACTED"].includes(lead.lifecycle_status) && !hasJob,
  };
}

export type SaveQuoteDocumentStatus = "saved" | "conflict" | "not_found" | "invalid_lifecycle" | "invalid_amount" | "invalid_document";

export async function saveQuoteDocument(input: { quoteId: string; expectedRevision: number; document: QuoteDocument }): Promise<{
  status: SaveQuoteDocumentStatus; quoteNumber: string | null; revision: number | null;
}> {
  requireConfig();
  if (!UUID.test(input.quoteId) || !Number.isInteger(input.expectedRevision) || input.expectedRevision < 0) {
    return { status: "invalid_document", quoteNumber: null, revision: null };
  }
  const bid = await businessId();
  const result = await supabaseRest<Record<string, unknown>>("rpc/save_crm_quote_document", "POST", {
    p_business_id: bid,
    p_quote_id: input.quoteId,
    p_expected_revision: input.expectedRevision,
    p_document: toStoredDocument(input.document),
  });
  const record = result && !Array.isArray(result) ? result : null;
  const statuses: SaveQuoteDocumentStatus[] = ["saved", "conflict", "not_found", "invalid_lifecycle", "invalid_amount", "invalid_document"];
  if (!record || typeof record.status !== "string" || !statuses.includes(record.status as SaveQuoteDocumentStatus)) {
    throw new Error("Supabase returned an invalid quote document result.");
  }
  return {
    status: record.status as SaveQuoteDocumentStatus,
    quoteNumber: typeof record.quote_number === "string" ? record.quote_number : null,
    revision: typeof record.revision === "number" ? record.revision : null,
  };
}

// Document détaillé affiché au client sur /devis/[token]. Même règle que
// get_public_quote_by_token : jamais pour un brouillon ni un lien révoqué.
export async function getPublicQuoteDocument(token: string): Promise<{ number: string | null; document: QuoteDocument } | null> {
  requireConfig();
  if (!/^[0-9a-f]{32}$/.test(token)) return null;
  const bid = await businessId();
  const hash = createHash("sha256").update(token).digest("hex");
  const [quote] = await rows<QuoteRow>("quotes", new URLSearchParams({
    business_id: `eq.${bid}`, share_token_hash: `eq.${hash}`, status: "neq.DRAFT", limit: "1", select: QUOTE_SELECT,
  }));
  const stored = quote?.payload_json && typeof quote.payload_json === "object" ? quote.payload_json.document : undefined;
  if (!quote || !stored) return null;
  return { number: quote.quote_number, document: normalizeQuoteDocument(stored) };
}

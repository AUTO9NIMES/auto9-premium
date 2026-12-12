// Document détaillé d'un devis AUTO 9 (stocké dans quotes.payload_json.document).
// Module pur : utilisé côté client (éditeur), serveur (actions) et tests.
// Les montants sont en centimes entiers ; le total fait foi côté base
// (save_crm_quote_document recalcule tout).

export type QuoteLine = { name: string; description: string; cents: number };
export type QuoteVehicle = { name: string; lines: QuoteLine[] };

export type QuoteDocument = {
  revision: number;
  customer: { name: string; address: string; city: string; email: string; phone: string };
  issueDate: string; // YYYY-MM-DD (Europe/Paris)
  serviceDate: string; // YYYY-MM-DD or ""
  validity: string;
  paymentTerms: string;
  vatMention: string;
  note: string;
  vehicles: QuoteVehicle[];
  discountMode: "euros" | "percent";
  discountValue: number; // euros or percent, as typed
  discount_cents: number;
  subtotal_cents: number;
  total_cents: number;
};

export const QUOTE_DEFAULTS = {
  validity: "30 jours à compter de la date d’émission",
  paymentTerms: "Règlement à la fin de la prestation (espèces, virement ou carte).",
  // À confirmer par AUTO 9 : mention applicable aux entreprises en franchise
  // en base de TVA (micro-entreprise). Modifiable devis par devis.
  vatMention: "TVA non applicable, art. 293 B du CGI.",
  note: "Sous réserve de l’état du véhicule constaté le jour de l’intervention.",
} as const;

export const QUOTE_LIMITS = {
  vehicles: 20,
  linesPerVehicle: 50,
  lineCents: 100_000_000,
  text: 2_000,
} as const;

export const quoteStatusLabels: Record<string, string> = {
  DRAFT: "Brouillon",
  SENT: "Envoyé",
  ACCEPTED: "Accepté",
  REJECTED: "Refusé",
  EXPIRED: "Expiré",
};

export function eurosToCents(value: string | number): number {
  const parsed = typeof value === "number" ? value : Number(String(value).replace(",", "."));
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(QUOTE_LIMITS.lineCents, Math.max(0, Math.round(parsed * 100)));
}

export function formatCents(cents: number): string {
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(cents / 100);
}

export function vehicleSubtotal(vehicle: QuoteVehicle): number {
  return vehicle.lines.reduce((sum, line) => sum + line.cents, 0);
}

export function computeQuoteTotals(input: {
  vehicles: QuoteVehicle[];
  discountMode: "euros" | "percent";
  discountValue: number;
}): { subtotal_cents: number; discount_cents: number; total_cents: number } {
  const subtotal = input.vehicles.reduce((sum, vehicle) => sum + vehicleSubtotal(vehicle), 0);
  const value = Number.isFinite(input.discountValue) ? Math.max(0, input.discountValue) : 0;
  const raw = input.discountMode === "percent"
    ? Math.round((subtotal * Math.min(100, value)) / 100)
    : eurosToCents(value);
  const discount = Math.min(subtotal, raw);
  return { subtotal_cents: subtotal, discount_cents: discount, total_cents: subtotal - discount };
}

export function parisToday(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function formatFrenchDate(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "";
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(y, m - 1, d)));
}

function text(value: unknown, max: number = QUOTE_LIMITS.text): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function day(value: unknown): string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

// Accepts untrusted JSON (form payload or stored payload) and returns a
// well-formed document. Never throws; invalid parts are dropped.
export function normalizeQuoteDocument(value: unknown, fallback?: Partial<QuoteDocument>): QuoteDocument {
  const source = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const customerSource = (source.customer && typeof source.customer === "object" ? source.customer : {}) as Record<string, unknown>;
  const vehiclesSource = Array.isArray(source.vehicles) ? source.vehicles : [];

  const vehicles: QuoteVehicle[] = vehiclesSource.slice(0, QUOTE_LIMITS.vehicles).map((vehicle) => {
    const v = (vehicle && typeof vehicle === "object" ? vehicle : {}) as Record<string, unknown>;
    const lines = (Array.isArray(v.lines) ? v.lines : []).slice(0, QUOTE_LIMITS.linesPerVehicle).map((line) => {
      const l = (line && typeof line === "object" ? line : {}) as Record<string, unknown>;
      const cents = typeof l.cents === "number" && Number.isFinite(l.cents) ? Math.round(l.cents) : 0;
      return {
        name: text(l.name, 300),
        description: text(l.description),
        cents: Math.min(QUOTE_LIMITS.lineCents, Math.max(0, cents)),
      };
    });
    return { name: text(v.name, 200), lines };
  });

  const discountMode = source.discountMode === "percent" ? "percent" : "euros";
  const discountValue = typeof source.discountValue === "number" && Number.isFinite(source.discountValue)
    ? Math.max(0, discountMode === "percent" ? Math.min(100, source.discountValue) : source.discountValue)
    : 0;
  const safeVehicles = vehicles.length ? vehicles : (fallback?.vehicles ?? [{ name: "", lines: [] }]);
  const totals = computeQuoteTotals({ vehicles: safeVehicles, discountMode, discountValue });

  return {
    revision: typeof source.revision === "number" && Number.isInteger(source.revision) && source.revision >= 0
      ? source.revision
      : fallback?.revision ?? 0,
    customer: {
      name: text(customerSource.name, 200) || fallback?.customer?.name || "",
      address: text(customerSource.address, 300) || fallback?.customer?.address || "",
      city: text(customerSource.city, 120) || fallback?.customer?.city || "",
      email: text(customerSource.email, 254) || fallback?.customer?.email || "",
      phone: text(customerSource.phone, 40) || fallback?.customer?.phone || "",
    },
    issueDate: day(source.issueDate) || fallback?.issueDate || "",
    serviceDate: day(source.serviceDate),
    validity: text(source.validity, 200) || fallback?.validity || QUOTE_DEFAULTS.validity,
    paymentTerms: text(source.paymentTerms) || fallback?.paymentTerms || QUOTE_DEFAULTS.paymentTerms,
    vatMention: text(source.vatMention, 500) || fallback?.vatMention || QUOTE_DEFAULTS.vatMention,
    note: typeof source.note === "string" ? text(source.note) : fallback?.note ?? QUOTE_DEFAULTS.note,
    vehicles: safeVehicles,
    discountMode,
    discountValue,
    ...totals,
  };
}

export type QuoteReadiness = { ready: boolean; missing: string[] };

// Ce qu'il faut avant de pouvoir envoyer le devis au client.
export function quoteReadiness(doc: QuoteDocument): QuoteReadiness {
  const missing: string[] = [];
  if (!doc.customer.name.trim()) missing.push("nom du client");
  if (!doc.issueDate) missing.push("date d’émission");
  if (!doc.validity.trim()) missing.push("validité");
  if (!doc.paymentTerms.trim()) missing.push("conditions de règlement");
  if (!doc.vatMention.trim()) missing.push("mention TVA");
  if (!doc.vehicles.length || doc.vehicles.some((vehicle) => !vehicle.name.trim())) missing.push("nom de chaque véhicule");
  if (doc.vehicles.some((vehicle) => !vehicle.lines.length || vehicle.lines.some((line) => !line.name.trim()))) {
    missing.push("au moins une prestation nommée par véhicule");
  }
  if (doc.total_cents <= 0) missing.push("montant total positif");
  return { ready: missing.length === 0, missing };
}

// Shape sent to save_crm_quote_document (revision/totals recomputed in SQL).
export function toStoredDocument(doc: QuoteDocument): Record<string, unknown> {
  return {
    customer: doc.customer,
    issueDate: doc.issueDate,
    serviceDate: doc.serviceDate,
    validity: doc.validity,
    paymentTerms: doc.paymentTerms,
    vatMention: doc.vatMention,
    note: doc.note,
    vehicles: doc.vehicles,
    discountMode: doc.discountMode,
    discountValue: doc.discountValue,
    discount_cents: doc.discount_cents,
  };
}

// Coordonnées du prestataire imprimées sur chaque devis (reprises de la
// maquette validée sur la branche feature/auto9-devis-pdf).
export const QUOTE_ISSUER = {
  name: "AUTO 9 – Nicolas Boucher",
  address: "6 rue Pitot Prolongée, 30000 Nîmes",
  siret: "924 803 083 00014",
  phone: "06 59 76 29 92",
  website: "auto9nimes.com",
} as const;

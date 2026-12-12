import { randomUUID } from "node:crypto";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CrmAccessError, requireCrmAccess } from "../../lib/auth/dal";
import { listQuotableLeads, listQuotes, type QuotableLead, type QuoteListItem } from "../../lib/quotes";
import { formatCents, quoteStatusLabels } from "../../lib/quote-document";
import { createQuoteForLeadAction } from "./actions";
import styles from "./quote.module.css";

export const dynamic = "force-dynamic";

const filters = [
  { value: "", label: "Tous" },
  { value: "DRAFT", label: "Brouillons" },
  { value: "SENT", label: "Envoyés" },
  { value: "ACCEPTED", label: "Acceptés" },
  { value: "REJECTED", label: "Refusés" },
];

const errors: Record<string, string> = {
  invalid: "Action invalide.",
  access: "Action non autorisée.",
  lead: "Ce dossier ne peut plus recevoir de devis.",
  unavailable: "Service momentanément indisponible. Réessaie dans un instant.",
};

function date(value: string | null) {
  return value
    ? new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Paris" }).format(new Date(value))
    : "";
}

export default async function QuotesPage({ searchParams }: { searchParams: Promise<{ status?: string; error?: string }> }) {
  try {
    await requireCrmAccess();
  } catch (error) {
    if (error instanceof CrmAccessError && error.code !== "UNAVAILABLE") redirect("/crm/login");
    throw new Error("Accès CRM indisponible.");
  }
  const params = await searchParams;
  const status = filters.some((filter) => filter.value === params.status) ? params.status ?? "" : "";
  let quotes: QuoteListItem[] = [];
  let leads: QuotableLead[] = [];
  let loadError = false;
  try {
    [quotes, leads] = await Promise.all([listQuotes({ status: status || null }), listQuotableLeads()]);
  } catch {
    loadError = true;
  }

  return (
    <div className={styles.page}>
      <div className={styles.head}>
        <div>
          <h1>Devis</h1>
          <p>Numérotation automatique, historique et suivi des statuts.</p>
        </div>
        <nav className={styles.filters} aria-label="Filtrer par statut">
          {filters.map((filter) => (
            <Link
              key={filter.value}
              href={filter.value ? `/crm/devis?status=${filter.value}` : "/crm/devis"}
              className={`${styles.filter} ${status === filter.value ? styles.filterActive : ""}`}
            >
              {filter.label}
            </Link>
          ))}
        </nav>
      </div>

      {params.error && errors[params.error] && <p role="alert" className={styles.alert}>{errors[params.error]}</p>}
      {loadError && <p role="alert" className={styles.alert}>Les devis sont momentanément indisponibles.</p>}

      <section className={styles.panel} aria-labelledby="new-quote">
        <h2 id="new-quote" className={styles.panelTitle}>Nouveau devis — dossiers sans devis</h2>
        {leads.length ? leads.map((lead) => (
          <form key={lead.leadId} action={createQuoteForLeadAction} className={styles.leadForm}>
            <input type="hidden" name="leadId" value={lead.leadId} />
            <input type="hidden" name="idempotencyKey" value={randomUUID()} />
            <div>
              <div>{lead.customerName}</div>
              <div className={styles.muted}>{lead.services.join(" · ")} · {date(lead.createdAt)}</div>
            </div>
            <button type="submit" className={`${styles.button} ${styles.primary}`}>Créer le devis</button>
          </form>
        )) : (
          <p className={styles.empty}>
            Aucun dossier en attente de devis. Crée d’abord le dossier client depuis le{" "}
            <Link href="/crm/pipeline/new" className="underline">pipeline</Link>.
          </p>
        )}
      </section>

      <section className={styles.panel} aria-labelledby="quote-history">
        <h2 id="quote-history" className={styles.panelTitle}>Historique</h2>
        {quotes.length ? quotes.map((quote) => (
          <Link key={quote.id} href={`/crm/devis/${quote.id}`} className={styles.row}>
            <span className={styles.number}>{quote.number ?? "Sans numéro"}</span>
            <span>
              {quote.customerName}
              <span className={styles.muted}> · {quote.sentAt ? `envoyé le ${date(quote.sentAt)}` : `créé le ${date(quote.createdAt)}`}</span>
            </span>
            <span className={styles.amount}>{quote.totalPrice ? formatCents(Math.round(quote.totalPrice * 100)) : "—"}</span>
            <span className={`${styles.badge} ${styles[`badge_${quote.status}`] ?? ""}`}>{quoteStatusLabels[quote.status] ?? quote.status}</span>
          </Link>
        )) : <p className={styles.empty}>Aucun devis pour ce filtre.</p>}
      </section>
    </div>
  );
}

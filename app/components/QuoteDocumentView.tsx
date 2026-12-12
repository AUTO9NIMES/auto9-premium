import styles from "./QuoteDocument.module.css";
import "./quote-print.css";
import {
  formatCents,
  formatFrenchDate,
  QUOTE_ISSUER,
  vehicleSubtotal,
  type QuoteDocument,
} from "../lib/quote-document";

// Rendu papier premium d'un devis AUTO 9 (aperçu CRM, PDF, page client).
export default function QuoteDocumentView({
  document: doc,
  number,
  draft = false,
}: {
  document: QuoteDocument;
  number: string | null;
  draft?: boolean;
}) {
  const vehicleCount = doc.vehicles.length;
  return (
    <article id="auto9-quote-print" className={styles.paper} aria-label="Devis AUTO 9">
      <header className={styles.header}>
        <div>
          <strong>AUTO 9</strong>
          <small>RETROUVEZ LA JOIE DU NEUF</small>
        </div>
        <div className={styles.headerRight}>
          DEVIS
          <small>
            {number || "Numéro attribué à l’enregistrement"} · {formatFrenchDate(doc.issueDate) || "Date à préciser"}
          </small>
        </div>
      </header>
      {draft && <p className={styles.draft}>BROUILLON — à compléter avant envoi</p>}
      <p className={styles.subtitle}>PRÉPARATION ESTHÉTIQUE AUTOMOBILE MOBILE</p>
      <div className={styles.parties}>
        <div>
          <b>PRESTATAIRE</b>
          <p>
            {QUOTE_ISSUER.name}<br />
            {QUOTE_ISSUER.address}<br />
            SIRET : {QUOTE_ISSUER.siret}<br />
            {QUOTE_ISSUER.phone} · {QUOTE_ISSUER.website}
          </p>
        </div>
        <div>
          <b>CLIENT</b>
          <p>
            {doc.customer.name || "Nom à préciser"}
            {doc.customer.address && <><br />{doc.customer.address}</>}
            {doc.customer.city && <><br />{doc.customer.city}</>}
            {doc.customer.email && <><br />{doc.customer.email}</>}
            {doc.customer.phone && <><br />{doc.customer.phone}</>}
          </p>
        </div>
      </div>
      <h2 className={styles.title}>
        PRÉPARATION ESTHÉTIQUE — {vehicleCount} VÉHICULE{vehicleCount > 1 ? "S" : ""}
      </h2>
      <p>Intervention : {formatFrenchDate(doc.serviceDate) || "À convenir"}</p>
      {doc.vehicles.map((vehicle, index) => (
        <section className={styles.vehicle} key={index}>
          <h3>
            <span>{String(index + 1).padStart(2, "0")} / {vehicle.name || "VÉHICULE"}</span>
            <span>{formatCents(vehicleSubtotal(vehicle))}</span>
          </h3>
          {vehicle.lines.map((line, lineIndex) => (
            <div className={styles.line} key={lineIndex}>
              <b>{line.name || "Prestation"}</b>
              <b>{formatCents(line.cents)}</b>
              {line.description && <p>{line.description}</p>}
            </div>
          ))}
        </section>
      ))}
      <div className={styles.sum}><span>Sous-total</span><b>{formatCents(doc.subtotal_cents)}</b></div>
      {doc.discount_cents > 0 && (
        <div className={styles.sum}><span>Remise commerciale</span><b>−{formatCents(doc.discount_cents)}</b></div>
      )}
      <div className={styles.total}><span>TOTAL</span><strong>{formatCents(doc.total_cents)}</strong></div>
      {doc.note && <p className={styles.terms}>{doc.note}</p>}
      <p className={styles.terms}>
        Validité : {doc.validity}
        {"\n"}Règlement : {doc.paymentTerms}
        {"\n"}{doc.vatMention}
      </p>
      <div className={styles.signature}>Bon pour accord — date et signature du client</div>
      <p className={styles.footer}>{QUOTE_ISSUER.name} · {QUOTE_ISSUER.address} · SIRET {QUOTE_ISSUER.siret}</p>
    </article>
  );
}

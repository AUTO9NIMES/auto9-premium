"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import QuoteDocumentView from "../../components/QuoteDocumentView";
import {
  computeQuoteTotals,
  eurosToCents,
  formatCents,
  quoteReadiness,
  quoteStatusLabels,
  type QuoteDocument,
  type QuoteLine,
  type QuoteVehicle,
} from "../../lib/quote-document";
import type { QuoteCatalogItem } from "../../lib/pricing";
import {
  acceptQuoteAction,
  saveQuoteDocumentAction,
  shareQuoteAction,
  type ShareQuoteState,
} from "./actions";
import styles from "./quote.module.css";

const saveMessages: Record<string, string> = {
  saved: "Devis enregistré.",
  conflict: "Ce devis a été modifié ailleurs. Recharge la page pour récupérer la dernière version.",
  invalid_lifecycle: "Ce devis n’est plus modifiable (déjà envoyé ou accepté).",
  invalid_amount: "Le total doit être supérieur à 0 €.",
  invalid_document: "Vérifie les véhicules et les prestations (chaque ligne doit avoir un nom).",
  not_found: "Devis introuvable.",
  access: "Action non autorisée.",
  unavailable: "Enregistrement momentanément indisponible.",
};

const shareMessages: Record<ShareQuoteState["status"], string> = {
  shared: "Lien client prêt.",
  emailed: "Devis envoyé par email au client.",
  not_ready: "Complète le devis avant de l’envoyer",
  invalid_lifecycle: "Ce devis ne peut plus être partagé.",
  no_email: "Aucune adresse email client sur le devis.",
  email_failed: "Le lien est prêt mais l’email n’a pas pu partir. Utilise WhatsApp ou réessaie.",
  access: "Action non autorisée.",
  unavailable: "Partage momentanément indisponible.",
};

export default function QuoteEditor(props: {
  quoteId: string;
  leadId: string;
  number: string | null;
  status: string;
  editable: boolean;
  hasJob: boolean;
  initialDocument: QuoteDocument;
  catalog: QuoteCatalogItem[];
  customerPhone: string | null;
}) {
  const [doc, setDoc] = useState<QuoteDocument>(props.initialDocument);
  const [revision, setRevision] = useState(props.initialDocument.revision);
  const [number, setNumber] = useState(props.number);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "alert"; text: string } | null>(null);
  const [share, setShare] = useState<ShareQuoteState | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const totals = useMemo(
    () => computeQuoteTotals({ vehicles: doc.vehicles, discountMode: doc.discountMode, discountValue: doc.discountValue }),
    [doc.vehicles, doc.discountMode, doc.discountValue],
  );
  const view: QuoteDocument = { ...doc, ...totals };
  const readiness = quoteReadiness(view);
  const editable = props.editable;
  const shareable = !props.hasJob && (props.status === "DRAFT" || props.status === "SENT");

  function update(patch: Partial<QuoteDocument>) {
    setDoc((old) => ({ ...old, ...patch }));
    setDirty(true);
  }
  function updateCustomer(patch: Partial<QuoteDocument["customer"]>) {
    setDoc((old) => ({ ...old, customer: { ...old.customer, ...patch } }));
    setDirty(true);
  }
  function editVehicle(index: number, fn: (vehicle: QuoteVehicle) => QuoteVehicle) {
    update({ vehicles: doc.vehicles.map((vehicle, i) => (i === index ? fn(vehicle) : vehicle)) });
  }
  function editLine(vi: number, li: number, patch: Partial<QuoteLine>) {
    editVehicle(vi, (vehicle) => ({ ...vehicle, lines: vehicle.lines.map((line, j) => (j === li ? { ...line, ...patch } : line)) }));
  }

  function save() {
    setMessage(null);
    startTransition(async () => {
      const result = await saveQuoteDocumentAction({ quoteId: props.quoteId, expectedRevision: revision, document: view });
      if (result.status === "saved") {
        setRevision(result.revision ?? revision + 1);
        if (result.quoteNumber) setNumber(result.quoteNumber);
        setDirty(false);
        setMessage({ tone: "ok", text: saveMessages.saved });
      } else {
        setMessage({ tone: "alert", text: saveMessages[result.status] ?? saveMessages.unavailable });
      }
    });
  }

  function doShare(sendEmail: boolean) {
    setMessage(null);
    setShare(null);
    startTransition(async () => {
      const result = await shareQuoteAction({ quoteId: props.quoteId, sendEmail });
      setShare(result);
    });
  }

  function accept() {
    if (!window.confirm("Confirmer l’acceptation du devis par le client ? Une intervention sera créée.")) return;
    startTransition(async () => {
      const result = await acceptQuoteAction({ quoteId: props.quoteId });
      if (result.status === "accepted") {
        setJobId(result.jobId ?? null);
        setMessage({ tone: "ok", text: "Devis accepté : l’intervention est créée." });
      } else {
        setMessage({ tone: "alert", text: result.status === "access" ? "Action non autorisée." : "Conversion impossible pour ce devis (statut du dossier incompatible)." });
      }
    });
  }

  function printPdf() {
    // Safari iOS / macOS : « Imprimer » → « Enregistrer au format PDF » / partager.
    window.print();
  }

  return (
    <div className={styles.page}>
      <div className={`${styles.head} noPrint`}>
        <div>
          <p className={styles.muted}><Link href="/crm/devis">← Tous les devis</Link></p>
          <h1>{number ? `Devis ${number}` : "Nouveau devis"}</h1>
          <p>
            <span className={`${styles.badge} ${styles[`badge_${props.status}`] ?? ""}`}>{quoteStatusLabels[props.status] ?? props.status}</span>
            {" "}<Link href={`/crm/pipeline/${props.leadId}`} className={styles.muted}>Voir le dossier</Link>
          </p>
        </div>
        <div className={styles.actions}>
          <button type="button" className={styles.button} onClick={printPdf}>Télécharger le PDF</button>
          {editable && (
            <button type="button" className={`${styles.button} ${styles.primary}`} onClick={save} disabled={pending || !dirty}>
              {pending ? "…" : dirty ? "Enregistrer" : "Enregistré"}
            </button>
          )}
        </div>
      </div>

      {message && <p role={message.tone === "alert" ? "alert" : "status"} className={message.tone === "ok" ? styles.ok : styles.alert}>{message.text}</p>}

      <div className={styles.workspace}>
        <section className={styles.controls} aria-label="Édition du devis">
          {!editable && (
            <p className={styles.ok}>
              {props.status === "DRAFT" ? "Ce brouillon n’est plus modifiable." : "Devis envoyé : le contenu est figé pour rester identique à ce que le client a reçu."}
            </p>
          )}
          <fieldset disabled={!editable || pending} className={styles.controls}>
            <div className={styles.fields}>
              <label>Nom du client<input value={doc.customer.name} onChange={(e) => updateCustomer({ name: e.target.value })} /></label>
              <label>Téléphone<input type="tel" value={doc.customer.phone} onChange={(e) => updateCustomer({ phone: e.target.value })} /></label>
              <label>Adresse<input value={doc.customer.address} onChange={(e) => updateCustomer({ address: e.target.value })} /></label>
              <label>Ville<input value={doc.customer.city} onChange={(e) => updateCustomer({ city: e.target.value })} /></label>
              <label>Email<input type="email" value={doc.customer.email} onChange={(e) => updateCustomer({ email: e.target.value })} /></label>
              <label>Date d’émission<input type="date" value={doc.issueDate} onChange={(e) => update({ issueDate: e.target.value })} /></label>
              <label>Date d’intervention<input type="date" value={doc.serviceDate} onChange={(e) => update({ serviceDate: e.target.value })} /></label>
              <label>Validité<input value={doc.validity} onChange={(e) => update({ validity: e.target.value })} /></label>
            </div>

            {doc.vehicles.map((vehicle, vi) => (
              <div className={styles.vehicleEditor} key={vi}>
                <label>Véhicule {vi + 1}<input value={vehicle.name} placeholder="Marque, modèle, immatriculation" onChange={(e) => editVehicle(vi, (v) => ({ ...v, name: e.target.value }))} /></label>
                <label>
                  Ajouter une prestation du catalogue
                  <select value="" onChange={(e) => {
                    const item = props.catalog[Number(e.target.value)];
                    if (e.target.value !== "" && item) editVehicle(vi, (v) => ({ ...v, lines: [...v.lines, { ...item }] }));
                  }}>
                    <option value="">Choisir…</option>
                    {props.catalog.map((item, k) => <option key={k} value={k}>{item.name} — {formatCents(item.cents)}</option>)}
                  </select>
                </label>
                {vehicle.lines.map((line, li) => (
                  <div className={styles.lineEditor} key={li}>
                    <div className={styles.fields}>
                      <label>Prestation<input value={line.name} onChange={(e) => editLine(vi, li, { name: e.target.value })} /></label>
                      <label>Prix TTC (€)<input type="number" inputMode="decimal" min="0" step="0.01" value={line.cents / 100} onChange={(e) => editLine(vi, li, { cents: eurosToCents(e.target.value) })} /></label>
                    </div>
                    <label>Description<textarea value={line.description} onChange={(e) => editLine(vi, li, { description: e.target.value })} /></label>
                    <div className={styles.actions}>
                      <button type="button" className={styles.button} onClick={() => editVehicle(vi, (v) => ({ ...v, lines: v.lines.filter((_, k) => k !== li) }))}>Supprimer la ligne</button>
                    </div>
                  </div>
                ))}
                <div className={styles.actions}>
                  <button type="button" className={styles.button} onClick={() => editVehicle(vi, (v) => ({ ...v, lines: [...v.lines, { name: "", description: "", cents: 0 }] }))}>+ Prestation libre</button>
                  {doc.vehicles.length > 1 && (
                    <button type="button" className={styles.button} onClick={() => update({ vehicles: doc.vehicles.filter((_, k) => k !== vi) })}>Retirer le véhicule</button>
                  )}
                </div>
              </div>
            ))}
            <div className={styles.actions}>
              <button type="button" className={styles.button} onClick={() => update({ vehicles: [...doc.vehicles, { name: "", lines: [] }] })}>+ Ajouter un véhicule</button>
            </div>

            <div className={styles.fields}>
              <label>Type de remise
                <select value={doc.discountMode} onChange={(e) => update({ discountMode: e.target.value === "percent" ? "percent" : "euros", discountValue: 0 })}>
                  <option value="euros">Euros</option>
                  <option value="percent">Pourcentage</option>
                </select>
              </label>
              <label>Remise
                <input type="number" inputMode="decimal" min="0" max={doc.discountMode === "percent" ? 100 : undefined} value={doc.discountValue}
                  onChange={(e) => update({ discountValue: Math.max(0, Number(e.target.value) || 0) })} />
              </label>
            </div>
            <label>Conditions de règlement<textarea value={doc.paymentTerms} onChange={(e) => update({ paymentTerms: e.target.value })} /></label>
            <label>Mention TVA<textarea value={doc.vatMention} onChange={(e) => update({ vatMention: e.target.value })} /></label>
            <label>Notes<textarea value={doc.note} onChange={(e) => update({ note: e.target.value })} /></label>
          </fieldset>

          <div className={styles.panel}>
            <h2 className={styles.panelTitle}>Envoi au client</h2>
            <div className={styles.controls} style={{ padding: 16 }}>
              {!readiness.ready && <p className={styles.muted}>À compléter : {readiness.missing.join(", ")}.</p>}
              {dirty && editable && <p className={styles.muted}>Enregistre le devis avant de l’envoyer.</p>}
              {shareable ? (
                <div className={styles.actions}>
                  <button type="button" className={`${styles.button} ${styles.primary}`} disabled={pending || dirty || !readiness.ready} onClick={() => doShare(true)}>
                    Envoyer par email
                  </button>
                  <button type="button" className={styles.button} disabled={pending || dirty || !readiness.ready} onClick={() => doShare(false)}>
                    {props.status === "SENT" ? "Régénérer le lien (WhatsApp)" : "Créer le lien (WhatsApp)"}
                  </button>
                </div>
              ) : <p className={styles.muted}>Ce devis n’est plus partageable.</p>}
              {share && (
                <div className={["shared", "emailed"].includes(share.status) ? styles.ok : styles.alert} role="status">
                  <p>{shareMessages[share.status]}{share.missing?.length ? ` : ${share.missing.join(", ")}.` : ""}</p>
                  {share.url && <p className={styles.muted} style={{ wordBreak: "break-all", marginTop: 6 }}>{share.url}</p>}
                  {share.url && (
                    <div className={styles.actions} style={{ marginTop: 10 }}>
                      {share.whatsapp && <a className={styles.button} href={share.whatsapp} target="_blank" rel="noopener noreferrer">Envoyer sur WhatsApp</a>}
                      <button type="button" className={styles.button} onClick={() => navigator.clipboard?.writeText(share.url!)}>Copier le lien</button>
                      <a className={styles.button} href={share.url} target="_blank" rel="noopener noreferrer">Ouvrir</a>
                    </div>
                  )}
                  {share.url && <p className={styles.muted} style={{ marginTop: 6 }}>Régénérer le lien invalide le précédent.</p>}
                </div>
              )}
              {props.status === "SENT" && !props.hasJob && !jobId && (
                <div className={styles.actions}>
                  <button type="button" className={styles.button} disabled={pending} onClick={accept}>Accepté par le client → créer l’intervention</button>
                </div>
              )}
              {(props.hasJob || jobId || props.status === "ACCEPTED") && (
                <p className={styles.ok}>Intervention créée. <Link href="/crm/jobs" className="underline">Voir les prestations</Link></p>
              )}
            </div>
          </div>
        </section>

        <section className={`${styles.preview} ${styles.sticky}`} aria-label="Aperçu du devis">
          <QuoteDocumentView document={view} number={number} draft={!readiness.ready} />
        </section>
      </div>
    </div>
  );
}

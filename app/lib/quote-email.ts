import { formatCents } from "./quote-document";

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

// Gabarit commun des emails clients AUTO 9 (charte émeraude).
export function emeraldEmail(input: {
  title: string;
  paragraphs: string[];
  cta?: { label: string; href: string };
  footer?: string;
}): string {
  const body = input.paragraphs.map((p) => `<p style="margin:0 0 14px;line-height:1.6;">${escapeHtml(p)}</p>`).join("");
  const cta = input.cta
    ? `<p style="margin:26px 0;"><a href="${escapeHtml(input.cta.href)}" style="display:inline-block;padding:14px 24px;border-radius:999px;background:#0b211a;color:#ffffff;text-decoration:none;font-weight:700;letter-spacing:.5px;">${escapeHtml(input.cta.label)}</a></p>`
    : "";
  const footer = input.footer ? `<p style="margin:24px 0 0;font-size:12px;color:#7b8c83;">${input.footer}</p>` : "";
  return `<div style="background:#f0f5f2;padding:24px 12px;"><div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;background:#ffffff;border-radius:6px;overflow:hidden;color:#20372c;">`
    + `<div style="background:#0b211a;color:#ffffff;padding:20px 24px;"><div style="font-size:24px;font-weight:700;letter-spacing:2px;">AUTO 9</div><div style="font-size:10px;color:#8ad9b3;letter-spacing:1px;">RETROUVEZ LA JOIE DU NEUF</div></div>`
    + `<div style="padding:24px;"><h1 style="font-size:20px;margin:0 0 16px;color:#0b211a;">${escapeHtml(input.title)}</h1>${body}${cta}<p style="margin:0;line-height:1.6;">À bientôt,<br>Nicolas — AUTO 9</p>${footer}</div></div></div>`;
}

export function buildQuoteEmail(input: {
  url: string;
  number: string | null;
  customerName: string;
  totalCents: number;
}): { subject: string; text: string; html: string } {
  const name = input.customerName.trim() || "Bonjour";
  const label = input.number ? `devis n° ${input.number}` : "devis";
  const subject = `Votre ${label} AUTO 9`;
  const lines = [
    `Bonjour ${name},`,
    `Merci pour votre demande. Vous trouverez votre ${label} d’un montant de ${formatCents(input.totalCents)}.`,
    "Vous pouvez le consulter, le télécharger en PDF et l’accepter en ligne :",
  ];
  return {
    subject,
    text: [...lines, input.url, "", "À bientôt,", "Nicolas — AUTO 9"].join("\n"),
    html: emeraldEmail({ title: `Votre ${label}`, paragraphs: lines, cta: { label: "Voir mon devis", href: input.url } }),
  };
}

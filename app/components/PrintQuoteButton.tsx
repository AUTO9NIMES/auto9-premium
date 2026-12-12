"use client";

export default function PrintQuoteButton({ className }: { className?: string }) {
  return (
    <button type="button" className={className} onClick={() => window.print()}>
      Télécharger le PDF
    </button>
  );
}

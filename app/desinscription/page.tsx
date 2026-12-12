import type { Metadata } from "next";
import { site } from "../lib/site";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `Préférences email — ${site.name}`,
  robots: { index: false, follow: false },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ c?: string; s?: string; k?: string; done?: string; error?: string }>;
}) {
  const params = await searchParams;
  const valid = UUID.test(params.c ?? "") && (params.s === "all" || params.s === "marketing") && Boolean(params.k);

  let title = "Préférences email";
  let body = "Ce lien n’est pas valide. Contactez-nous pour modifier vos préférences.";
  if (params.done === "all") {
    title = "C’est noté";
    body = "Vous ne recevrez plus d’emails automatiques d’AUTO 9.";
  } else if (params.done === "marketing") {
    title = "C’est noté";
    body = "Vous ne recevrez plus de demandes d’avis ni d’offres de fidélité. Les rappels de vos rendez-vous restent actifs.";
  } else if (params.error) {
    body = "La désinscription n’a pas pu être enregistrée. Réessayez ou contactez-nous.";
  } else if (valid) {
    title = "Se désinscrire";
    body = params.s === "all"
      ? "Confirmez pour ne plus recevoir aucun email automatique d’AUTO 9 (rappels, relances, avis)."
      : "Confirmez pour ne plus recevoir de demandes d’avis ni d’offres de fidélité.";
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-forest px-6 text-white">
      <div className="max-w-md text-center">
        <p className="text-xs font-black uppercase tracking-[0.3em] text-white/40">{site.name}</p>
        <h1 className="mt-5 text-3xl font-black uppercase tracking-tight">{title}</h1>
        <p className="mt-4 leading-relaxed text-white/60">{body}</p>
        {valid && !params.done && !params.error && (
          <form method="post" action="/api/unsubscribe" className="mt-8">
            <input type="hidden" name="c" value={params.c} />
            <input type="hidden" name="s" value={params.s} />
            <input type="hidden" name="k" value={params.k} />
            <button type="submit" className="rounded-full border border-white/30 px-6 py-3 text-xs font-black uppercase tracking-[0.2em] text-white transition hover:border-white/60">
              Confirmer
            </button>
          </form>
        )}
        <a href={site.phoneHref} className="mt-8 inline-block text-xs text-white/40 underline underline-offset-4">{site.phone}</a>
      </div>
    </main>
  );
}

import { NextResponse } from "next/server";
import { resolveCurrentBusinessContext } from "@/app/lib/business";
import { recordOptOut, verifyOptOutSignature, type OptOutScope } from "@/app/lib/consent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// RFC 8058 one-click (POST from the mail client, params in the URL) and the
// confirmation form of /desinscription (params in the body). A GET never
// changes anything: link scanners must not unsubscribe customers.
export async function POST(request: Request) {
  const url = new URL(request.url);
  let customerId = url.searchParams.get("c") ?? "";
  let scope = url.searchParams.get("s") ?? "";
  let signature = url.searchParams.get("k") ?? "";
  const fromForm = !customerId;

  if (fromForm) {
    const form = await request.formData().catch(() => null);
    customerId = String(form?.get("c") ?? "");
    scope = String(form?.get("s") ?? "");
    signature = String(form?.get("k") ?? "");
  }

  if (!UUID.test(customerId) || (scope !== "all" && scope !== "marketing") || !verifyOptOutSignature(customerId, scope as OptOutScope, signature)) {
    return fromForm
      ? NextResponse.redirect(new URL("/desinscription?error=1", url.origin), 303)
      : NextResponse.json({ ok: false }, { status: 400 });
  }

  try {
    const { businessId } = await resolveCurrentBusinessContext();
    await recordOptOut(businessId, customerId, scope as OptOutScope);
  } catch {
    return fromForm
      ? NextResponse.redirect(new URL("/desinscription?error=1", url.origin), 303)
      : NextResponse.json({ ok: false }, { status: 503 });
  }

  return fromForm
    ? NextResponse.redirect(new URL(`/desinscription?done=${scope}`, url.origin), 303)
    : NextResponse.json({ ok: true });
}

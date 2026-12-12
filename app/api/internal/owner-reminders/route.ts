import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { resolveCurrentBusinessContext } from "@/app/lib/business";
import { runOwnerReminders } from "@/app/lib/owner-reminders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Déclenché toutes les 10 minutes (GitHub Actions). Lecture seule du CRM :
// envoie au gérant les notifications iPhone dues maintenant.
function isAuthorized(request: Request): boolean {
  const secret = process.env.AUTO9_REMINDERS_SECRET?.trim();
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(request.headers.get("authorization") ?? "");
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const { businessId } = await resolveCurrentBusinessContext();
    const result = await runOwnerReminders(businessId);
    return NextResponse.json({ ok: true, ...result });
  } catch {
    return NextResponse.json({ ok: false, error: "Owner reminders failed." }, { status: 500 });
  }
}

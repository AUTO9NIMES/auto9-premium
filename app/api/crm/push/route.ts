import { NextResponse } from "next/server";
import { CrmAccessError, requireCrmAccess } from "@/app/lib/auth/dal";
import { canAccessAutomation } from "@/app/lib/auth/roles";
import { addSubscription, pushConfig, removeSubscription } from "@/app/lib/owner-reminders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function authorized(): Promise<boolean> {
  try {
    const access = await requireCrmAccess();
    return canAccessAutomation(access.role);
  } catch (error) {
    if (error instanceof CrmAccessError) return false;
    throw error;
  }
}

function validSubscription(value: unknown): value is { endpoint: string; keys: { p256dh: string; auth: string } } {
  if (!value || typeof value !== "object") return false;
  const sub = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  return typeof sub.endpoint === "string" && /^https:\/\//.test(sub.endpoint) && sub.endpoint.length <= 2000
    && typeof sub.keys?.p256dh === "string" && sub.keys.p256dh.length >= 20 && sub.keys.p256dh.length <= 200
    && typeof sub.keys?.auth === "string" && sub.keys.auth.length >= 8 && sub.keys.auth.length <= 100;
}

export async function GET() {
  if (!(await authorized())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ publicKey: pushConfig()?.publicKey ?? null });
}

export async function POST(request: Request) {
  if (!(await authorized())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!validSubscription(body)) return NextResponse.json({ error: "Invalid subscription" }, { status: 400 });
  try {
    await addSubscription({ endpoint: body.endpoint, keys: { p256dh: body.keys.p256dh, auth: body.keys.auth } });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Storage unavailable" }, { status: 503 });
  }
}

export async function DELETE(request: Request) {
  if (!(await authorized())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { endpoint?: unknown } | null;
  if (typeof body?.endpoint !== "string") return NextResponse.json({ error: "Invalid endpoint" }, { status: 400 });
  await removeSubscription(body.endpoint).catch(() => null);
  return NextResponse.json({ ok: true });
}

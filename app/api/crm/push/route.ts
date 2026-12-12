import { NextResponse } from "next/server";
import { CrmAccessError, requireCrmAccess } from "@/app/lib/auth/dal";
import { canAccessAutomation } from "@/app/lib/auth/roles";
import { pushConfig, revokeOwnerPushSubscription, saveOwnerPushSubscription } from "@/app/lib/owner-push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function authorize() {
  try {
    const access = await requireCrmAccess();
    if (!canAccessAutomation(access.role)) return null;
    return access;
  } catch (error) {
    if (error instanceof CrmAccessError) return null;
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
  const access = await authorize();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const config = pushConfig();
  return NextResponse.json({ publicKey: config?.publicKey ?? null });
}

export async function POST(request: Request) {
  const access = await authorize();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!validSubscription(body)) return NextResponse.json({ error: "Invalid subscription" }, { status: 400 });
  await saveOwnerPushSubscription({
    businessId: access.businessId,
    userId: access.userId,
    endpoint: body.endpoint,
    p256dh: body.keys.p256dh,
    auth: body.keys.auth,
    userAgent: request.headers.get("user-agent"),
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: Request) {
  const access = await authorize();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { endpoint?: unknown } | null;
  if (typeof body?.endpoint !== "string") return NextResponse.json({ error: "Invalid endpoint" }, { status: 400 });
  await revokeOwnerPushSubscription(access.businessId, body.endpoint);
  return NextResponse.json({ ok: true });
}

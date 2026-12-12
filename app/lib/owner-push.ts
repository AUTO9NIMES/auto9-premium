import "server-only";

import webpush from "web-push";
import { supabaseRest } from "./supabase";

// Web Push (iOS 16.4+ : CRM ajouté à l'écran d'accueil) vers les appareils
// du gérant. Clés VAPID dans les variables d'environnement Vercel :
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:...)

export function pushConfig(): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || "mailto:contact@auto9nimes.com";
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject };
}

type SubscriptionRow = { id: string; endpoint: string; p256dh: string; auth: string };

export async function listActivePushSubscriptions(businessId: string): Promise<SubscriptionRow[]> {
  const result = await supabaseRest<SubscriptionRow>(
    "crm_push_subscriptions",
    "GET",
    null,
    `business_id=eq.${businessId}&revoked_at=is.null&limit=20&select=id,endpoint,p256dh,auth`,
  );
  return Array.isArray(result) ? (result as SubscriptionRow[]) : [];
}

export async function saveOwnerPushSubscription(input: {
  businessId: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string | null;
}) {
  const values = {
    user_id: input.userId,
    p256dh: input.p256dh,
    auth: input.auth,
    user_agent: input.userAgent?.slice(0, 500) ?? null,
    revoked_at: null,
  };
  const updated = await supabaseRest<{ id: string }>(
    "crm_push_subscriptions",
    "PATCH",
    values,
    `business_id=eq.${input.businessId}&endpoint=eq.${encodeURIComponent(input.endpoint)}&select=id`,
  );
  if (!updated) {
    await supabaseRest("crm_push_subscriptions", "POST", { business_id: input.businessId, endpoint: input.endpoint, ...values }, "select=id");
  }
}

export async function revokeOwnerPushSubscription(businessId: string, endpoint: string) {
  await supabaseRest(
    "crm_push_subscriptions",
    "PATCH",
    { revoked_at: new Date().toISOString() },
    `business_id=eq.${businessId}&endpoint=eq.${encodeURIComponent(endpoint)}&select=id`,
  );
}

export type OwnerPush = { title: string; body: string; url: string; tag: string };

// Returns the number of devices that accepted the notification.
// Expired endpoints (404/410) are revoked so they are never retried.
export async function sendOwnerPush(businessId: string, push: OwnerPush): Promise<number> {
  const config = pushConfig();
  if (!config) return 0;
  const subscriptions = await listActivePushSubscriptions(businessId);
  let delivered = 0;
  const payload = JSON.stringify({ title: push.title.slice(0, 120), body: push.body.slice(0, 600), url: push.url, tag: push.tag.slice(0, 120) });
  for (const subscription of subscriptions) {
    try {
      await webpush.sendNotification(
        { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
        payload,
        { vapidDetails: config, TTL: 6 * 3600, urgency: "high", topic: push.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || undefined },
      );
      delivered += 1;
      await supabaseRest("crm_push_subscriptions", "PATCH", { last_success_at: new Date().toISOString() }, `business_id=eq.${businessId}&id=eq.${subscription.id}&select=id`).catch(() => null);
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await revokeOwnerPushSubscription(businessId, subscription.endpoint).catch(() => null);
      }
    }
  }
  return delivered;
}

import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { supabaseRest } from "./supabase";
import { siteOrigin } from "./site";

// Consentement client aux emails automatiques.
//  - "marketing" : demande d'avis, fidélisation.
//  - "all"       : tous les emails automatiques (rappels, relances, avis...).
// Les emails strictement liés à une demande du client restent possibles
// manuellement depuis le CRM ; l'automatisation, elle, s'arrête.

export type OptOutScope = "marketing" | "all";

function secret(): string | null {
  return process.env.AUTO9_UNSUBSCRIBE_SECRET?.trim() || process.env.CRON_SECRET?.trim() || null;
}

function sign(customerId: string, scope: OptOutScope): string | null {
  const key = secret();
  if (!key) return null;
  return createHmac("sha256", key).update(`auto9-optout:v1:${customerId}:${scope}`).digest("base64url").slice(0, 32);
}

export function verifyOptOutSignature(customerId: string, scope: OptOutScope, signature: string): boolean {
  const expected = sign(customerId, scope);
  if (!expected || signature.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

export function optOutUrl(customerId: string, scope: OptOutScope): string | null {
  const signature = sign(customerId, scope);
  if (!signature) return null;
  const params = new URLSearchParams({ c: customerId, s: scope, k: signature });
  return `${siteOrigin}/desinscription?${params.toString()}`;
}

export function oneClickOptOutUrl(customerId: string, scope: OptOutScope): string | null {
  const signature = sign(customerId, scope);
  if (!signature) return null;
  const params = new URLSearchParams({ c: customerId, s: scope, k: signature });
  return `${siteOrigin}/api/unsubscribe?${params.toString()}`;
}

export async function recordOptOut(businessId: string, customerId: string, scope: OptOutScope): Promise<boolean> {
  const now = new Date().toISOString();
  const values = scope === "all" ? { email_opt_out_at: now, marketing_opt_out_at: now } : { marketing_opt_out_at: now };
  const updated = await supabaseRest<{ id: string }>(
    "customers",
    "PATCH",
    values,
    `business_id=eq.${businessId}&id=eq.${customerId}&select=id`,
  );
  return Boolean(updated);
}

export type CustomerConsent = { email: string | null; fullName: string; emailOptOut: boolean; marketingOptOut: boolean };

export async function loadCustomerConsent(businessId: string, customerId: string): Promise<CustomerConsent | null> {
  const result = await supabaseRest<{ email: string | null; full_name: string; email_opt_out_at: string | null; marketing_opt_out_at: string | null }>(
    "customers",
    "GET",
    null,
    `business_id=eq.${businessId}&id=eq.${customerId}&limit=1&select=email,full_name,email_opt_out_at,marketing_opt_out_at`,
  );
  const row = Array.isArray(result) ? result[0] : null;
  if (!row) return null;
  return {
    email: row.email?.trim() || null,
    fullName: row.full_name?.trim() || "Client AUTO 9",
    emailOptOut: Boolean(row.email_opt_out_at),
    marketingOptOut: Boolean(row.email_opt_out_at || row.marketing_opt_out_at),
  };
}

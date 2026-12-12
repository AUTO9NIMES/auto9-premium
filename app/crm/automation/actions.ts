"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { CrmAccessError, requireCrmAccess, type CrmAccess } from "../../lib/auth/dal";
import { canAccessAutomation } from "../../lib/auth/roles";
import { isAutomationRuleId } from "../../lib/automation-policy";
import { updateRuleSetting } from "../../lib/automation-scheduler";
import { parisToUtc } from "../../lib/paris-time";
import { sendOwnerPush } from "../../lib/owner-push";

async function ownerAccess(): Promise<CrmAccess> {
  try {
    const access = await requireCrmAccess();
    if (!canAccessAutomation(access.role)) redirect("/crm/login?error=access");
    return access;
  } catch (error) {
    if (error instanceof CrmAccessError) redirect("/crm/login");
    throw error;
  }
}

// Active / coupe une règle. Activer sans date = à partir de maintenant
// (aucun envoi rétroactif). Une date passée inclut volontairement les
// dossiers survenus depuis cette date (validation explicite du gérant).
export async function setAutomationRuleAction(formData: FormData) {
  const access = await ownerAccess();
  const ruleId = formData.get("ruleId");
  const enabled = formData.get("enabled") === "1";
  const since = String(formData.get("since") ?? "").trim();
  if (!isAutomationRuleId(ruleId)) redirect("/crm/automation?rule_error=invalid");

  let activatedAt: Date | null = null;
  if (enabled && /^\d{4}-\d{2}-\d{2}$/.test(since)) activatedAt = parisToUtc(since, "00:00");

  try {
    await updateRuleSetting({ businessId: access.businessId, ruleId, enabled, activatedAt });
  } catch {
    redirect("/crm/automation?rule_error=unavailable");
  }
  revalidatePath("/crm/automation");
  redirect(`/crm/automation?rule_updated=${ruleId}`);
}

export async function sendTestPushAction() {
  const access = await ownerAccess();
  let delivered = 0;
  try {
    delivered = await sendOwnerPush(access.businessId, {
      title: "AUTO 9 — notifications actives",
      body: "Tu recevras ici le programme du jour, les rappels et les alertes.",
      url: "/crm/automation",
      tag: "auto9-test",
    });
  } catch {
    delivered = 0;
  }
  redirect(`/crm/automation?push_test=${delivered}`);
}

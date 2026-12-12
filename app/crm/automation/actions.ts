"use server";

import { redirect } from "next/navigation";
import { CrmAccessError, requireCrmAccess } from "../../lib/auth/dal";
import { canAccessAutomation } from "../../lib/auth/roles";
import { pushToOwner } from "../../lib/owner-reminders";

export async function sendTestPushAction() {
  try {
    const access = await requireCrmAccess();
    if (!canAccessAutomation(access.role)) redirect("/crm/login?error=access");
  } catch (error) {
    if (error instanceof CrmAccessError) redirect("/crm/login");
    throw error;
  }
  let delivered = 0;
  try {
    delivered = await pushToOwner({
      key: "auto9-test",
      title: "AUTO 9 — notifications actives",
      body: "Tu recevras ici le programme du jour, le rappel de la veille, l’alerte 1h avant et les dossiers sans date.",
      url: "/crm/automation",
    });
  } catch {
    delivered = 0;
  }
  redirect(`/crm/automation?push_test=${delivered}`);
}

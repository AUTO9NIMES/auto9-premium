import { redirect } from "next/navigation";
import { requireCrmAccess, CrmAccessError } from "../../lib/auth/dal";
import { getCustomersList } from "../../lib/crm";
import QuoteEditor from "./QuoteEditor";

export const dynamic = "force-dynamic";
export default async function QuotesPage() {
  try { await requireCrmAccess(); }
  catch (error) {
    if (error instanceof CrmAccessError && error.code !== "UNAVAILABLE") redirect("/crm/login");
    throw new Error("Accès CRM indisponible.");
  }
  const result = await getCustomersList({ page: 1, limit: 100 });
  return <QuoteEditor customers={result.items.map(({customer}) => ({
    id: customer.id || "", name: customer.full_name, city: customer.city || "", email: customer.email || ""
  }))} />;
}

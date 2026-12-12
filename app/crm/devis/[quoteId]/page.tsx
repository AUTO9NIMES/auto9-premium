import { notFound, redirect } from "next/navigation";
import { CrmAccessError, requireCrmAccess } from "../../../lib/auth/dal";
import { getQuoteEditorData } from "../../../lib/quotes";
import { buildQuoteCatalog } from "../../../lib/pricing";
import QuoteEditor from "../QuoteEditor";

export const dynamic = "force-dynamic";

export default async function QuoteEditorPage({ params }: { params: Promise<{ quoteId: string }> }) {
  try {
    await requireCrmAccess();
  } catch (error) {
    if (error instanceof CrmAccessError && error.code !== "UNAVAILABLE") redirect("/crm/login");
    throw new Error("Accès CRM indisponible.");
  }
  const { quoteId } = await params;
  const data = await getQuoteEditorData(quoteId);
  if (!data) notFound();
  return (
    <QuoteEditor
      key={`${data.quote.id}:${data.quote.revision}:${data.quote.status}`}
      quoteId={data.quote.id}
      leadId={data.quote.leadId}
      number={data.quote.number}
      status={data.quote.status}
      editable={data.editable}
      hasJob={data.hasJob}
      initialDocument={data.document}
      catalog={buildQuoteCatalog()}
      customerPhone={data.customer.phone}
    />
  );
}

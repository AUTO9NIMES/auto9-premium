import { describe, expect, it } from "vitest";
import { buildQuoteCatalog, headlightPrices, pricingOptions, servicePrices } from "../../app/lib/pricing";
import {
  computeQuoteTotals,
  eurosToCents,
  normalizeQuoteDocument,
  QUOTE_DEFAULTS,
  quoteReadiness,
  toStoredDocument,
} from "../../app/lib/quote-document";

describe("centralized pricing", () => {
  it("derives the quote catalog from the public site prices", () => {
    const catalog = buildQuoteCatalog();
    const byName = new Map(catalog.map((item) => [item.name, item.cents]));
    expect(byName.get("Formule Duo Premium – citadine / berline")).toBe(servicePrices.citadine.duo * 100);
    expect(byName.get("Formule Duo Premium – SUV / utilitaire")).toBe(servicePrices.suv.duo * 100);
    expect(byName.get("Formule Intérieur – utilitaire")).toBe(servicePrices.utilitaire.interieur * 100);
    expect(byName.get("Formule Extérieur – SUV / utilitaire")).toBe(9900);
    expect(byName.get("Traitement des cuirs")).toBe(3000);
    expect(byName.get("Rénovation des deux phares")).toBe(headlightPrices[2] * 100);
    expect(catalog.filter((item) => pricingOptions.some((o) => o.quoteName === item.name))).toHaveLength(pricingOptions.length);
  });

  it("is the single source used by the site configurators", async () => {
    const fs = await import("node:fs");
    const configurator = fs.readFileSync("app/components/QuoteConfigurator.tsx", "utf8");
    const premium = fs.readFileSync("app/components/PremiumQuoteConfigurator.tsx", "utf8");
    expect(configurator).toContain('from "../lib/pricing"');
    expect(configurator).not.toMatch(/duo: 169/);
    expect(premium).toContain("headlightPrices[optics]");
  });
});

describe("quote document", () => {
  const vehicles = [
    { name: "Clio", lines: [{ name: "Duo", description: "", cents: 16900 }, { name: "Cuirs", description: "", cents: 3000 }] },
    { name: "308", lines: [{ name: "Extérieur", description: "", cents: 8900 }] },
  ];

  it("computes totals in integer cents with clamped discounts", () => {
    expect(computeQuoteTotals({ vehicles, discountMode: "euros", discountValue: 18.9 })).toEqual({ subtotal_cents: 28800, discount_cents: 1890, total_cents: 26910 });
    expect(computeQuoteTotals({ vehicles, discountMode: "percent", discountValue: 10 })).toEqual({ subtotal_cents: 28800, discount_cents: 2880, total_cents: 25920 });
    expect(computeQuoteTotals({ vehicles, discountMode: "percent", discountValue: 250 }).total_cents).toBe(0);
    expect(computeQuoteTotals({ vehicles, discountMode: "euros", discountValue: 9999 }).total_cents).toBe(0);
    expect(eurosToCents("12,345")).toBe(1235);
    expect(eurosToCents("-4")).toBe(0);
  });

  it("normalizes untrusted payloads without throwing and applies defaults", () => {
    const doc = normalizeQuoteDocument({ vehicles: [{ name: 3, lines: [{ name: "x", cents: 12.7 }, "junk"] }], discountMode: "percent", discountValue: 400 });
    expect(doc.vehicles[0].name).toBe("");
    expect(doc.vehicles[0].lines[0].cents).toBe(13);
    expect(doc.discountValue).toBe(100);
    expect(doc.vatMention).toBe(QUOTE_DEFAULTS.vatMention);
    expect(normalizeQuoteDocument(null).vehicles).toHaveLength(1);
  });

  it("reports what is missing before a quote can be sent", () => {
    const empty = normalizeQuoteDocument({});
    expect(quoteReadiness(empty).ready).toBe(false);
    const ready = normalizeQuoteDocument({ customer: { name: "Paul" }, issueDate: "2026-12-12", vehicles });
    expect(quoteReadiness(ready)).toEqual({ ready: true, missing: [] });
  });

  it("never sends client-computed totals or revision as authoritative", () => {
    const stored = toStoredDocument(normalizeQuoteDocument({ vehicles, revision: 9 }));
    expect(stored).not.toHaveProperty("revision");
    expect(stored).not.toHaveProperty("total_cents");
    expect(stored).not.toHaveProperty("subtotal_cents");
    expect(stored).toHaveProperty("discount_cents");
  });
});

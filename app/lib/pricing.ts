// Source unique des tarifs AUTO 9.
// Le configurateur du site, la page rénovation de phares et l'éditeur de
// devis CRM lisent tous ce fichier : un changement de prix se fait ici.
// Montants en euros TTC (entiers), tels qu'affichés publiquement.

export type PricingServiceId = "duo" | "interieur" | "exterieur";
export type PricingVehicleId = "citadine" | "berline" | "suv" | "utilitaire";

export const servicePrices: Record<PricingVehicleId, Record<PricingServiceId, number>> = {
  citadine: { interieur: 89, exterieur: 89, duo: 169 },
  berline: { interieur: 89, exterieur: 89, duo: 169 },
  suv: { interieur: 99, exterieur: 99, duo: 179 },
  utilitaire: { interieur: 109, exterieur: 99, duo: 179 },
};

export const serviceEstimatedTime: Record<PricingServiceId, string> = {
  interieur: "1h30+",
  exterieur: "1h30+",
  duo: "4h+",
};

export const pricingOptions: {
  name: string;
  quoteName: string;
  quoteDescription: string;
  price: number;
  services: PricingServiceId[];
}[] = [
  {
    name: "Traitement des cuirs (nettoyage + lait nourrissant)",
    quoteName: "Traitement des cuirs",
    quoteDescription: "Nettoyage et application d’un lait nourrissant.",
    price: 30,
    services: ["interieur", "duo"],
  },
  {
    name: "Shampoing sièges",
    quoteName: "Shampoing des sièges",
    quoteDescription: "Injection-extraction.",
    price: 39,
    services: ["interieur", "duo"],
  },
  {
    name: "Poils animaux",
    quoteName: "Poils animaux",
    quoteDescription: "Retrait des poils.",
    price: 30,
    services: ["interieur", "duo"],
  },
  {
    name: "Destructeur d'odeurs habitacle + clim",
    quoteName: "Destructeur d’odeurs",
    quoteDescription: "Habitacle et climatisation.",
    price: 15,
    services: ["interieur", "duo"],
  },
  {
    name: "Nettoyage moteur",
    quoteName: "Nettoyage moteur",
    quoteDescription: "Nettoyage du compartiment moteur.",
    price: 20,
    services: ["exterieur"],
  },
  {
    name: "Cire hydrophobe",
    quoteName: "Cire hydrophobe",
    quoteDescription: "Protection hydrophobe.",
    price: 10,
    services: ["exterieur", "duo"],
  },
];

export const headlightPrices: Record<1 | 2, number> = { 1: 40, 2: 69 };

export function minServicePrice(service: PricingServiceId): number {
  return Math.min(...Object.values(servicePrices).map((prices) => prices[service]));
}

export type QuoteCatalogItem = { name: string; description: string; cents: number };

const formulaDescriptions: Record<PricingServiceId, string> = {
  duo: "Aspiration, plastiques, tableau de bord, vitres, tapis, prélavage, démoustiquage, décontamination ferreuse, lavage microfibre, jantes, séchage, brillant pneus, moteur offert.",
  exterieur: "Prélavage, démoustiquage, décontamination ferreuse, lavage microfibre, nettoyage des jantes, séchage complet et brillant pneus.",
  interieur: "Aspiration, plastiques, tableau de bord, vitres, tapis et parfum d’ambiance.",
};

const formulaNames: Record<PricingServiceId, string> = {
  duo: "Formule Duo Premium",
  exterieur: "Formule Extérieur",
  interieur: "Formule Intérieur",
};

const vehicleGroups: { label: string; vehicles: PricingVehicleId[] }[] = [
  { label: "citadine / berline", vehicles: ["citadine", "berline"] },
  { label: "SUV", vehicles: ["suv"] },
  { label: "utilitaire", vehicles: ["utilitaire"] },
];

// Catalogue de l'éditeur de devis, dérivé des tarifs du site.
// Les catégories qui ont le même prix sont regroupées sur une seule ligne.
export function buildQuoteCatalog(): QuoteCatalogItem[] {
  const items: QuoteCatalogItem[] = [];

  for (const service of ["duo", "exterieur", "interieur"] as PricingServiceId[]) {
    const byPrice = new Map<number, string[]>();
    for (const group of vehicleGroups) {
      const price = servicePrices[group.vehicles[0]][service];
      byPrice.set(price, [...(byPrice.get(price) ?? []), group.label]);
    }
    for (const [price, labels] of byPrice) {
      items.push({
        name: `${formulaNames[service]} – ${labels.join(" / ")}`,
        description: formulaDescriptions[service],
        cents: price * 100,
      });
    }
  }

  for (const option of pricingOptions) {
    items.push({ name: option.quoteName, description: option.quoteDescription, cents: option.price * 100 });
  }

  items.push(
    { name: "Rénovation des deux phares", description: "Restauration et protection.", cents: headlightPrices[2] * 100 },
    { name: "Rénovation d’un phare", description: "Restauration et protection.", cents: headlightPrices[1] * 100 },
  );

  return items;
}

export interface CreditPackage {
  id: string;
  name: string;
  price: string;
  credits: number;
  blurb: string;
  features: string[];
}

export const PACKAGES: CreditPackage[] = [
  {
    id: "starter",
    name: "Starter",
    price: "$5",
    credits: 5_000_000,
    blurb: "Kick the tires on every model.",
    features: ["5M credits", "all models", "30 RPM per key"],
  },
  {
    id: "pro",
    name: "Pro",
    price: "$20",
    credits: 22_000_000,
    blurb: "Daily driver for production apps.",
    features: ["22M credits (+10% bonus)", "all models", "priority failover"],
  },
  {
    id: "scale",
    name: "Scale",
    price: "$50",
    credits: 60_000_000,
    blurb: "Heavy streaming and batch jobs.",
    features: ["60M credits (+20% bonus)", "all models", "highest limits"],
  },
];

export function packageById(id: string): CreditPackage | null {
  return PACKAGES.find((p) => p.id === id) ?? null;
}

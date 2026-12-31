// Which scope and reporting category each activity belongs to, and what its
// evidence is called. Fuels burned on site are Scope 1. Everything else is
// labelled in lib/factors.json from the government conversion factor tables.
import catalog from "./factors.json";

type Entry = { fuel: string; scope?: number; category?: string };
const known = new Map<string, Entry>();
for (const row of catalog as Entry[])
  if (!known.has(row.fuel)) known.set(row.fuel, row);

export type Scope = 1 | 2 | 3;

export function scopeOf(activity?: string): { scope: Scope; category: string } {
  const row = activity ? known.get(activity) : undefined;
  return {
    scope: (row?.scope as Scope) || 1,
    category: row?.category || "Fuel combustion",
  };
}

// The five Scope 3 categories a PPN 006 Carbon Reduction Plan must report.
export const ppn006 = [
  "Upstream transportation and distribution",
  "Waste generated in operations",
  "Business travel",
  "Employee commuting",
  "Downstream transportation and distribution",
] as const;

export const scopeNames: Record<Scope, string> = {
  1: "Scope 1 · direct",
  2: "Scope 2 · purchased energy",
  3: "Scope 3 · indirect",
};

// True when every activity is a fuel burned on site, which keeps the original
// fuel-return wording for those requests.
export const fuelOnly = (activities: (string | undefined)[]) =>
  activities.every((a) => scopeOf(a).category === "Fuel combustion");

// What one piece of evidence is called for an activity.
export function evidenceName(activity?: string) {
  const { category } = scopeOf(activity);
  if (category === "Fuel combustion") return "Fuel statement";
  if (activity?.startsWith("Electricity")) return "Electricity bill";
  if (activity?.startsWith("Water")) return "Water bill";
  if (category === "Refrigerant losses") return "Service record";
  if (category === "Waste generated in operations") return "Waste transfer note";
  if (category === "Employee commuting") return "Commuting survey";
  if (category === "Business travel") return "Travel claim";
  if (category.includes("transportation")) return "Transport record";
  return "Record";
}

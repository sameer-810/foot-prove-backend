import type { FileRow } from "./ledger";
export const samples: FileRow[] = [
  1960, 4410, 4502, 4380, 0, 4120, 4365, 4590, 4428, 4566, 4480, 4022, 2482,
].flatMap((counted, i) => {
  const at = (month: number, d: number) =>
    new Date(Date.UTC(2026, month, d)).toISOString().slice(0, 10);
  const start = at(i + 2, 15);
  return counted
    ? [
        {
          id: "sample-" + (i + 1),
          hash: "sample-" + i,
          type: "application/pdf",
          site: "Head office",
          supplier: "Midland Fuel Cards",
          number: "MF-" + start.slice(0, 7),
          start,
          end: at(i + 3, 14),
          litres: i === 0 ? 4340 : i === 12 ? 4810 : counted,
          counted,
        },
      ]
    : [];
});

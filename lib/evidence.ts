import { fuels, ledger, day, type Job, type FileRow } from "./ledger";
export function extract(
  rows: string[],
  confidence: number,
  matches: { number?: string; site?: string; supplier?: string } = {},
  lines: Record<string, number> = {},
): FileRow["reading"] {
  const dates = rows
    .map((x) =>
      x.match(
        /\b(?:20\d\d-\d\d-\d\d|\d{1,2} [a-zA-Z]{3,9} 20\d\d|\d{1,2}\/\d{1,2}\/20\d\d)\b/g,
      ),
    )
    .find((x) => x?.length === 2);
  const iso = (v?: string) => {
    if (!v) return;
    const d = new Date(
      v.includes("/")
        ? v
            .split("/")
            .reverse()
            .map((x) => x.padStart(2, "0"))
            .join("-")
        : v + " UTC",
    );
    if (!isNaN(+d)) return d.toISOString().slice(0, 10);
  };
  const totals = rows
    .filter((x) => /\btotal\b/i.test(x))
    .map((x) =>
      x.match(
        /([\d,]+(?:\.\d+)?)\s*(litres?|liters?|L|kg|kWh|tonnes?|m3|m³|t)?$/i,
      ),
    )
    .filter(Boolean);
  const match = totals.length === 1 ? totals[0] : null;
  const unit = match?.[2]?.toLowerCase();
  const score = confidence === 1 ? 0.98 : Math.min(0.94, confidence);
  const dateLine = rows.find(
    (x) => dates && x.includes(dates[0]) && x.includes(dates[1]),
  );
  const totalLine = rows.find((x) => match && x.includes(match[0]));
  const scores: Record<string, number> = {};
  if (dateLine) scores.start = scores.end = lines[dateLine] ?? score;
  if (totalLine) scores.litres = lines[totalLine] ?? score;
  for (const k of Object.keys(matches)) scores[k] = score;
  return {
    ...matches,
    scores,
    sourceText: {
      ...(dates ? { start: dates[0], end: dates[1] } : {}),
      ...(match ? { litres: match[1] } : {}),
    },
    snippets: rows.filter((x) => x === dateLine || x === totalLine),
    start: iso(dates?.[0]),
    end: iso(dates?.[1]),
    litres: match ? Number(match[1].replaceAll(",", "")) : undefined,
    unit: unit?.startsWith("l")
      ? "L"
      : unit?.startsWith("t")
        ? "t"
        : unit?.startsWith("m")
          ? "m³"
          : unit,
    score,
  };
}
export function needsCheck(root: Job) {
  const fields = [
    "start",
    "end",
    "litres",
    "number",
    "supplier",
    "site",
  ] as const;
  return fuels(root).flatMap((part) =>
    part.files.flatMap((file) => {
      const read = file.reading;
      if (!read) return [];
      return fields
        .filter((k) => {
          const score = read.scores?.[k] ?? read.score;
          return read[k] !== undefined && score >= 0.8 && score < 0.95;
        })
        .map((k) => ({
          id: file.id + "." + k,
          key: k,
          file: file.id,
          number: file.number,
          field:
            k === "litres"
              ? "Quantity (" + (part.unit || "L") + ")"
              : k === "start"
                ? "Period starts"
                : k === "end"
                  ? "Period ends"
                  : k,
          detected: read[k],
          submitted: file[k],
          score: read.scores?.[k] ?? read.score,
        }));
    }),
  );
}

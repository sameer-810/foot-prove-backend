import {
  combined,
  fuels,
  ledger,
  num,
  type FileRow,
  type Job,
  type Row,
} from "./ledger";

export const readingFields = [
  "litres",
  "start",
  "end",
  "number",
  "supplier",
  "site",
] as const;
export type ReadingField = (typeof readingFields)[number];
export const fieldNames: Record<ReadingField, string> = {
  litres: "Total quantity",
  start: "Period starts",
  end: "Period ends",
  number: "Statement reference",
  supplier: "Supplier",
  site: "Site",
};
export function fieldScore(read: FileRow["reading"], key: ReadingField) {
  return read?.[key] === undefined
    ? undefined
    : (read.scores?.[key] ?? read.score);
}
export function suggestedValue(read: FileRow["reading"], key: ReadingField) {
  return (fieldScore(read, key) ?? 0) >= 0.8 ? read?.[key] : undefined;
}
export function fieldAction(read: FileRow["reading"], key: ReadingField) {
  const score = fieldScore(read, key);
  return score === undefined || score < 0.8
    ? "Type it in"
    : score < 0.95
      ? "Reviewer will check"
      : "Confirm";
}
const reference = (f: FileRow) =>
  String(f.number || f.draft?.number || f.reading?.number || "")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
export function possibleDuplicates(j: Job) {
  const pairs: { a: FileRow; b: FileRow; reason: string }[] = [];
  for (let i = 0; i < j.files.length; i++)
    for (const b of j.files.slice(i + 1)) {
      const a = j.files[i];
      if (
        j.reconciliation?.some(
          (r) =>
            r.decision === "distinct" &&
            r.files.includes(a.id) &&
            r.files.includes(b.id),
        )
      )
        continue;
      const value = (f: FileRow, k: "start" | "end" | "litres") =>
        f[k] ?? f.draft?.[k] ?? f.reading?.[k];
      const sameValues = ["start", "end", "litres"] as const;
      const reason =
        a.hash && a.hash === b.hash
          ? "Same file contents"
          : reference(a) && reference(a) === reference(b)
            ? "Same or similar statement reference"
            : sameValues.every(
                  (k) =>
                    value(a, k) !== undefined &&
                    String(value(a, k)) === String(value(b, k)),
                )
              ? "Same dates and quantity"
              : "";
      if (reason) pairs.push({ a, b, reason });
    }
  return pairs;
}
export type Difference = {
  label: string;
  before: string;
  after: string;
  change: string;
};
export function possibleOverlaps(j: Job) {
  const spans = j.files.flatMap((f) => {
    const start = f.start || f.draft?.start || f.reading?.start,
      end = f.end || f.draft?.end || f.reading?.end;
    return start && end && start <= end
      ? [
          {
            file: f,
            start: start < j.start ? j.start : start,
            end: end > j.end ? j.end : end,
          },
        ]
      : [];
  });
  return spans.flatMap((a, i) =>
    spans
      .slice(i + 1)
      .filter((b) => a.start <= b.end && b.start <= a.end)
      .map((b) => ({
        a: a.file,
        b: b.file,
        start: a.start > b.start ? a.start : b.start,
        end: a.end < b.end ? a.end : b.end,
      })),
  );
}
export function differences(before: Job, after: Job): Difference[] {
  const rows: Difference[] = [];
  const add = (label: string, a: number, b: number, unit: string) =>
    rows.push({
      label,
      before: num(a) + " " + unit,
      after: num(b) + " " + unit,
      change: (b - a > 0 ? "+" : "") + num(b - a) + " " + unit,
    });
  const parts = fuels(before),
    next = fuels(after);
  for (const part of parts) {
    const current = next.find(
      (p) => p.fuel === part.fuel && p.unit === part.unit,
    );
    const old = ledger(part),
      now = current ? ledger(current) : null,
      unit = part.unit || "L",
      name = part.fuel || "Fuel";
    // Match statement periods (not copied IDs), so reused/correction copies compare correctly.
    for (const s of old.spans) {
      const n = now?.spans.find((n) => n.start === s.start && n.end === s.end);
      const a = s.file
        ? s.file.counted!
        : old.missing
          ? (old.estimate * s.days) / old.missing
          : 0;
      const b = n
        ? n.file
          ? n.file.counted!
          : now!.missing
            ? (now!.estimate * n.days) / now!.missing
            : 0
        : 0;
      if (
        !n ||
        a !== b ||
        !!s.file !== !!n.file ||
        s.file?.hash !== n.file?.hash
      ) {
        rows.push({
          label: name + " · " + s.start + " – " + s.end,
          before:
            num(a) + " " + unit + " · " + (s.file ? s.file.number : "Estimate"),
          after: n
            ? num(b) +
              " " +
              unit +
              " · " +
              (n.file ? n.file.number : "Estimate")
            : "Period changed; see ledger",
          change: n
            ? (b - a > 0 ? "+" : "") + num(b - a) + " " + unit
            : "Changed",
        });
      }
    }
    for (const n of now?.spans || [])
      if (!old.spans.some((s) => s.start === n.start && s.end === n.end))
        rows.push({
          label: name + " · " + n.start + " – " + n.end,
          before: "No matching period",
          after: n.file
            ? num(n.file.counted!) + " " + unit + " · " + n.file.number
            : "Estimate",
          change: "Added / period changed",
        });
    add(name + " · estimated days", old.missing, now?.missing || 0, "days");
    add(name + " used", old.total, now?.total || 0, unit);
  }
  for (const p of next)
    if (!parts.some((o) => o.fuel === p.fuel && o.unit === p.unit))
      add((p.fuel || "Fuel") + " used", 0, ledger(p).total, p.unit || "L");
  const tonnes = (j: Job) => Number(combined(j).tonnes);
  add("Total emissions", tonnes(before), tonnes(after), "t CO₂e");
  return rows;
}
export function dependsOn(
  row: Row,
  id: string,
  jobs: Row[],
  seen = new Set<string>(),
): boolean {
  if (seen.has(row.id)) return false;
  seen.add(row.id);
  return fuels(row.data).some(
    (p) =>
      p.reused === id ||
      (!!p.reused &&
        jobs.some((r) => r.id === p.reused && dependsOn(r, id, jobs, seen))),
  );
}

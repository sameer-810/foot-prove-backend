import { fuelOnly, scopeOf, type Scope } from "./scopes";
export type FileRow = {
  sourceTier?: "supplier" | "verified" | "internal";
  conversion?: { unit: string; litres: number; counted: number; ratio: number };
  distinction?: string;
  draft?: Record<string, string>;
  reading?: {
    start?: string;
    end?: string;
    litres?: number;
    unit?: string;
    score: number;
    supplier?: string;
    site?: string;
    number?: string;
    snippets?: string[];
    scores?: Record<string, number>;
    sourceText?: Record<string, string>;
  };
  id: string;
  masked?: boolean;
  hash: string;
  type: string;
  supplier: string;
  site: string;
  number?: string;
  start?: string;
  end?: string;
  litres?: number;
  counted?: number;
};
export type Job = {
  issues?: {
    figure?: number;
    file?: string;
    field?: string;
    suggested?: string;
    comment: string;
    run?: number;
    by: string;
    created: string;
    response?: string;
    resolved?: string;
  }[];
  reconciliation?: {
    files: string[];
    decision: "distinct" | "aside";
    reason: string;
    actor: string;
    created: string;
  }[];
  reusePermissions?: {
    source: string;
    email: string;
    actor: string;
    created: string;
  }[];
  signoffs?: { figure: number; name: string; created: string }[];
  // Who signed the report off for release: a director (Approver) or the Owner.
  director?: { name: string; title: string; created: string };
  assignee?: string;
  instructions?: string;
  formats?: string[];
  sources?: string[];
  org?: string;
  logo?: string;
  ownerName?: string;
  site?: string;
  reviewer?: string;
  allowReuse?: boolean;
  previous?: string;
  series?: string;
  releaseNo?: number;
  correction?: string;
  reused?: string;
  rejected?: string[];
  reportId?: string;

  attachment?: { id: string; type: string; ext: string; masked?: boolean };
  streams?: Job[];
  buyer: string;
  email: string;
  start: string;
  end: string;
  due: string;
  questions: string[];
  files: FileRow[];
  reason?: string;
  answer?: string;
  extra?: string[];
  comment?: string;
  unit?: string;
  fuel?: string;
  factorId?: string;
  factor: number;
  factorName: string;
  run?: number;
  prepared?: string;
  preparedName?: string;
  approved?: string;
  by?: string;
  released?: string;
  share?: boolean;
  message?: string;
};
export type Row = { id: string; version: number; stage: string; data: Job };
export function day(s: string) {
  const d = new Date(s + "T00:00:00Z");
  if (
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    isNaN(+d) ||
    d.toISOString().slice(0, 10) !== s
  )
    throw Error("Enter valid dates.");
  return +d / 86400000;
}
export const iso = (n: number) =>
  new Date(n * 86400000).toISOString().slice(0, 10);
export const date = (s: string) =>
  new Date(s)
    .toLocaleDateString("en-GB", {
      timeZone: "UTC",
      day: "numeric",
      month: "short",
      year: "numeric",
    })
    .replace("Sept", "Sep");
export const num = (n: number) =>
  n.toLocaleString("en-GB", { maximumFractionDigits: 3 });
export function ledger(j: Job) {
  const first = day(j.start),
    last = day(j.end),
    days = last - first + 1;
  if (days < 1 || days > 366)
    throw Error("Choose a reporting period of 1 to 366 days.");
  const spans: { start: string; end: string; days: number; file?: FileRow }[] =
    [];
  let cursor = first,
    missing = 0,
    milli = 0;
  function gap(end: number) {
    if (cursor <= end) {
      const length = end - cursor + 1;
      missing += length;
      spans.push({ start: iso(cursor), end: iso(end), days: length });
    }
  }
  for (const f of j.files
    .filter((x) => x.number)
    .sort((a, b) => a.start!.localeCompare(b.start!))) {
    const a = Math.max(first, day(f.start!)),
      b = Math.min(last, day(f.end!));
    if (a > b)
      throw Error(
        "The statement must cover dates inside this reporting period.",
      );
    if (a < cursor)
      throw Error("These dates overlap another statement. Check both periods.");
    gap(a - 1);
    spans.push({ start: iso(a), end: iso(b), days: b - a + 1, file: f });
    milli += Math.round(f.counted! * 1000);
    cursor = b + 1;
  }
  gap(last);
  const covered = days - missing,
    litres = milli / 1000;
  const projected = covered
    ? j.factorId
      ? Math.round((milli * missing) / covered) / 1000
      : Math.round((milli * missing) / (1000 * covered))
    : 0;
  const estimate = j.reason ? projected : 0,
    total = (milli + estimate * 1000) / 1000;
  const tonnes = (n: number) => {
    if (j.factorId)
      return ((n * j.factor) / 1000).toLocaleString("en-GB", {
        maximumFractionDigits: 9,
        minimumFractionDigits: 1,
        useGrouping: false,
      });
    return (Math.round((n * j.factor) / 100) / 10).toFixed(1);
  };
  const pct = total ? ((estimate * 100) / total).toFixed(1) : "0.0";
  return {
    days,
    spans,
    missing,
    covered,
    litres,
    projected,
    estimate,
    total,
    tonnes,
    pct,
    ready:
      !!covered && j.files.every((f) => f.number) && (!missing || !!j.reason),
  };
}
export const fuels = (j: Job) => [j, ...(j.streams || [])];
export const complete = (j: Job) => fuels(j).every((f) => ledger(f).ready);
export function combined(j: Job) {
  const parts = fuels(j).map((x) => ({ x, l: ledger(x) }));
  const total = parts.reduce((n, { x, l }) => n + l.total * x.factor, 0);
  const estimate = parts.reduce((n, { x, l }) => n + l.estimate * x.factor, 0);
  // Tonnes per scope and per reporting category, added line by line.
  const scopes = { 1: 0, 2: 0, 3: 0 } as Record<Scope, number>;
  const categories: Record<string, number> = {};
  for (const { x, l } of parts) {
    const { scope, category } = scopeOf(x.fuel);
    const t = (l.total * x.factor) / 1000;
    scopes[scope] += t;
    categories[category] = (categories[category] || 0) + t;
  }
  return {
    scopes,
    categories,
    tonnes:
      parts.length === 1
        ? parts[0].l.tonnes(parts[0].l.total)
        : (total / 1000).toLocaleString("en-GB", {
            minimumFractionDigits: 1,
            maximumFractionDigits: 9,
            useGrouping: false,
          }),
    pct: total ? ((estimate / total) * 100).toFixed(1) : "0.0",
    quantities: parts
      // The demo request has no named fuel or unit.
      .map(
        ({ x, l }) =>
          (x.fuel || "Fuel") + " · " + num(l.total) + " " + (x.unit || "L"),
      )
      .join(" / "),
  };
}
export function answers(j: Job) {
  if (j.streams?.length) {
    const a = combined(j);
    return [
      date(j.start) + " – " + date(j.end),
      a.quantities,
      a.tonnes + " t CO₂e",
      a.pct + "% of emissions",
      j.answer,
      ...(j.extra || []),
    ];
  }
  const l = ledger(j);
  return [
    date(j.start) + " – " + date(j.end),
    num(l.total) + " " + (j.unit || "L"),
    l.tonnes(l.total) + " t CO₂e",
    l.pct + "%",
    j.answer,
    ...(j.extra || []),
  ];
}
export const questions = [
  "Reporting period",
  "Fuel used",
  "Fuel emissions",
  "Share that is estimated",
  "How was missing data handled?",
];
// Requests that start with electricity, travel, waste or another non-fuel
// activity ask the same five questions in general words.
export const questionsFor = (activity?: string) =>
  !activity || fuelOnly([activity])
    ? questions
    : [
        "Reporting period",
        "Activity data",
        "Emissions",
        "Share that is estimated",
        "How was missing data handled?",
      ];
export const tonnesText = (t: number) =>
  t.toLocaleString("en-GB", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 3,
    useGrouping: false,
  });

export function reuseMatch(source: Row, target: Job, part: Job) {
  const src = source.data;
  if (
    !target.allowReuse ||
    !target.site ||
    source.stage !== "Released" ||
    source.id === target.previous ||
    target.rejected?.includes(source.id)
  )
    return;
  const found = fuels(src).find(
    (p) =>
      p.fuel === part.fuel &&
      unitRatio(p.unit, part.unit) !== undefined &&
      Math.abs(p.factor - part.factor * unitRatio(p.unit, part.unit)!) < 1e-9 &&
      p.files.length &&
      p.files.every((f) => f.site === target.site),
  );
  if (!found) return;
  const overlap =
    Math.min(day(src.end), day(target.end)) -
    Math.max(day(src.start), day(target.start)) +
    1;
  if (overlap < 1) return;
  const exact = src.start === target.start && src.end === target.end;
  const age = Math.max(0, (Date.now() - Date.parse(src.released!)) / 86400000);
  const period =
    overlap /
    Math.max(
      day(src.end) - day(src.start) + 1,
      day(target.end) - day(target.start) + 1,
    );
  const quality = Math.min(
    ...found.files.map((f) =>
      f.sourceTier === "verified" ? 1 : f.sourceTier === "internal" ? 0.4 : 0.8,
    ),
  );
  const freshness = age < 365 ? 1 : age < 730 ? 0.8 : 0.4;
  const score = 0.4 + 0.3 * period + 0.2 * quality + 0.1 * freshness;
  const ratio = unitRatio(found.unit, part.unit)!;
  const files = found.files
    .filter(
      (f) =>
        exact ||
        (f.start! >= part.start &&
          f.end! <= part.end &&
          f.counted === f.litres),
    )
    .map((f) =>
      ratio === 1
        ? f
        : {
            ...f,
            litres: f.litres! * ratio,
            counted: f.counted! * ratio,
            conversion: {
              unit: found.unit!,
              litres: f.litres!,
              counted: f.counted!,
              ratio,
            },
          },
    );
  if (!files.length) return;
  // The ledger stores thousandths. Never silently round a converted source away.
  if (
    files.some((f) =>
      [f.litres!, f.counted!].some(
        (n) => Math.abs(n * 1000 - Math.round(n * 1000)) > 1e-7,
      ),
    )
  )
    return;
  return {
    files,
    reason: exact ? found.reason : undefined,
    period,
    quality,
    freshness,
    score,
    exact,
    ratio,
    recommendation: reuseRecommendation(score, exact),
  };
}

export function unitRatio(from?: string, to?: string) {
  if (from === to) return 1;
  if (from === "t" && to === "kg") return 1000;
  if (from === "kg" && to === "t") return 0.001;
}
export function reuseRecommendation(score: number, exact = true) {
  return score < 0.5
    ? "Ask for new evidence"
    : score >= 0.85 && exact
      ? "Reuse"
      : "Reuse with changes";
}

export function provenance(j: Job, i: number) {
  const ref = j.sources?.[i - 5];
  const files = fuels(j).flatMap((p) => p.files);
  if (i >= 5)
    return ref
      ? "Statement " +
          (files.find((x) => x.id === ref)?.number || "unavailable")
      : "Preparer declaration";
  if (!i) return "Buyer request · reporting dates";
  return (
    [
      "",
      "Counted quantities plus estimates",
      "Reported quantity × factor ÷ 1,000",
      "Estimated share of total",
      "Gap declaration and coverage ledger",
    ][i] +
    " · " +
    files.map((x) => x.number).join(", ")
  );
}

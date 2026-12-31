import { fuels, ledger, day, type Job, type Row, type FileRow } from "./ledger";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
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
export async function duplicateFiles(
  db: PoolClient,
  from: string,
  to: string,
  files: { id: string }[],
) {
  for (const file of files) {
    if (/^sample-\d+$/.test(file.id)) continue;
    const id = randomUUID();
    const copy = await db.query(
      "insert into fp2.files(job,id,content) select $1,$2,content from fp2.files where job=$3 and id=$4",
      [to, id, from, file.id],
    );
    if (!copy.rowCount) throw new RangeError("Source unavailable.");
    file.id = id;
  }
}
export async function correction(db: PoolClient, source: Row, reason: string) {
  const data = structuredClone(source.data);
  if (!reason || source.stage !== "Released")
    throw new RangeError("Choose a released report and describe the change.");
  data.previous = source.id;
  data.series = data.series || source.id;
  data.releaseNo = (data.releaseNo || 1) + 1;
  data.correction = reason;
  for (const key of [
    "issues",
    "signoffs",
    "director",
    "sources",
    "approved",
    "by",
    "released",
    "message",
    "share",
    "run",
    "answer",
    "extra",
    "comment",
    "prepared",
    "reportId",
  ] as const)
    delete data[key];
  const id = randomUUID();
  data.reportId = id;
  await db.query(
    "insert into fp2.jobs(id,company,data) values($1,fp2.org(),$2)",
    [id, data],
  );
  const files: { id: string }[] = fuels(data).flatMap((x) => x.files);
  if (data.attachment) files.push(data.attachment);
  await duplicateFiles(db, source.id, id, files);
  await db.query(
    "update fp2.jobs set data=$1::jsonb||jsonb_build_object('prepared',fp2.actor()),version=version+1 where id=$2",
    [data, id],
  );
  return id;
}

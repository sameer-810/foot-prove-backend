import test from "node:test";
import assert from "node:assert/strict";
import { samples } from "../lib/sample";
import { questions, reuseMatch, type Job, type Row } from "../lib/ledger";
import { reportCsv, reportPdf } from "../lib/documents";
import { extract, needsCheck } from "../lib/evidence";
import { PDFDocument } from "pdf-lib";

const data: Job = {
  buyer: "Harbour",
  email: "test@example.org",
  start: "2026-04-01",
  end: "2027-03-31",
  due: "2027-05-31",
  questions,
  factorName: "Diesel demo",
  factor: 2.5,
  files: samples,
  reason: "Missing July",
  answer: "Estimated",
  run: 6,
  by: "Sam Reid",
  approved: "2027-05-01",
  released: "2027-05-02",
  unit: "L",
  site: "Head office",
  allowReuse: true,
};
const source: Row = { id: "src", data, stage: "Released", version: 7 };
test("Reuse requires release, matching site, authorisation, factor and unit", () => {
  assert.equal(reuseMatch(source, data, data)?.files.length, 12);
  assert.equal(reuseMatch(source, data, data)?.reason, "Missing July");
  for (const change of [
    { allowReuse: false },
    { site: "Depot" },
    { factor: 9 },
    { unit: "kg" },
    { rejected: ["src"] },
  ]) {
    const dest = { ...data, ...change };
    assert.equal(reuseMatch(source, dest, dest), undefined);
  }
  assert.equal(
    reuseMatch({ ...source, stage: "Draft" }, data, data),
    undefined,
  );
  const shorter = { ...data, start: "2026-06-01" };
  const adjusted = reuseMatch(source, shorter, shorter)!;
  assert(!adjusted.exact);
  assert(!adjusted.reason);
  assert(
    adjusted.files.every(
      (x) => x.start! >= shorter.start && x.end! <= shorter.end,
    ),
  );
});
test("Low confidence stays manual and uncertain readings require separate decisions", () => {
  const lines = ["15 Jul 2026 14 Aug 2026", "total diesel 4,300 L"];
  for (const [score, n] of [
    [0.79, 0],
    [0.8, 3],
    [0.92, 3],
    [1, 0],
  ]) {
    const reading = extract(lines, score);
    assert.equal(reading?.litres, 4300);
    assert.equal(
      needsCheck({ ...data, files: [{ ...samples[0], reading }] }).length,
      n,
    );
  }
  assert.equal(extract([...lines, "total diesel 700 L"], 1)?.litres, undefined);
});
test("The demo report is three pages and the export identifies the chosen release", async () => {
  const pdf = await PDFDocument.load(await reportPdf(data));
  assert.equal(pdf.getPageCount(), 3);
  const csv = reportCsv({ ...data, releaseNo: 2, reportId: "my-release" });
  assert.match(csv, /"2","my-release","Released"/);
  assert.match(csv, /52788/);
});

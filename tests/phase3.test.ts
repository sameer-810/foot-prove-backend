import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { extract, needsCheck } from "../lib/evidence";
import {
  differences,
  fieldAction,
  suggestedValue,
  possibleDuplicates,
  dependsOn,
} from "../lib/phase3";
import {
  questions,
  reuseMatch,
  reuseRecommendation,
  type Job,
  type Row,
} from "../lib/ledger";
import { samples } from "../lib/sample";
import { highlightPdf } from "../lib/highlight";
const job: Job = {
  buyer: "Buyer",
  email: "buyer@example.test",
  start: "2026-04-01",
  end: "2027-03-31",
  due: "2027-05-31",
  questions,
  files: structuredClone(samples),
  factor: 2.5,
  factorName: "Demo",
  unit: "L",
  site: "Head office",
  allowReuse: true,
  reason: "Missing July",
  released: "2026-12-01",
};
test("Low-confidence field is manual even when the document has high confidence", () => {
  const read = extract(
    ["2026-04-01 to 2027-03-31", "total 4300 L"],
    1,
    {},
    { "total 4300 L": 0.55 },
  );
  assert.equal(suggestedValue(read, "litres"), undefined);
  assert.equal(fieldAction(read, "litres"), "Type it in");
  assert.equal(suggestedValue(read, "start"), "2026-04-01");
  for (const [score, action] of [
    [0.79, "Type it in"],
    [0.8, "Reviewer will check"],
    [0.949, "Reviewer will check"],
    [0.95, "Confirm"],
  ] as const) {
    read!.scores!.litres = score;
    assert.equal(fieldAction(read, "litres"), action);
    assert.equal(
      needsCheck({ ...job, files: [{ ...job.files[0], reading: read }] })
        .length,
      score >= 0.8 && score < 0.95 ? 1 : 0,
    );
  }
});
test("Reuse bands include both boundaries and require changes for partial periods", () => {
  for (const [score, expected] of [
    [0.49, "Ask for new evidence"],
    [0.5, "Reuse with changes"],
    [0.84, "Reuse with changes"],
    [0.85, "Reuse"],
  ] as const)
    assert.equal(reuseRecommendation(score), expected);
  assert.equal(reuseRecommendation(0.95, false), "Reuse with changes");
});
test("Reuse supports exact mass conversion without changing raw readings or losing precision", () => {
  const source: Row = {
    id: "source",
    stage: "Released",
    version: 1,
    data: {
      ...job,
      unit: "t",
      factor: 100,
      fuel: "Fuel",
      files: [{ ...job.files[1], litres: 2, counted: 2 }],
    },
  };
  const dest = { ...source.data, unit: "kg", factor: 0.1 };
  const match = reuseMatch(source, dest, dest)!;
  assert.equal(match.files[0].counted, 2000);
  assert.equal(match.ratio, 1000);
  assert.equal(source.data.files[0].counted, 2);
  assert.equal(
    reuseMatch(source, { ...dest, allowReuse: false }, dest),
    undefined,
  );
  assert.equal(reuseMatch(source, dest, { ...dest, factor: 9 }), undefined);
  const tiny = {
    ...source,
    data: {
      ...source.data,
      unit: "kg",
      factor: 0.1,
      files: [{ ...job.files[1], litres: 0.1, counted: 0.1 }],
    },
  };
  assert.equal(reuseMatch(tiny, source.data, source.data), undefined);
});
test("Source quality is source tier, independent of gap coverage", () => {
  const source: Row = { id: "s", version: 1, stage: "Released", data: job };
  assert.equal(reuseMatch(source, job, job)?.quality, 0.8);
  source.data = {
    ...job,
    files: job.files.map((f) => ({ ...f, sourceTier: "internal" })),
  };
  assert.equal(reuseMatch(source, job, job)?.quality, 0.4);
});
test("Possible duplicates compare extracted values and keep an auditable distinct decision", () => {
  const a = {
    ...job.files[0],
    id: "a",
    number: undefined,
    hash: "a",
    start: undefined,
    end: undefined,
    litres: undefined,
    reading: extract(["2026-04-01 to 2026-04-30", "total 100 L"], 1),
  };
  const b = { ...a, id: "b", hash: "b" };
  const j = { ...job, files: [a, b] };
  assert.equal(possibleDuplicates(j).length, 1);
  assert.equal(
    possibleDuplicates({
      ...j,
      reconciliation: [
        {
          files: ["a", "b"],
          decision: "distinct",
          reason: "Different sites; investigate dates",
          actor: "tester",
          created: "now",
        },
      ],
    }).length,
    0,
  );
});
test("Correction identifies estimate replacement and displayed release deltas", () => {
  const next = {
    ...job,
    files: [
      ...job.files,
      {
        id: "new",
        hash: "new",
        number: "MF-2026-07",
        supplier: "Supplier",
        site: "Head office",
        type: "application/pdf",
        start: "2026-07-15",
        end: "2026-08-14",
        litres: 4300,
        counted: 4300,
      },
    ],
  };
  const rows = differences(job, next);
  assert(
    rows.some((r) => r.change === "-183 L" && r.before.includes("Estimate")),
  );
  assert(rows.some((r) => r.change === "-31 days"));
  assert.equal(
    rows.find((r) => r.label === "Total emissions")?.change,
    "-0.5 t CO₂e",
  );
  assert.equal(
    differences(job, {
      ...job,
      files: job.files.map((f) => ({ ...f, id: "copied-" + f.id })),
    }).filter(
      (r) =>
        r.change !== "0 days" && r.change !== "0 L" && r.change !== "0 t CO₂e",
    ).length,
    0,
  );
});
test("Affected work follows transitive reuse without looping", () => {
  const a = {
    id: "a",
    data: { ...job, reused: "source" },
    version: 1,
    stage: "Released",
  };
  const b = {
    id: "b",
    data: { ...job, reused: "a" },
    version: 1,
    stage: "Draft",
  };
  assert(dependsOn(b, "source", [a, b]));
  assert(!dependsOn(b, "unrelated", [a, b]));
});
test("Source highlighting adds an overlay only to a retained matching region", async () => {
  const pdf = await PDFDocument.create(),
    font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText("Total 4,300 L", { x: 40, y: 650, font, size: 12 });
  const original = Buffer.from(await pdf.save());
  const highlighted = await highlightPdf(original, "4,300");
  assert.notDeepEqual(highlighted, original);
  assert.equal((await PDFDocument.load(highlighted)).getPageCount(), 1);
  await assert.rejects(highlightPdf(original, "missing-region"));
});

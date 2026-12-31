import test from "node:test";
import assert from "node:assert/strict";
import { ledger, type Job } from "../lib/ledger";
import { samples } from "../lib/sample";
const job = {
  start: "2026-04-01",
  end: "2027-03-31",
  factor: 2.5,
  files: samples,
  reason: "Missing July",
} as Job;
test("Sample with clipped boundary lines", () => {
  const l = ledger(job);
  assert.deepEqual(
    [
      l.covered,
      l.missing,
      l.litres,
      l.estimate,
      l.total,
      l.tonnes(l.total),
      l.pct,
    ],
    [334, 31, 48305, 4483, 52788, "132.0", "8.5"],
  );
});
test("Statement 5 replaces estimate", () => {
  const l = ledger({
    ...job,
    files: [
      ...samples,
      { ...samples[0], start: "2026-07-15", end: "2026-08-14", counted: 4300 },
    ],
  });
  assert.deepEqual(
    [l.missing, l.total, l.tonnes(l.total)],
    [0, 52605, "131.5"],
  );
});
test("Overlaps rejected", () =>
  assert.throws(
    () => ledger({ ...job, files: [...samples, samples[0]] }),
    /overlap/,
  ));
test("No silent estimate", () =>
  assert.equal(ledger({ ...job, reason: "" }).ready, false));

import factors from "../lib/factors.json";
import { answers } from "../lib/ledger";
test("Gas volume and gross energy use different factors and preserve the unit", () => {
  for (const [unit, expected] of [
    ["m³", "2.02633"],
    ["kWh (gross)", "0.18231"],
  ]) {
    const f = factors.find(
      (r) => r.year === 2026 && r.fuel === "Natural gas" && r.unit === unit,
    )!;
    const gas = {
      ...job,
      unit,
      factorId: f.id,
      factor: f.kg,
      files: [{ ...samples[0], start: job.start, end: job.end, counted: 1000 }],
    };
    assert.equal(answers(gas)[1], "1,000 " + unit);
    assert.equal(answers(gas)[2], expected + " t CO₂e");
  }
});
test("Catalogue has matching annual units, positive rates and unique identifiers", () => {
  assert.equal(new Set(factors.map((r) => r.id)).size, factors.length);
  for (const f of factors) {
    assert.ok(f.kg > 0);
    assert.ok(
      factors.some(
        (r) => r.year !== f.year && r.fuel === f.fuel && r.unit === f.unit,
      ),
    );
  }
});

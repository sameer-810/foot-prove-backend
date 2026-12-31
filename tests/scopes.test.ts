import test from "node:test";
import assert from "node:assert/strict";
import factors from "../lib/factors.json";
import { combined, questionsFor, type Job } from "../lib/ledger";
import { evidenceName, ppn006, scopeOf } from "../lib/scopes";
import { csvRecords, parseCsv } from "../lib/csv";
import { footprint, missingCategories, planPdf } from "../lib/plan";

const rate = (fuel: string, unit: string) =>
  factors.find((r) => r.year === 2026 && r.fuel === fuel && r.unit === unit)!;
const part = (fuel: string, unit: string, quantity: number): Job => {
  const r = rate(fuel, unit);
  return {
    buyer: "Buyer",
    email: "buyer@example.com",
    start: "2026-04-01",
    end: "2027-03-31",
    due: "2027-04-30",
    questions: questionsFor(fuel),
    fuel,
    unit,
    factorId: r.id,
    factor: r.kg,
    factorName: "UK 2026 · " + fuel,
    files: [
      {
        id: fuel,
        hash: fuel,
        type: "text/csv",
        supplier: "Supplier",
        site: "Head office",
        number: "R-" + fuel,
        start: "2026-04-01",
        end: "2027-03-31",
        litres: quantity,
        counted: quantity,
      },
    ],
  };
};

test("Government rates for electricity, refrigerant, travel, freight and waste", () => {
  assert.equal(rate("Electricity (UK grid)", "kWh").kg, 0.13096);
  assert.equal(rate("Refrigerant top-up · R410A", "kg").kg, 1924);
  assert.equal(rate("Business travel · car (petrol)", "km").kg, 0.16152);
  assert.equal(rate("Deliveries to you · HGV average", "tonne km").kg, 0.10356);
  assert.equal(scopeOf("Electricity (UK grid)").scope, 2);
  assert.equal(scopeOf("Refrigerant top-up · R410A").scope, 1);
  assert.equal(scopeOf("Diesel (average biofuel blend)").scope, 1);
  assert.equal(scopeOf("Commuting · national rail").category, "Employee commuting");
  assert.equal(evidenceName("Electricity (UK grid)"), "Electricity bill");
  assert.equal(evidenceName(undefined), "Fuel statement");
  assert.equal(questionsFor("Electricity (UK grid)")[1], "Activity data");
  assert.equal(questionsFor("Diesel (average biofuel blend)")[1], "Fuel used");
});

test("Each line is quantity × factor ÷ 1,000, added per scope", () => {
  const root = part("Diesel (average biofuel blend)", "L", 10000);
  root.streams = [
    part("Electricity (UK grid)", "kWh", 50000),
    part("Business travel · car (petrol)", "km", 20000),
    part("Waste · mixed construction · recycled (open loop)", "t", 10),
  ];
  const c = combined(root);
  const diesel = (10000 * root.factor) / 1000;
  assert.ok(Math.abs(c.scopes[1] - diesel) < 1e-9);
  assert.ok(Math.abs(c.scopes[2] - (50000 * 0.13096) / 1000) < 1e-9);
  const travel = (20000 * 0.16152) / 1000;
  assert.ok(Math.abs(c.categories["Business travel"] - travel) < 1e-9);
  const f = footprint(root, "report");
  assert.deepEqual(missingCategories(f), [
    "Upstream transportation and distribution",
    "Employee commuting",
    "Downstream transportation and distribution",
  ]);
  assert.equal(ppn006.length, 5);
});

test("CSV rows are checked like typed entries", () => {
  const request = {
    unit: "kWh",
    start: "2026-04-01",
    end: "2027-03-31",
    site: "Head office",
    supplier: "Grid Co",
    taken: ["INV-9"],
  };
  const rows = parseCsv(
    'reference,start,end,quantity,in_period_quantity,unit,supplier,site\r\nINV-1,2026-04-01,2026-04-30,"1,250.5",,kWh,,\r\nINV-2,01/05/2026,31/05/2026,900,,,"Grid, Co",Head office\r\n',
  );
  const out = csvRecords(rows, request);
  assert.equal(out.length, 2);
  assert.equal(out[0].quantity, 1250.5);
  assert.equal(out[0].supplier, "Grid Co");
  assert.equal(out[1].start, "2026-05-01");
  assert.equal(out[1].supplier, "Grid, Co");
  const bad = (csv: string, message: RegExp) =>
    assert.throws(() => csvRecords(parseCsv(csv), request), message);
  const head = "reference,start,end,quantity\n";
  bad(head + "INV-9,2026-04-01,2026-04-30,1", /already recorded/);
  bad(head + "INV-3,2026-03-01,2026-04-30,1", /in_period_quantity/);
  bad(head + "INV-3,2026-04-30,2026-04-01,1", /after the end/);
  bad(head + "INV-3,2026-04-01,2026-04-30,1.2345", /three decimal/);
  bad(head + "INV-3,2026-04-01,2026-04-30,1\nINV 3,2026-05-01,2026-05-30,1", /Row 3/);
  bad("reference,start\nA,2026-04-01", /header must include/);
  bad(
    "reference,start,end,quantity,unit\nINV-3,2026-04-01,2026-04-30,1,L",
    /unit must be kWh/,
  );
});

test("Carbon Reduction Plan PDF", async () => {
  const root = part("Electricity (UK grid)", "kWh", 50000);
  const f = footprint(root, "report");
  const bytes = await planPdf({
    org: "Northbank Security",
    published: "2027-04-02T10:00:00.000Z",
    current: f,
    baseline: f,
    netZero: 2045,
    targets: "Cut Scope 1 and 2 by 42% by 2030.",
    completed: "LED lighting at the yard.",
    planned: "",
    exclusions: "No travel in this period.",
    missing: missingCategories(f),
    signer: { name: "Dana Director", title: "Director" },
  });
  assert.equal(Buffer.from(bytes.subarray(0, 5)).toString(), "%PDF-");
});

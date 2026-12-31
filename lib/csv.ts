// CSV data entry: one row per bill, statement or record, checked with the same
// rules as typing the values by hand.
import { day } from "./ledger";

export const csvColumns = [
  "reference",
  "start",
  "end",
  "quantity",
  "in_period_quantity",
  "unit",
  "supplier",
  "site",
] as const;

export const csvTemplate =
  csvColumns.join(",") +
  "\r\nINV-1001,2026-04-01,2026-04-30,1250.5,,,Example Energy Ltd,Head office\r\n";

// RFC 4180: quoted fields may hold commas, quotes ("") and line breaks.
export function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (quoted) throw new RangeError("The CSV has an unclosed quote.");
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim()));
}

// Accepts 2026-04-01 or 01/04/2026 (UK day first).
function isoDate(value: string) {
  const v = value.trim();
  const uk = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const out = uk
    ? uk[3] + "-" + uk[2].padStart(2, "0") + "-" + uk[1].padStart(2, "0")
    : v;
  day(out);
  return out;
}

const quote = (v: string) =>
  /[",\r\n]/.test(v) ? '"' + v.replaceAll('"', '""') + '"' : v;
const compact = (v: string) => v.replace(/[^a-z0-9]/gi, "").toLowerCase();

export function csvRecords(
  rows: string[][],
  request: {
    unit: string;
    start: string;
    end: string;
    site: string;
    supplier: string;
    taken: string[];
  },
) {
  if (rows.length < 2)
    throw new RangeError("Add a header row and at least one record.");
  if (rows.length > 501) throw new RangeError("Upload up to 500 rows at once.");
  const head = rows[0].map((h) =>
    h.trim().toLowerCase().replace(/[\s-]+/g, "_"),
  );
  for (const need of ["reference", "start", "end", "quantity"])
    if (!head.includes(need))
      throw new RangeError(
        "The header must include reference, start, end and quantity.",
      );
  const seen = request.taken.map(compact);
  return rows.slice(1).map((cells, i) => {
    const n = i + 2;
    const fail = (message: string): never => {
      throw new RangeError("Row " + n + ": " + message);
    };
    const get = (key: string) => (cells[head.indexOf(key)] ?? "").trim();
    let start = "",
      end = "";
    try {
      start = isoDate(get("start"));
      end = isoDate(get("end"));
    } catch {
      fail("enter dates as YYYY-MM-DD or DD/MM/YYYY.");
    }
    if (day(start) > day(end)) fail("the start date is after the end date.");
    const amount = (v: string) => {
      const clean = v.replaceAll(",", "");
      if (!/^\d{1,8}(\.\d{1,3})?$/.test(clean))
        fail("enter a quantity with up to three decimal places.");
      return Number(clean);
    };
    const quantity = amount(get("quantity"));
    if (!(quantity > 0)) fail("the quantity must be more than zero.");
    const crosses = start < request.start || end > request.end;
    const counted = get("in_period_quantity")
      ? amount(get("in_period_quantity"))
      : crosses
        ? fail(
            "these dates cross the reporting period. Add in_period_quantity.",
          )
        : quantity;
    if (counted > quantity)
      fail("in_period_quantity cannot be more than the quantity.");
    const unit = get("unit");
    if (unit && unit.toLowerCase() !== request.unit.toLowerCase())
      fail("the unit must be " + request.unit + " for this activity.");
    const number = get("reference").slice(0, 80);
    if (!number) fail("add the bill or statement reference.");
    if (seen.includes(compact(number)))
      fail("reference " + number + " is already recorded.");
    seen.push(compact(number));
    const supplier = (get("supplier") || request.supplier).slice(0, 140);
    if (!supplier) fail("add the supplier.");
    const site = get("site") || request.site;
    if (!site) fail("add the site.");
    if (request.site && site !== request.site)
      fail("use the request site, " + request.site + ".");
    const text =
      csvColumns.join(",") +
      "\r\n" +
      [
        number,
        start,
        end,
        String(quantity),
        String(counted),
        request.unit,
        supplier,
        site,
      ]
        .map(quote)
        .join(",") +
      "\r\n";
    return {
      row: n,
      number,
      start,
      end,
      quantity,
      counted,
      supplier,
      site,
      text,
    };
  });
}

// Carbon Reduction Plan (PPN 006): the figures come from released reports,
// the commitments and projects from the director who signs it off.
import { PDFDocument, StandardFonts, rgb, type PDFPage, type RGB } from "pdf-lib";
import { combined, date, fuels, tonnesText, type Job } from "./ledger";
import { ppn006, scopeOf } from "./scopes";
import { printable, wrap } from "./documents";

export type Footprint = {
  label: string;
  start?: string;
  end?: string;
  scopes: { 1: number; 2: number; 3: number };
  categories: Record<string, number>;
  activities: string[];
  report?: string;
};

export type Plan = {
  org: string;
  published: string;
  current: Footprint;
  baseline: Footprint;
  netZero: number;
  targets: string;
  completed: string;
  planned: string;
  exclusions: string;
  missing: string[];
  signer: { name: string; title: string };
};

// The footprint of one released report, line by line.
export function footprint(j: Job, report: string): Footprint {
  const { scopes, categories } = combined(j);
  return {
    label: j.buyer + ", " + date(j.start) + " to " + date(j.end),
    start: j.start,
    end: j.end,
    scopes,
    categories,
    activities: fuels(j).map((p) => p.fuel || "Diesel (demo)"),
    report,
  };
}

// The PPN 006 Scope 3 categories a footprint has no activity for.
export const missingCategories = (f: Footprint) =>
  ppn006.filter(
    (c) => !f.activities.some((a) => scopeOf(a).category === c),
  ) as string[];

const total = (f: Footprint) => f.scopes[1] + f.scopes[2] + f.scopes[3];

const ink = rgb(0.04, 0.15, 0.25),
  teal = rgb(0.05, 0.48, 0.45),
  grey = rgb(0.35, 0.44, 0.51),
  line = rgb(0.87, 0.9, 0.92),
  mint = rgb(0.92, 0.97, 0.96);

export async function planPdf(p: Plan) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const safe = printable(font);
  const left = 56,
    right = 539,
    width = right - left;
  let page!: PDFPage;
  let y = 0;
  const sheet = () => {
    page = pdf.addPage([595, 842]);
    y = 776;
  };
  const room = (h: number) => {
    if (y - h < 72) sheet();
  };
  const text = (
    v: string,
    x: number,
    at: number,
    size = 10,
    face = font,
    color: RGB = ink,
  ) => page.drawText(safe(v), { x, y: at, size, font: face, color });
  const end = (v: string, x: number, at: number, size = 10, face = font) =>
    text(v, x - face.widthOfTextAtSize(safe(v), size), at, size, face);
  const paragraph = (v: string, size = 10, color: RGB = ink) => {
    for (const block of v.split(/\r?\n/))
      for (const part of wrap(safe(block || " "), font, size, width)) {
        room(size + 6);
        text(part, left, y, size, font, color);
        y -= size + 6;
      }
  };
  const heading = (v: string) => {
    room(60);
    y -= 10;
    text(v, left, y, 14, bold, teal);
    y -= 24;
  };
  const rule = (at: number) =>
    page.drawLine({
      start: { x: left, y: at },
      end: { x: right, y: at },
      thickness: 0.8,
      color: line,
    });
  // Scope table: one row per scope, Scope 3 categories underneath.
  const table = (f: Footprint) => {
    room(40);
    text("Emissions", left, y, 9, font, grey);
    end("Total (tCO2e)", right, y, 9);
    rule(y - 8);
    y -= 24;
    const row = (label: string, value: number, indent = 0, face = font) => {
      room(22);
      text(label, left + indent, y, 10, face);
      end(tonnesText(value), right, y, 10, face);
      rule(y - 8);
      y -= 22;
    };
    row("Scope 1", f.scopes[1]);
    row("Scope 2", f.scopes[2]);
    row("Scope 3 (included sources)", f.scopes[3]);
    for (const [c, t] of Object.entries(f.categories))
      if (
        f.activities.some(
          (a) => scopeOf(a).scope === 3 && scopeOf(a).category === c,
        )
      )
        row(c, t, 14);
    row("Total emissions", total(f), 0, bold);
    y -= 6;
  };

  sheet();
  page.drawRectangle({ x: 0, y: 742, width: 595, height: 100, color: ink });
  text("Footprove    /    Carbon Reduction Plan", left, 806, 11, bold, rgb(0.5, 0.9, 0.8));
  text("Carbon Reduction Plan", left, 768, 24, bold, rgb(1, 1, 1));
  y = 712;
  text("Supplier name: " + p.org, left, y, 12, bold);
  y -= 18;
  text("Publication date: " + date(p.published), left, y, 10, font, grey);
  y -= 30;

  heading("Commitment to achieving Net Zero");
  paragraph(
    p.org +
      " is committed to achieving Net Zero emissions by " +
      p.netZero +
      ".",
  );

  heading("Baseline emissions footprint");
  paragraph(
    "Baseline emissions are a record of the greenhouse gases that have been produced in the past and were produced prior to the introduction of any strategies to reduce emissions. Baseline emissions are the reference point against which emissions reduction can be measured.",
    9,
    grey,
  );
  y -= 4;
  paragraph("Baseline year: " + p.baseline.label);
  y -= 6;
  table(p.baseline);

  heading("Current emissions reporting");
  paragraph("Reporting year: " + p.current.label);
  y -= 6;
  table(p.current);
  if (p.missing.length) {
    paragraph(
      "Scope 3 categories not included: " + p.missing.join(", ") + ".",
      10,
      grey,
    );
    if (p.exclusions) paragraph("Reason: " + p.exclusions, 10, grey);
  }

  heading("Emissions reduction targets");
  paragraph(
    "In order to continue our progress to achieving Net Zero, we have adopted the following carbon reduction targets.",
    9,
    grey,
  );
  y -= 4;
  paragraph(p.targets);
  const change = total(p.baseline)
    ? ((total(p.current) - total(p.baseline)) / total(p.baseline)) * 100
    : 0;
  if (total(p.baseline) && p.baseline.label !== p.current.label)
    paragraph(
      "Change from the baseline to the current reporting year: " +
        (change > 0 ? "+" : "") +
        change.toFixed(1) +
        "% (" +
        tonnesText(total(p.baseline)) +
        " to " +
        tonnesText(total(p.current)) +
        " tCO2e).",
      10,
      grey,
    );

  heading("Carbon reduction projects");
  text("Completed carbon reduction initiatives", left, y, 11, bold);
  y -= 18;
  paragraph(p.completed);
  if (p.planned) {
    y -= 8;
    room(30);
    text("Planned carbon reduction initiatives", left, y, 11, bold);
    y -= 18;
    paragraph(p.planned);
  }

  heading("Declaration and sign off");
  paragraph(
    "This Carbon Reduction Plan has been completed in accordance with PPN 006 and associated guidance and reporting standard for Carbon Reduction Plans.",
  );
  y -= 4;
  paragraph(
    "Emissions have been reported and recorded in accordance with the published reporting standard for Carbon Reduction Plans and the GHG Reporting Protocol corporate standard, and use the appropriate Government emission conversion factors for greenhouse gas company reporting.",
  );
  y -= 4;
  paragraph(
    "Scope 1 and Scope 2 emissions have been reported in accordance with SECR requirements, and the required subset of Scope 3 emissions have been reported in accordance with the published reporting standard for Carbon Reduction Plans and the Corporate Value Chain (Scope 3) Standard.",
  );
  y -= 4;
  paragraph(
    "This Carbon Reduction Plan has been reviewed and signed off by the board of directors (or equivalent management body).",
  );
  room(90);
  y -= 12;
  page.drawRectangle({ x: left, y: y - 52, width, height: 66, color: mint });
  text("Signed on behalf of the supplier", left + 12, y, 9, font, grey);
  text(p.signer.name, left + 12, y - 20, 12, bold);
  text(p.signer.title, left + 12, y - 36, 10);
  end(date(p.published), right - 12, y - 20, 10);
  y -= 76;
  paragraph(
    "Figures come from evidence-linked reports released in Footprove. This plan has not been independently verified or assured.",
    9,
    grey,
  );

  const pages = pdf.getPages();
  pages.forEach((sheetPage, i) => {
    page = sheetPage;
    rule(52);
    text("Carbon Reduction Plan, " + p.org, left, 36, 8, font, grey);
    end("Page " + (i + 1) + " of " + pages.length, right, 36, 8);
  });
  return new Uint8Array(await pdf.save());
}

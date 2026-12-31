import { provenance } from "./ledger";
import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
  type RGB,
} from "pdf-lib";
import {
  answers,
  combined,
  fuels,
  ledger,
  num,
  date,
  day,
  tonnesText,
  type Job,
  type FileRow,
} from "./ledger";
import {
  evidenceName,
  fuelOnly,
  scopeNames,
  scopeOf,
  type Scope,
} from "./scopes";

const ink = rgb(0.04, 0.15, 0.25),
  teal = rgb(0.05, 0.48, 0.45),
  grey = rgb(0.35, 0.44, 0.51),
  line = rgb(0.87, 0.9, 0.92),
  mint = rgb(0.8, 0.94, 0.92),
  amber = rgb(0.97, 0.87, 0.66),
  cream = rgb(0.99, 0.94, 0.82),
  dash = rgb(0.72, 0.47, 0.13),
  white = rgb(1, 1, 1);

// The built-in PDF fonts cannot draw every character.
export function printable(font: PDFFont) {
  const supported = new Set(font.getCharacterSet());
  return (s: string) =>
    Array.from(
      s.replaceAll("₂", "2").replaceAll("≈", "~").replace(/\s+/g, " "),
    )
      .map((c) => (supported.has(c.codePointAt(0)!) ? c : "?"))
      .join("");
}

export function wrap(
  text: string,
  font: PDFFont,
  size: number,
  width: number,
) {
  const out: string[] = [];
  let rest = text;
  do {
    let count = Math.min(140, rest.length);
    while (
      count > 1 &&
      font.widthOfTextAtSize(rest.slice(0, count), size) > width
    )
      count--;
    if (count < rest.length && rest.lastIndexOf(" ", count) > 0)
      count = rest.lastIndexOf(" ", count);
    out.push(rest.slice(0, count));
    rest = rest.slice(count).trimStart();
  } while (rest);
  return out;
}

// A plain document: invoices, masked copies and statement extracts.
export async function documentPdf(
  title: string,
  rows: string[],
  logo?: string,
) {
  const pdf = await PDFDocument.create();
  const mark = logo ? await pdf.embedPng(logo) : undefined;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const safe = printable(font);
  function sheet() {
    const page = pdf.addPage([595, 842]);
    page.drawRectangle({ x: 0, y: 730, width: 595, height: 112, color: ink });
    if (mark) page.drawImage(mark, { x: 483, y: 750, width: 64, height: 64 });
    page.drawText("Footprove    /    Evidence record", {
      x: 40,
      y: 801,
      size: 13,
      font: bold,
      color: rgb(0.5, 0.9, 0.8),
    });
    page.drawText(title, {
      x: 40,
      y: 756,
      size: 23,
      font: bold,
      color: white,
    });
    page.drawText("Footprove    /    " + pdf.getPageCount(), {
      x: 40,
      y: 24,
      size: 9,
      font,
      color: ink,
    });
    return page;
  }
  let page = sheet(),
    y = 698;
  for (const row of rows) {
    const heading = row.startsWith("#");
    const face = heading ? bold : font,
      size = heading ? 13 : 10.5;
    if (heading) y -= 10;
    for (const text of wrap(
      safe(row.slice(heading ? 1 : 0)),
      face,
      size,
      510,
    )) {
      if (y < (heading ? 98 : 54)) {
        page = sheet();
        y = 698;
      }
      page.drawText(text, {
        x: 40,
        y,
        font: face,
        size,
        color: heading ? teal : ink,
      });
      y -= heading ? 23 : 17;
    }
  }
  return new Uint8Array(await pdf.save());
}

// Construct a new copy using approved numeric fields only. No file bytes, names,
// user-entered references, annotations or metadata are embedded in the copy.
export function privacyCopy(part: Job, file: FileRow) {
  return documentPdf("Statement extract", [
    "#Approved quantities",
    part.fuel || "Diesel (demo)",
    file.start + " to " + file.end,
    "Full statement: " + file.litres + " " + (part.unit || "L"),
    "Counted: " + file.counted + " " + (part.unit || "L"),
    "#Privacy notice",
    "Only fuel, dates and quantities are shown. Original pages and identifiers are withheld.",
  ]);
}

const when = (value: string) =>
  date(value) +
  ", " +
  new Date(value).toLocaleTimeString("en-GB", {
    timeZone: "Europe/London",
    hour: "2-digit",
    minute: "2-digit",
  });

// The released report: the total and its year, then every statement, then the
// calculation and who approved it.
export async function reportPdf(j: Job) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = j.logo ? await pdf.embedPng(j.logo) : undefined;
  const safe = printable(font);
  const left = 56,
    right = 539,
    width = right - left;
  let page!: PDFPage;
  let y = 0;

  function sheet() {
    page = pdf.addPage([595, 842]);
    y = 776;
  }
  function room(height: number) {
    if (y - height < 72) sheet();
  }
  function text(
    value: string,
    x: number,
    at: number,
    size = 10,
    face = font,
    color: RGB = ink,
  ) {
    page.drawText(safe(value), { x, y: at, size, font: face, color });
  }
  function end(value: string, x: number, at: number, size = 10, face = font) {
    const shown = safe(value);
    text(shown, x - face.widthOfTextAtSize(shown, size), at, size, face);
  }
  function rule(at: number, color: RGB = line, thickness = 0.8) {
    page.drawLine({
      start: { x: left, y: at },
      end: { x: right, y: at },
      thickness,
      color,
    });
  }
  function paragraph(value: string, size = 10, color: RGB = ink) {
    for (const part of wrap(safe(value), font, size, width)) {
      room(size + 6);
      text(part, left, y, size, font, color);
      y -= size + 6;
    }
  }
  function heading(value: string) {
    room(60);
    y -= 8;
    // Long activity names wrap instead of running off the page.
    const lines = wrap(safe(value), bold, 14, width);
    lines.forEach((part, i) => {
      text(part, left, y, 14, bold);
      y -= i < lines.length - 1 ? 19 : 26;
    });
  }
  // Label on the left, value on the right. Long values wrap underneath.
  function fact(label: string, value: string) {
    const shown = safe(value);
    if (bold.widthOfTextAtSize(shown, 10) > width - 200) {
      room(36);
      text(label, left, y, 10, font, grey);
      y -= 16;
      paragraph(value);
      y += 6;
    } else {
      room(28);
      text(label, left, y, 10, font, grey);
      end(shown, right, y, 10, bold);
    }
    rule(y - 9);
    y -= 27;
  }
  // One block per statement, or per gap, sized by the days it covers.
  function timeline(part: Job) {
    room(58);
    const l = ledger(part);
    let x = left;
    l.spans.forEach((span, i) => {
      const w = (width * span.days) / l.days;
      page.drawRectangle({
        x,
        y: y - 24,
        width: Math.max(0.5, w - 2),
        height: 26,
        color: span.file ? teal : amber,
        borderColor: span.file ? undefined : dash,
        borderWidth: span.file ? 0 : 1,
        borderDashArray: span.file ? undefined : [3, 2],
      });
      const label = String(i + 1),
        size = 8;
      if (w > bold.widthOfTextAtSize(label, size) + 3)
        text(
          label,
          x + (w - 2 - bold.widthOfTextAtSize(label, size)) / 2,
          y - 14,
          size,
          bold,
          span.file ? white : ink,
        );
      x += w;
    });
    let cursor = day(part.start);
    x = left;
    while (cursor <= day(part.end)) {
      const d = new Date(cursor * 86400000);
      const next = Math.min(
        day(part.end) + 1,
        Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 86400000,
      );
      const w = (width * (next - cursor)) / l.days;
      if (w > 16)
        text(
          d
            .toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })
            .slice(0, 3),
          x + 2,
          y - 38,
          8,
          font,
          grey,
        );
      x += w;
      cursor = next;
    }
    y -= 58;
  }
  function badge(label: string, x: number, color: RGB) {
    const w = bold.widthOfTextAtSize(label, 9) + 20;
    page.drawRectangle({ x, y: y - 6, width: w, height: 20, color });
    text(label, x + 10, y, 9, bold);
    return x + w + 8;
  }

  const summary = combined(j);
  const parts = fuels(j);
  const release = j.releaseNo || 1;

  sheet();
  [teal, teal].forEach((color, i) =>
    page.drawRectangle({
      x: left + i * 11,
      y: y - 4,
      width: 5,
      height: 18,
      color,
    }),
  );
  page.drawLine({
    start: { x: left + 8, y: y - 4 },
    end: { x: left + 8, y: y + 14 },
    thickness: 2,
    color: dash,
    dashArray: [3, 2],
  });
  text("Footprove", left + 24, y, 13, bold);
  if (logo)
    page.drawImage(logo, { x: right - 56, y: y - 30, width: 56, height: 56 });
  y -= 62;
  const fuelReport = fuelOnly(parts.map((p) => p.fuel));
  text(fuelReport ? "Fuel emissions return" : "Emissions return", left, y, 22, bold);
  y -= 24;
  paragraph((j.org || "Northbank Security") + " for " + j.buyer, 12);
  paragraph(date(j.start) + " to " + date(j.end), 10, grey);
  if (j.correction) paragraph("Correction: " + j.correction, 10, grey);
  y -= 46;
  const total = summary.tonnes + " t";
  text(
    total,
    left,
    y,
    Math.min(48, width / bold.widthOfTextAtSize(total, 1)),
    bold,
  );
  y -= 18;
  text(
    "CO2e in total" + (j.factorId ? "" : " (demo factor)"),
    left,
    y,
    10,
    font,
    grey,
  );
  y -= 30;
  for (const part of parts) {
    if (parts.length > 1) {
      room(80);
      text(part.fuel || "Fuel", left, y, 10, bold);
      y -= 12;
    }
    timeline(part);
  }
  y -= 4;
  for (const part of parts) {
    const l = ledger(part);
    const name = parts.length > 1 ? (part.fuel || "Fuel") + ": " : "";
    fact(
      name +
        "From " +
        part.files.length +
        (scopeOf(part.fuel).category === "Fuel combustion"
          ? " statements"
          : " " + evidenceName(part.fuel).toLowerCase() + "s"),
      l.tonnes(l.litres) + " t",
    );
    if (l.missing)
      fact(name + "Disclosed estimate", l.tonnes(l.estimate) + " t");
  }
  fact("Share estimated", summary.pct + "%");
  fact("Released", date(j.released!));
  heading("Emissions by scope");
  for (const s of [1, 2, 3] as Scope[]) {
    if (!summary.scopes[s] && !parts.some((p) => scopeOf(p.fuel).scope === s))
      continue;
    fact(scopeNames[s], tonnesText(summary.scopes[s]) + " t");
    if (s === 3)
      for (const [category, t] of Object.entries(summary.categories))
        if (
          parts.some(
            (p) =>
              scopeOf(p.fuel).scope === 3 &&
              scopeOf(p.fuel).category === category,
          )
        )
          fact("   " + category, tonnesText(t) + " t");
  }
  room(30);
  const after = badge("Evidence-linked", left, mint);
  if (parts.some((part) => ledger(part).estimate))
    badge("Includes an estimate", after, amber);

  sheet();
  for (const part of parts) {
    const l = ledger(part),
      unit = part.unit || "L";
    const columns = () => {
      text("No.", left, y, 9, font, grey);
      text("Dates", left + 36, y, 9, font, grey);
      text("Days", left + 280, y, 9, font, grey);
      end(unit === "L" ? "Litres" : unit, right, y, 9);
      rule(y - 8);
      y -= 24;
    };
    heading(
      parts.length > 1
        ? (part.fuel || "Fuel") + ": statements and days covered"
        : "Statements and days covered",
    );
    columns();
    l.spans.forEach((span, i) => {
      if (y < 90) {
        sheet();
        columns();
      }
      if (!span.file)
        page.drawRectangle({
          x: left - 4,
          y: y - 7,
          width: width + 8,
          height: 21,
          color: cream,
        });
      text(String(i + 1), left, y);
      text(date(span.start) + " to " + date(span.end), left + 36, y);
      text(String(span.days), left + 280, y);
      end(
        span.file
          ? num(span.file.counted!)
          : part.reason
            ? num((l.estimate * span.days) / l.missing) + " est."
            : "Missing",
        right,
        y,
      );
      rule(y - 8);
      y -= 22;
    });
    room(30);
    rule(y + 14, ink, 1.2);
    text("Total", left + 36, y, 11, bold);
    text(String(l.days), left + 280, y, 11, bold);
    end(num(l.total), right, y, 11, bold);
    y -= 28;
    const crossing = l.spans.flatMap((span, i) =>
      span.file && span.file.counted !== span.file.litres ? [i + 1] : [],
    );
    if (crossing.length)
      paragraph(
        "Statement" +
          (crossing.length > 1 ? "s " : " ") +
          crossing.join(" and ") +
          (crossing.length > 1 ? " cross" : " crosses") +
          " the edge of the year. Only the days inside it are counted.",
        10,
        grey,
      );
  }

  sheet();
  heading("Calculation");
  for (const part of parts) {
    const l = ledger(part),
      unit = part.unit || "L";
    if (parts.length > 1) paragraph(part.fuel || "Fuel", 11);
    fact(
      scopeOf(part.fuel).category === "Fuel combustion"
        ? "Fuel used"
        : "Activity data",
      num(l.total) + " " + unit,
    );
    fact("Scope", scopeNames[scopeOf(part.fuel).scope] + ", " + scopeOf(part.fuel).category);
    fact(
      part.factorId ? "Factor" : "Factor (demo value)",
      part.factor + " kg CO2e per " + (unit === "L" ? "litre" : unit),
    );
    fact("Factor set", part.factorName);
    fact("Total", l.tonnes(l.total) + " t CO2e");
  }
  fact("Calculation", "Run " + j.run + ", rules v1.0");

  heading("How missing data was handled");
  paragraph(j.answer || "No missing data.");
  for (const part of parts)
    if (part.reason) paragraph("Reason for the estimate: " + part.reason);

  if (j.questions.length > 5) {
    heading("Your other questions");
    const values = answers(j);
    j.questions.slice(5).forEach((question, n) => {
      paragraph(question, 10, grey);
      paragraph(String(values[n + 5]));
      paragraph(provenance(j, n + 5), 9, grey);
      y -= 8;
    });
  }

  heading("Approval");
  fact("Prepared by", j.preparedName || "Preparation team");
  const reviewers = [...new Set((j.signoffs || []).map((s) => s.name))];
  fact(
    "Approved by",
    (reviewers.join(", ") || j.by || "") + ", " + when(j.approved!),
  );
  fact(
    j.director ? "Signed off and released by" : "Released by",
    (j.director
      ? j.director.name + " (" + j.director.title + ")"
      : j.ownerName || "The owner") +
      ", " +
      when(j.released!),
  );
  fact("Shared with", j.email);
  fact(
    "Original statement files",
    j.share ? "Withheld; masked extracts available" : "Not shared",
  );
  room(30);
  paragraph(
    "This report has not been independently verified or assured.",
    10,
    grey,
  );

  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    page = p;
    rule(52);
    text(
      "Release " + release + ", report " + (j.reportId || "Legacy"),
      left,
      36,
      8,
      font,
      grey,
    );
    end("Page " + (i + 1) + " of " + pages.length, right, 36, 8);
  });
  return new Uint8Array(await pdf.save());
}

export function reportCsv(j: Job) {
  const table = [
    [
      "Release",
      "Report ID",
      "Status",
      "Approved by",
      "Approved",
      "Released",
      "Estimated share",
      "Answers",
      "Run",
      "Fuel",
      "Unit",
      "Scope",
      "Category",
      "Signed off by",
      "Recorded",
      "Estimated",
      "Total",
      "Factor kg CO2e per unit",
      "Factor set",
      "Tonnes CO2e",
      "Estimated days",
      "Reason",
      "Start",
      "End",
      ...j.questions.flatMap((q, i) => [
        q,
        "Evidence " + (i + 1),
        "Reviewer " + (i + 1),
        "Decision UTC " + (i + 1),
      ]),
    ],
  ];
  for (const p of fuels(j)) {
    const l = ledger(p);
    table.push([
      String(j.releaseNo || 1),
      j.reportId || "Legacy",
      "Released",
      j.by || "",
      j.approved || "",
      j.released || "",
      combined(j).pct,
      JSON.stringify(j.questions.map((q, i) => [q, answers(j)[i]])),
      String(j.run),
      p.fuel || "Diesel demo",
      p.unit || "L",
      String(scopeOf(p.fuel).scope),
      scopeOf(p.fuel).category,
      j.director ? j.director.name + " (" + j.director.title + ")" : "",
      String(l.litres),
      String(l.estimate),
      String(l.total),
      String(p.factor),
      p.factorName,
      l.tonnes(l.total),
      String(l.missing),
      p.reason || "",
      p.start,
      p.end,
      ...j.questions.flatMap((q, i) => {
        const d = j.signoffs?.find((x) => x.figure === i);
        return [
          String(answers(j)[i] || ""),
          provenance(j, i),
          d?.name || j.by || "",
          d?.created || j.approved || "",
        ];
      }),
    ]);
  }
  return (
    "\uFEFF" +
    table
      .map((row) =>
        row
          .map(
            (v) =>
              '"' +
              (/^\s*[=+@-]/.test(v) ? "'" : "") +
              v.replaceAll('"', '""') +
              '"',
          )
          .join(","),
      )
      .join("\r\n")
  );
}

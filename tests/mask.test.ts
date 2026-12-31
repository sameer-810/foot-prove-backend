import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { zipSync, strToU8 } from "fflate";
import { createCanvas } from "@napi-rs/canvas";
import { maskUpload } from "../lib/mask";
async function verify(bytes: Buffer, type: string) {
  const output = await maskUpload(bytes, type);
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdf.getDocument({ data: new Uint8Array(output), verbosity: 0 });
  const doc = await task.promise;
  const parts = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const p = await doc.getPage(n);
    for (const item of (await p.getTextContent()).items)
      if ("str" in item) parts.push(item.str);
    assert.equal((await p.getAnnotations()).length, 0);
  }
  const text = parts.join(" ") + JSON.stringify(await doc.getMetadata());
  await task.destroy();
  assert.match(text, /4321/);
  assert.doesNotMatch(
    text,
    /Jane|Doe|AB12|XYZ|07700|smith|SW1A|12345678|example\.org/i,
  );
}
const lines = [
  "Driver Jane Doe",
  "AB12 XYZ",
  "smith@example.org",
  "07700 900100",
  "SW1A 1AA",
  "Account 12345678",
  "Diesel 4321 L",
];
test("text PDF discards personal text, source metadata and identifiers", async () => {
  const pdf = await PDFDocument.create();
  pdf.setAuthor("Jane Doe");
  const page = pdf.addPage();
  lines.forEach((t, i) => page.drawText(t, { x: 40, y: 740 - 45 * i }));
  await verify(Buffer.from(await pdf.save()), "pdf");
});
for (const ext of ["png", "jpeg", "scan"])
  test("local OCR masks " + ext, async () => {
    const c = createCanvas(1000, 570);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = "black";
    ctx.font = "42px Arial";
    lines.forEach((s, i) => ctx.fillText(s, 30, 65 + i * 70));
    if (ext === "scan") {
      const pdf = await PDFDocument.create();
      const image = await pdf.embedPng(c.toBuffer("image/png"));
      pdf.addPage([500, 285]).drawImage(image, { width: 500, height: 285 });
      await verify(Buffer.from(await pdf.save()), "pdf");
    } else
      await verify(
        ext === "png" ? c.toBuffer("image/png") : c.toBuffer("image/jpeg"),
        ext,
      );
  });
for (const ext of ["docx", "xlsx"])
  test("mask " + ext + " text and ignore other archive entries", async () => {
    const path = ext === "docx" ? "word/document.xml" : "xl/sharedStrings.xml";
    const tag = ext === "docx" ? "w:t" : "t";
    const xml = lines
      .map((s) => "<" + tag + ">" + s + "</" + tag + ">")
      .join("");
    await verify(
      Buffer.from(
        zipSync({ [path]: strToU8(xml), "private.txt": strToU8("Jane Doe") }),
      ),
      ext,
    );
  });
test("no fallback to originals on corrupt files or unrecognised content", async () => {
  await assert.rejects(
    maskUpload(Buffer.from("%PDF-broken"), "pdf"),
    /Automatic masking/,
  );
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Jane Doe");
  await assert.rejects(
    maskUpload(Buffer.from(await pdf.save()), "pdf"),
    /Automatic masking/,
  );
});

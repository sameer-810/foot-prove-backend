// Highlight matching text on an already masked PDF. Never reads an original upload.
import { PDFDocument, rgb } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
const chunks = [];
for await (const b of process.stdin) chunks.push(b);
const bytes = Buffer.concat(chunks),
  term = process.argv[2]?.trim().toLowerCase();
if (!term || term.length > 160) throw Error("Invalid highlight");
const source = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 })
  .promise;
const pdf = await PDFDocument.load(bytes);
let count = 0;
for (let i = 1; i <= source.numPages; i++) {
  const text = await (await source.getPage(i)).getTextContent();
  for (const item of text.items) {
    if (!("str" in item) || !item.str.toLowerCase().includes(term)) continue;
    const [, , , , x, y] = item.transform;
    pdf
      .getPage(i - 1)
      .drawRectangle({
        x,
        y: y - 2,
        width: Math.max(item.width, 4),
        height: Math.max(item.height, 10) + 4,
        color: rgb(1, 0.76, 0.2),
        opacity: 0.3,
      });
    count++;
  }
}
if (!count) throw Error("No matching source region");
await source.cleanup();
process.stdout.write(Buffer.from(await pdf.save()));

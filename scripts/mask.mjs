// Separate local process. Only approved fields reach stdout.
import { createRequire } from "node:module";
import { dirname, sep } from "node:path";
const require = createRequire(import.meta.url);
const kind = process.argv[2];
let worker;
const rows = [], matches={},known=JSON.parse(process.env.FP_HINTS||"{}"),lineScores={};
let ocrLines=[];
const vocabulary = new Set(
  "fuel fuels used quantity amount total emissions consumption diesel petrol gas natural oil kerosene propane butane lpg cng lng electricity energy renewable biodiesel blend gross net litres liters litre kg kwh tonnes co2 co2e carbon reporting start end period from to date dates activity statement estimate estimated percentage share missing data explanation evidence supplier location site unit units type volume cost distance scope direct indirect transport fleet vehicle annual month year factor conversion measured actual usage please provide specify describe how was handled what is the of for in and your".split(
    " ",
  ),
);
const number = String.raw`(?:\d{1,3}(?:,\d{3}){1,2}|\d{1,8})(?:\.\d{1,3})?`;
const quantity = new RegExp(
  "\\b(" +
    number +
    ")\\s*(litres?|liters?|L|kg|kWh|tonnes?|m³|m3|t)($|\\s|[.,;])",
  "i",
);
const activity = new RegExp(
  "\\b(diesel|petrol|natural gas|propane|kerosene|lpg|biodiesel|gas oil)\\s*[:=]?\\s+(" +
    number +
    ")$",
  "i",
);
const dates =
  /\b(?:20\d\d[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]20\d\d|\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]{0,6} 20\d\d)\b/gi;
function filter(text, page) {
  let hidden = false;
  const pageRows = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line) continue;
    for(const key of ["supplier","site"])if(known[key]&&line.toLowerCase().replace(/^(?:supplier|site)\s*[:=]\s*/,"")===known[key].toLowerCase())matches[key]=known[key];
    const ref=line.match(/^statement\s*(?:number|ref|no\.?)?\s*[:#]\s*([A-Z]{2,6}-20\d\d-\d{2,5})$/i);
    if(ref)matches.number=ref[1];
    if (
      line.length > 500 ||
      /@|\b(?:name|driver|registration|reg|plate|address|postcode|phone|mobile|contact|employee|account|bank|payment|card|email|person|birth|dob|signature|licence|license|tel|fax|vin|id)\b/i.test(
        line,
      )
    ) {
      hidden = true;
      continue;
    }
    const result = [];
    const dateValues = line.match(dates) || [];
    for (const d of dateValues) {
      if (
        !/[a-z]/i.test(d) ||
        /^\d{1,2} (jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|jun(e)?|jul(y)?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?) 20\d\d$/i.test(
          d,
        )
      )
        result.push(d);
    }
    const body = line.replace(dates, " ").trim();
    const words = body.toLowerCase().match(/[a-z]+[0-9]*[a-z]*/g) || [];
    const labels = words.filter((w) => vocabulary.has(w));
    if (labels.length) result.push(labels.join(" "));
    const q = body.match(quantity);
    const a = body.match(activity);
    if (q) result.push(q[1] + " " + q[2]);
    else if (a) result.push(a[2]);
    if (
      words.length !== labels.length ||
      !result.length ||
      (!a && !q && /\d/.test(body))
    )
      hidden = true;
    if(result.length){
      const safe=result.join("   ");
      const ocr=ocrLines.find(x=>x.text.trim()===raw.trim());
      if(ocr)lineScores[safe]=Math.min(.94,ocr.confidence/100);
      pageRows.push(safe);
    }
    if (pageRows.length > 800) throw Error();
  }
  if (rows.length + pageRows.length > 4000) throw Error();
  rows.push("#" + page, ...pageRows);
  if (hidden || !pageRows.length) rows.push("[Other content masked]");
}
let confidence = 1;
async function scan(image) {
  if (!worker) {
    const { createWorker } = require("tesseract.js");
    const { langPath } = require("@tesseract.js-data/eng");
    worker = await createWorker("eng", 1, {
      langPath,
      cacheMethod: "none",
      gzip: true,
    });
  }
  const data = (await worker.recognize(image,{}, {text:true,blocks:true})).data;
  ocrLines=(data.blocks||[]).flatMap(b=>b.paragraphs.flatMap(p=>p.lines));
  confidence = Math.min(confidence, 0.999, data.confidence / 100);
  return data.text;
}
async function pdf(bytes) {
  const engine = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await engine.getDocument({
    data: new Uint8Array(bytes),
    verbosity: 0,
    standardFontDataUrl:
      dirname(require.resolve("pdfjs-dist/package.json")) +
      sep +
      "standard_fonts/",
  }).promise;
  if (doc.numPages > 40) throw Error();
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const content = await p.getTextContent();
    let text = "";
    for (const item of content.items)
      if ("str" in item) text += item.str + (item.hasEOL ? "\n" : " ");
    if (!text.trim()) {
      const { createCanvas } = require("@napi-rs/canvas");
      const v = p.getViewport({ scale: 1 });
      const viewport = p.getViewport({
        scale: Math.min(3, 2400 / Math.max(v.width, v.height)),
      });
      const canvas = createCanvas(
        Math.ceil(viewport.width),
        Math.ceil(viewport.height),
      );
      await p.render({
        canvas,
        canvasContext: canvas.getContext("2d"),
        viewport,
      }).promise;
      text = await scan(canvas.toBuffer("image/png"));
    }
    filter(text, "Page " + i);
    p.cleanup();
  }
  await doc.cleanup();
}
function office(bytes) {
  const { unzipSync, strFromU8 } = require("fflate");
  let size = 0;
  const xml = unzipSync(bytes, {
    filter: (f) => {
      if (
        !(kind === "docx"
          ? f.name === "word/document.xml"
          : /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(f.name))
      )
        return false;
      size += f.originalSize;
      if (size > 8000000) throw Error();
      return true;
    },
  });
  if (!Object.keys(xml).length) throw Error();
  for (const content of Object.values(xml)) {
    const text = strFromU8(content);
    const lines = Array.from(
      text.matchAll(/<(?:w:)?t(?:\s[^>]*)?>([^<]*)<\/(?:w:)?t>/g),
      (m) => m[1],
    );
    if (lines.length) filter(lines.join("\n"), "Form labels");
  }
}
try {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  if (kind === "pdf") await pdf(bytes);
  else if (["jpeg", "png"].includes(kind)) {
    const sharp = require("sharp");
    const image = await sharp(bytes, { limitInputPixels: 30000000 })
      .rotate()
      .resize(2400, 2400, { fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
    filter(await scan(image), "Image");
  } else if (["docx", "xlsx"].includes(kind)) office(bytes);
  else throw Error();
  if (!rows.some((row) => !row.startsWith("#") && !row.startsWith("[")))
    throw Error();
  process.stdout.write(JSON.stringify({ rows, confidence,matches,lineScores }));
} catch {
  process.exitCode = 1;
} finally {
  await worker?.terminate();
}

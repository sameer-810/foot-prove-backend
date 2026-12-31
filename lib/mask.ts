import { extract } from "./evidence";
import type { FileRow } from "./ledger";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { documentPdf } from "./documents";

export async function maskUpload(
  bytes: Buffer,
  kind: string,
  onRead?: (value: FileRow["reading"]) => void,
  known?:{supplier:string;site:string},
) {
  const fail = () =>
    new RangeError(
      "Automatic masking could not read this document. Use a clearer image or an unlocked PDF with fuel details (up to 40 pages). No files were saved.",
    );
  const rows = await new Promise<string[]>((accept, reject) => {
    const child = execFile(
      process.execPath,
      ["--max-old-space-size=384", resolve("scripts/mask.mjs"), kind],
      {
        windowsHide: true,
        timeout: 90000,
        maxBuffer: 1000000,
        env: {
          FP_HINTS:JSON.stringify(known||{}),
          NODE_ENV: process.env.NODE_ENV,
          SystemRoot: process.env.SystemRoot,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          PATH: process.env.PATH,
        },
      },
      (error, output) => {
        if (error) return reject(fail());
        try {
          const data = JSON.parse(output);
          onRead?.(extract(data.rows, data.confidence,data.matches,data.lineScores));
          accept(data.rows);
        } catch {
          reject(fail());
        }
      },
    );
    child.stdin?.on("error", () => reject(fail()));
    child.stdin?.end(bytes);
  });
  return Buffer.from(
    await documentPdf("Automatically masked copy", [
      "Only recognised labels, dates and fuel quantities are retained.",
      "Check figures against your original. OCR and masking may omit or misread data.",
      ...rows,
    ]),
  );
}

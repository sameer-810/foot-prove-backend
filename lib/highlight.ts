import { execFile } from "node:child_process";
import { resolve } from "node:path";
export function highlightPdf(bytes: Buffer, term: string): Promise<Buffer> {
  return new Promise((accept, reject) => {
    const child = execFile(
      process.execPath,
      [resolve("scripts/highlight.mjs"), term],
      {
        encoding: "buffer",
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 24 * 1024 * 1024,
      },
      (error, out) => (error ? reject(error) : accept(out)),
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(bytes);
  });
}

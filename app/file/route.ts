import { recipient } from "../../lib/db";
import { maskUpload } from "../../lib/mask";
import { readFile } from "node:fs/promises";
import { cookies } from "next/headers";
import { hash, identity, pool, transaction } from "../../lib/db";
import { samples } from "../../lib/sample";
import { privacyCopy } from "../../lib/documents";
import { fuels, type FileRow } from "../../lib/ledger";
import { highlightPdf } from "../../lib/highlight";
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams,
    id = q.get("id"),
    key = q.get("file");
  const missing = () => new Response("File unavailable.", { status: 404 });
  let job;
  let actor;
  if (id) {
    const who = await identity();
    actor = who;
    if (!who || !/^[-a-f0-9]{36}$/.test(id)) return missing();
    job = await transaction(
      who,
      "preview",
      async (db) =>
        (await db.query("select * from fp2.jobs where id=$1", [id])).rows[0],
    );
  } else {
    const session = (await cookies()).get("viewer")?.value;
    if (!session) return missing();
    job = await recipient(session, q.get("report"));
    if (!job?.data.share) return missing();
  }
  if (!job) return missing();
  const attachment =
    actor && job.data.attachment?.id === key ? job.data.attachment : null;
  const part = fuels(job.data).find((p) => p.files.some((f) => f.id === key));
  const file = attachment || part?.files.find((f: FileRow) => f.id === key);
  if (!file) return missing();
  if (!actor) {
    if (!part) return missing();
    await pool.query(
      "insert into fp2.events(job,event) values($1,'Statement extract viewed')",
      [job.id],
    );
    return new Response(await privacyCopy(part, file), {
      headers: {
        "Content-Type": "application/pdf",
        "Cache-Control": "private,no-store",
      },
    });
  }
  const sample = samples.find((x) => x.id === key);
  if (sample)
    return new Response(
      new Uint8Array(await readFile("sample-statements/" + sample.id + ".pdf")),
      { headers: { "Content-Type": "application/pdf" } },
    );
  const query = "select content from fp2.files where job=$1 and id=$2";
  const args = [job.id, file.id];
  const data = (
    actor
      ? await transaction(actor, "file", (db) => db.query(query, args))
      : await pool.query(query, args)
  ).rows[0]?.content;
  if (!data) return missing();
  // A row typed in through CSV data entry: shown as plain text.
  if (!attachment && file.type === "text/csv")
    return new Response(new Uint8Array(data), {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private,no-store",
      },
    });
  try {
    let body = file.masked
      ? data
      : await maskUpload(data, attachment?.ext || file.type.split("/")[1]);
    const highlight = q.get("highlight");
    if (highlight && !attachment) {
      const term = (file as FileRow).reading?.sourceText?.[highlight];
      if (!term)
        return new Response(
          "This field has no retained source region. Compare your local original.",
          { status: 422 },
        );
      try {
        body = await highlightPdf(Buffer.from(body), term);
      } catch {
        return new Response(
          "The source region could not be highlighted. Open the masked statement or compare your local original.",
          { status: 422 },
        );
      }
    }
    return new Response(body, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": attachment
          ? "attachment; filename=masked-buyer-form.pdf"
          : "inline",
        "Cache-Control": "private,no-store",
      },
    });
  } catch {
    return new Response(
      "This file could not be masked. Refer to your local original.",
      { status: 422 },
    );
  }
}

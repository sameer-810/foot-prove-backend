import { recipient } from "../../lib/db";
import { cookies } from "next/headers";
import { pool, hash } from "../../lib/db";
import { reportCsv, reportPdf } from "../../lib/documents";
export async function GET(req: Request) {
  const session = (await cookies()).get("viewer")?.value;
  const format = new URL(req.url).searchParams.get("format");
  if (!session || !(format === "csv" || format === "pdf"))
    return new Response("Unavailable", { status: 404 });
  const job = await recipient(
    session,
    new URL(req.url).searchParams.get("report"),
  );
  if (!job) return new Response("Unavailable", { status: 404 });
  const frozen = (
    await pool.query(
      "select " + format + " as content from fp2.artifacts where job=$1",
      [job.id],
    )
  ).rows[0];
  const body = frozen
    ? frozen.content
    : format === "csv"
      ? reportCsv(job.data)
      : await reportPdf(job.data);
  await pool.query("insert into fp2.events(job,event) values($1,$2)", [
    job.id,
    format.toUpperCase() + " downloaded",
  ]);
  return new Response(body, {
    headers: {
      "Content-Disposition":
        (new URL(req.url).searchParams.get("preview") === "1" &&
        format === "pdf"
          ? "inline"
          : "attachment") +
        '; filename="Footprove-release-' +
        (job.data.releaseNo || 1) +
        "." +
        format +
        '"',
      "Cache-Control": "private,no-store",
      "Content-Type":
        format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8",
    },
  });
}

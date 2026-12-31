// Database work for corrections: copies a released report and its files.
// Backend only, so it is not one of the copies shared with the frontend.
import { fuels, type Row } from "./ledger";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
export async function duplicateFiles(
  db: PoolClient,
  from: string,
  to: string,
  files: { id: string }[],
) {
  for (const file of files) {
    if (/^sample-\d+$/.test(file.id)) continue;
    const id = randomUUID();
    const copy = await db.query(
      "insert into fp2.files(job,id,content) select $1,$2,content from fp2.files where job=$3 and id=$4",
      [to, id, from, file.id],
    );
    if (!copy.rowCount) throw new RangeError("Source unavailable.");
    file.id = id;
  }
}
export async function correction(db: PoolClient, source: Row, reason: string) {
  const data = structuredClone(source.data);
  if (!reason || source.stage !== "Released")
    throw new RangeError("Choose a released report and describe the change.");
  data.previous = source.id;
  data.series = data.series || source.id;
  data.releaseNo = (data.releaseNo || 1) + 1;
  data.correction = reason;
  for (const key of [
    "issues",
    "signoffs",
    "director",
    "sources",
    "approved",
    "by",
    "released",
    "message",
    "share",
    "run",
    "answer",
    "extra",
    "comment",
    "prepared",
    "reportId",
  ] as const)
    delete data[key];
  const id = randomUUID();
  data.reportId = id;
  await db.query(
    "insert into fp2.jobs(id,company,data) values($1,fp2.org(),$2)",
    [id, data],
  );
  const files: { id: string }[] = fuels(data).flatMap((x) => x.files);
  if (data.attachment) files.push(data.attachment);
  await duplicateFiles(db, source.id, id, files);
  await db.query(
    "update fp2.jobs set data=$1::jsonb||jsonb_build_object('prepared',fp2.actor()),version=version+1 where id=$2",
    [data, id],
  );
  return id;
}

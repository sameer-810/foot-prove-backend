import { staff, ops } from "../../../../lib/platform";
export async function GET(req: Request) {
  const who = await staff(),
    q = new URL(req.url).searchParams;
  if (!who || !q.get("file")) return new Response(null, { status: 403 });
  const bytes = await ops(
    async (db) =>
      (
        await db.query("select bytes from fp2.support_files($1,$2,$3)", [
          q.get("ticket"),
          who.token,
          q.get("file"),
        ])
      ).rows[0]?.bytes,
  ).catch(() => null);
  if (!bytes) return new Response(null, { status: 403 });
  return new Response(bytes, {
    headers: {
      "Content-Type": "application/pdf",
      "Cache-Control": "private,no-store",
      "Content-Disposition": "inline; filename=masked-statement.pdf",
    },
  });
}

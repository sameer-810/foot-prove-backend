import { staff, ops, log } from "../../../lib/platform";
export async function GET() {
  const admin = await staff();
  if (!admin) return new Response(null, { status: 403 });
  const data = await ops(async (db) => {
    await log(db, admin.who, "Exported platform audit log");
    return (
      await db.query(
        "select l.at,l.who,l.action,c.name from fp2.platform_log l left join fp2.customers c on l.company=c.id order by seq desc",
      )
    ).rows;
  });
  const escape = (s: string) =>
    '"' + s.replace(/^\s*[=+@-]/, (m) => "'" + m).replaceAll('"', '""') + '"';
  return new Response(
    [
      "Time UTC,Staff,Action,Company",
      ...data.map((x) =>
        [x.at.toISOString(), x.who, x.action, x.name || "Platform"]
          .map(escape)
          .join(","),
      ),
    ].join("\r\n"),
    {
      headers: {
        "Content-Type": "text/csv;charset=utf-8",
        "Content-Disposition": "attachment; filename=platform-audit.csv",
        "Cache-Control": "private,no-store",
      },
    },
  );
}

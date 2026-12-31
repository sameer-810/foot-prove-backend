import { identity, pool, transaction, secret } from "../../lib/db";
import { NextResponse } from "next/server";
import { scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import sharp from "sharp";
import { documentPdf } from "../../lib/documents";
import { zipSync, strToU8 } from "fflate";
export async function POST(req: Request) {
  const actor = await identity(),
    origin = process.env.APP_ORIGIN;
  if (!actor || !origin || req.headers.get("origin") !== origin)
    return new Response(null, { status: 403 });
  const f = await req.formData(),
    v = (key: string) => String(f.get(key) || "").trim();
  const a = v("action"),
    back = "/?view=" + encodeURIComponent(v("view"));
  const go = (path: string) => NextResponse.redirect(origin + path, 303);
  try {
    let change: (string | Buffer)[] | undefined;
    if (a === "password" || a === "close") {
      const old = (
        await pool.query("select * from fp2.accounts where member=$1", [actor])
      ).rows[0];
      const digest = (await promisify(scrypt)(
        String(f.get("current") || ""),
        old.salt,
        64,
      )) as Buffer;
      if (!timingSafeEqual(digest, old.digest)) throw Error();
      if (a === "password") {
        const password = String(f.get("password") || ""),
          salt = secret();
        if (
          password.length < 12 ||
          password.length > 256 ||
          password !== f.get("repeat")
        )
          throw Error();
        change = [
          salt,
          (await promisify(scrypt)(password, salt, 64)) as Buffer,
        ];
      }
    }
    const photo = f.get("photo");
    const image =
      photo instanceof File && photo.size
        ? "data:image/png;base64," +
          (
            await sharp(Buffer.from(await photo.arrayBuffer()), {
              limitInputPixels: 16000000,
            })
              .rotate()
              .resize(160, 160, { fit: "contain", background: "white" })
              .png()
              .toBuffer()
          ).toString("base64")
        : undefined;
    const dest = await transaction(actor, a, async (db) => {
      const owner = (await db.query("select fp2.kind()='Owner' ok")).rows[0].ok;
      if (a === "profile" && v("name")) {
        await db.query("update fp2.members set name=$1 where id=fp2.actor()", [
          v("name").slice(0, 80),
        ]);
        await db.query(
          "insert into fp2.profiles(member,settings) values(fp2.actor(),$1) on conflict(member) do update set settings=fp2.profiles.settings||excluded.settings",
          [
            {
              photo: image,
              due: !!v("due"),
              returned: !!v("returned"),
              released: !!v("released"),
            },
          ],
        );
      } else if (a === "password" && change)
        await db.query("select fp2.password_change($1,$2)", change);
      else if (a === "read")
        await db.query(
          "insert into fp2.profiles(member,seen) values(fp2.actor(),now()) on conflict(member) do update set seen=now()",
        );
      else if (!owner) throw Error();
      else if (a === "support")
        await db.query("select fp2.support_decision($1,$2)", [
          v("ticket"),
          Number(v("hours")),
        ]);
      else if(a==="suspend"||a==="restore")await db.query("select fp2.set_access($1,$2)",[v("member"),a==="suspend"]);
      else if (a === "role")
        await db.query("select fp2.change_role($1,$2)", [
          v("member"),
          v("role"),
        ]);
      else if (a === "close" && v("confirm") === "CLOSE")
        await db.query(
          "update fp2.companies set closed=true where id=fp2.org()",
        );
      else if (a === "company" && v("name")) {
        await db.query(
          "update fp2.companies set name=$1,settings=settings||$2::jsonb where id=fp2.org()",
          [
            v("name").slice(0, 120),
            JSON.stringify({
              number: v("number"),
              staff: v("staff"),
              vehicles: v("vehicles"),
              year: v("year"),
              reviewer: v("reviewer"),
              releaseEmail: !!v("releaseEmail"),
              logo: image,
              setup: true,
            }),
          ],
        );
        if (v("site"))
          await db.query(
            "insert into fp2.sites(name,address,tracks) values($1,$2,'Fuel') on conflict do nothing",
            [v("site"), v("address")],
          );
      } else if (a === "site" && v("site") && v("address"))
        await db.query(
          "insert into fp2.sites(name,address,tracks) values($1,$2,$3) on conflict(company,name) do update set address=$2,tracks=$3",
          [v("site"), v("address"), v("tracks")],
        );
      else if (a === "remind") {
        const job = (
          await db.query("select stage,data from fp2.jobs where id=$1", [
            v("id"),
          ])
        ).rows[0];
        if (!job || job.stage === "Released") throw Error();
        await db.query("select fp2.notice($1,$2,$3,$4)", [
          v("id"),
          "Reminder · " + job.data.buyer,
          "remind-" + Date.now(),
          job.stage === "Review" ? "Reviewer" : "Preparer",
        ]);
      } else throw Error();
      await db.query("select fp2.log_setting($1)", [
        a + " · " + (v("site") || v("id") || "settings"),
      ]);
      return a === "password" || a === "close"
        ? "/"
        : a === "remind"
          ? "/?id=" + v("id") + "&saved=1"
          : v("view") === "setup"
            ? "/?view=team&setup=1"
            : back + "&saved=1";
    });
    return go(dest);
  } catch {
    return go(
      back +
        "&error=Check+the+details+and+permissions.+Keep+one+preparer+and+one+reviewer.",
    );
  }
}
export async function GET(req: Request) {
  const actor = await identity();
  if (!actor) return new Response(null, { status: 403 });
  const q = new URL(req.url).searchParams;
  const org = await transaction(
    actor,
    "export",
    async (db) =>
      (await db.query("select * from fp2.companies where fp2.kind()='Owner'"))
        .rows[0],
  );
  if (!org) return new Response(null, { status: 403 });
  const file = (
    body: Uint8Array<ArrayBuffer> | string,
    name: string,
    type: string,
  ) =>
    new Response(body, {
      headers: {
        "Content-Disposition": "attachment; filename=" + name,
        "Content-Type": type,
        "Cache-Control": "no-store",
      },
    });
  if (q.has("invoice")) {
    const o = (
      await pool.query(
        "select * from fp2.orders where company=$1 and id::text=$2 and (paid is not null or due is not null)",
        [org.id, q.get("invoice")],
      )
    ).rows[0];
    if (!o) return new Response(null, { status: 404 });
    return file(
      await documentPdf("Test invoice", [
        o.provider,
        org.name,
        o.id,
        o.paid ? "Paid " + o.paid : "Due " + o.due,
        o.plan + " GBP " + o.amount / 120,
        "VAT 20% GBP " + o.amount / 600,
        "Total GBP " + o.amount / 100,
      ]),
      "invoice.pdf",
      "application/pdf",
    );
  }
  return transaction(actor, "export", async (db) => {
    const audit = (
      await db.query(
        "select a.created,m.name,a.action,a.stage,a.job::text,a.record->>'buyer' buyer from fp2.audit a join fp2.members m on m.id=a.actor union all select d.created,m.name,'Approved '||(j.data->'questions'->>d.figure)||' · Run '||d.run,'Review',j.id::text,j.data->>'buyer' from fp2.decisions d join fp2.members m on m.id=d.reviewer join fp2.jobs j on j.id=d.job union all select c.checked,m.name,'Checked '||c.file||' · Run '||c.run,'Review',j.id::text,j.data->>'buyer' from fp2.checks c join fp2.members m on m.id=c.actor join fp2.jobs j on j.id=c.job union all select created,name,action,'','','' from fp2.activity() order by created desc",
      )
    ).rows;
    if (q.has("audit")) {
      const quote = (x: unknown) =>
        '"' +
        String(x)
          .replace(/^([\s]*[=+@-])/, "'$1")
          .replaceAll('"', '""') +
        '"';
      return file(
        [
          "Date,Person,Action,Stage,Request,Buyer",
          ...audit.map((r) => Object.values(r).map(quote).join(",")),
        ].join("\r\n"),
        "audit.csv",
        "text/csv",
      );
    }
    const entries: Record<string, Uint8Array> = {
      "combined-history.json": strToU8(JSON.stringify(audit)),
    };
    for (const table of [
      "companies",
      "sites",
      "jobs",
      "members",
      "decisions",
      "events",
      "checks",
      "audit",
    ])
      entries[table + ".json"] = strToU8(
        JSON.stringify((await db.query("select * from fp2." + table)).rows),
      );
    const { maskUpload } = await import("../../lib/mask");
    const { fuels } = await import("../../lib/ledger");
    for (const row of (
      await db.query(
        "select f.*,j.data from fp2.files f join fp2.jobs j on f.job=j.id",
      )
    ).rows) {
      const meta =
        row.data.attachment?.id === row.id
          ? row.data.attachment
          : fuels(row.data)
              .flatMap((p) => p.files)
              .find((x) => x.id === row.id);
      if (meta)
        entries[row.job + "/" + row.id + ".pdf"] =
          row.content && meta.masked
            ? row.content
            : await maskUpload(
                row.content,
                meta.ext || meta.type.split("/")[1],
              );
    }
    return file(
      new Uint8Array(zipSync(entries)),
      "company.zip",
      "application/zip",
    );
  });
}

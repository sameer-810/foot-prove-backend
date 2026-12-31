// Publishes a Carbon Reduction Plan (PPN 006) and serves its PDF.
// Only the Owner or a director (Approver) can publish; the whole team can read.
import { NextResponse } from "next/server";
import { identity, transaction } from "../../lib/db";
import { type Row } from "../../lib/ledger";
import {
  footprint,
  missingCategories,
  planPdf,
  type Footprint,
  type Plan,
} from "../../lib/plan";

function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new RangeError(message);
}

export async function GET(req: Request) {
  const actor = await identity();
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!actor || !/^[a-f0-9-]{36}$/.test(id))
    return new Response("Plan unavailable.", { status: 404 });
  const pdf = await transaction(
    actor,
    "plan",
    async (db) =>
      (await db.query("select pdf from fp2.plans where id=$1", [id])).rows[0]
        ?.pdf,
  );
  if (!pdf) return new Response("Plan unavailable.", { status: 404 });
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": "attachment; filename=carbon-reduction-plan.pdf",
      "Cache-Control": "private,no-store",
    },
  });
}

export async function POST(req: Request) {
  const origin = process.env.APP_ORIGIN;
  if (!origin || req.headers.get("origin") !== origin)
    return new Response("Invalid origin", { status: 403 });
  const go = (path: string) =>
    NextResponse.redirect(new URL(path, origin), 303);
  const actor = await identity();
  if (!actor) return new Response("Sign in first.", { status: 401 });
  const f = await req.formData();
  const field = (name: string) => String(f.get(name) ?? "").trim();
  try {
    await transaction(actor, "plan", async (db) => {
      const user = (
        await db.query("select * from fp2.members where id=$1", [actor])
      ).rows[0];
      ensure(
        user && ["Owner", "Approver"].includes(user.role),
        "Only the owner or a director can publish a Carbon Reduction Plan.",
      );
      const org = (
        await db.query("select name from fp2.companies where id=fp2.org()")
      ).rows[0];
      // Only the newest release of a report counts.
      const latest = async (id: string) => {
        ensure(/^[a-f0-9-]{36}$/.test(id), "Choose a released report.");
        const row: Row | undefined = (
          await db.query(
            "select * from fp2.jobs j where id=$1 and stage='Released' and not exists(select from fp2.jobs n where n.data->>'previous'=j.id::text and n.stage='Released')",
            [id],
          )
        ).rows[0];
        ensure(row, "Choose the latest release of a report.");
        return footprint(row.data, row.id);
      };
      const current = await latest(field("current"));
      let baseline: Footprint;
      if (field("baseline") === "typed") {
        const year = field("baseYear");
        const value = (key: string) => {
          ensure(
            /^\d{1,9}(\.\d{1,3})?$/.test(field(key)),
            "Enter baseline tonnes with up to three decimal places.",
          );
          return Number(field(key));
        };
        ensure(
          /^(19|20)\d\d(-\d\d)?$/.test(year),
          "Enter the baseline year, for example 2024 or 2024-25.",
        );
        baseline = {
          label: year,
          scopes: { 1: value("base1"), 2: value("base2"), 3: value("base3") },
          categories: {},
          activities: [],
        };
      } else if (field("baseline"))
        baseline = await latest(field("baseline"));
      else baseline = current;
      const netZero = Number(field("netZero"));
      const thisYear = new Date().getUTCFullYear();
      ensure(
        Number.isInteger(netZero) && netZero >= thisYear && netZero <= 2050,
        "Choose a Net Zero year between " + thisYear + " and 2050.",
      );
      const text = (key: string, max = 4000) => field(key).slice(0, max);
      ensure(
        text("targets") && text("completed"),
        "Describe your targets and the projects you have completed.",
      );
      const missing = missingCategories(current);
      ensure(
        !missing.length || text("exclusions"),
        "This report has no " +
          missing.join(", ").toLowerCase() +
          ". Add those activities, or explain why they are left out.",
      );
      ensure(
        field("signoff") && field("signer") && field("title"),
        "Enter who signs the plan and confirm the board sign-off.",
      );
      const plan: Plan = {
        org: org.name,
        published: new Date().toISOString(),
        current,
        baseline,
        netZero,
        targets: text("targets"),
        completed: text("completed"),
        planned: text("planned"),
        exclusions: missing.length ? text("exclusions") : "",
        missing,
        signer: { name: text("signer", 80), title: text("title", 60) },
      };
      await db.query("insert into fp2.plans(data,pdf) values($1,$2)", [
        plan,
        Buffer.from(await planPdf(plan)),
      ]);
      await db.query("select fp2.log_setting($1)", [
        "Published Carbon Reduction Plan",
      ]);
    });
    return go("/?view=plans&saved=1");
  } catch (e) {
    if (!(e instanceof RangeError)) console.error("Plan failed:", e);
    const message =
      e instanceof RangeError
        ? e.message
        : "Unable to save. Check the connection and try again.";
    return go("/?view=plans&error=" + encodeURIComponent(message));
  }
}

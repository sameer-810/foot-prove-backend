// The data behind each screen. The frontend asks for it through
// app/api/view/[name]/route.ts and never connects to the database itself.
// Every view works out who is asking from their sign-in cookie, exactly as
// the screens did before the split, so nobody sees more than before.
import { cookies } from "next/headers";
import { payments } from "./checkout";
import { identity, transaction, pool, versions } from "./db";
import { staff, ops } from "./platform";
import { impacts } from "./impact";
import { fuels, type Row } from "./ledger";
import { local, mode } from "./mail";

type Args = Record<string, string | undefined>;

// Settings the screens need to word things correctly. Never secrets.
function setup() {
  const url = process.env.DATABASE_URL || "";
  return {
    database: !!url,
    // Is the database on this computer? Only the host is read.
    here: /@(localhost|127\.0\.0\.1)[:/]/.test(url),
    // Hosted databases in the AWS London region (eu-west-2), such as Supabase London.
    london: /eu-west-2/.test(url),
    mail: mode(),
    local: local(),
  };
}

async function context(actor: string) {
  return transaction(actor, "preferences", async (db) => {
    const company = (await db.query("select * from fp2.companies")).rows[0];
    const sites = (await db.query("select * from fp2.sites order by name"))
      .rows;
    const profile = (
      await db.query(
        "select fp2.my_mail() email,settings,seen from (select fp2.actor() id) u left join fp2.profiles on member=id",
      )
    ).rows[0];
    const team = (
      await db.query(
        "select r.* from fp2.roster() r join fp2.members m using(id) where not m.suspended",
      )
    ).rows;
    await db.query(
      "select fp2.notice(id,(data->>'buyer')||' · Due within a week','due','all') from fp2.jobs where stage<>'Released' and (data->>'due')::date between current_date and current_date+7",
    );
    const notes = (
      await db.query(
        "select n.*,m.name actor_name,n.created>coalesce($1::timestamptz,'epoch') unread from fp2.notices n left join fp2.members m on m.id=n.actor order by n.created desc",
        [profile.seen],
      )
    ).rows;
    const support = team.length
      ? (await db.query("select * from fp2.owner_support()")).rows[0]
      : null;
    return { company, sites, profile, notes, team, support, setup: setup() };
  });
}
export type Context = Awaited<ReturnType<typeof context>>;

// Everything the signed-in home, request and list screens show.
async function home(p: Args) {
  const actor = await identity();
  if (!actor) return null;
  const data = await transaction(actor, "read", async (db) => {
    const user = (
      await db.query("select * from fp2.members where id=$1", [actor])
    ).rows[0];
    if (!user) return;
    const jobs: Row[] = (
      await db.query(
        "select * from fp2.jobs order by (stage='Returned') desc,data->>'due',version desc",
      )
    ).rows;
    const history = (
      await db.query(
        "select a.actor,a.job,a.action,a.version,a.created,m.name,a.record->>'buyer' buyer,a.record->>'run' run from fp2.audit a join fp2.members m on a.actor=m.id order by created desc",
      )
    ).rows;
    const job = jobs.find((x) => x.id === p.id);
    const warnings: Record<string, string[]> = {};
    for (const r of jobs)
      if (
        r.stage !== "Released" &&
        (r.data.factorId || fuels(r.data).some((x) => x.reused))
      )
        warnings[r.id] = (await impacts(db, r, jobs)).map(
          (x) => x.description,
        );
    const runs = job
      ? (
          await db.query(
            "select version,created,record from fp2.audit where job=$1 and action='submit' order by version desc",
            [job.id],
          )
        ).rows
      : [];
    if (
      ["audit", "decisions"].includes(p.view || "") ||
      (p.id && user.role === "Owner")
    )
      history.push(
        ...(
          await db.query(
            "select d.reviewer actor,d.job,d.run,d.created,m.name,j.data->>'buyer' buyer,'Approved · '||(j.data->'questions'->>d.figure) as action from fp2.decisions d join fp2.jobs j on j.id=d.job join fp2.members m on m.id=d.reviewer",
          )
        ).rows,
      );
    if (p.view === "audit" && user.role === "Owner")
      history.push(
        ...(
          await db.query(
            "select c.actor,c.job,c.run,c.checked as created,m.name,j.data->>'buyer' buyer,'Checked '||c.file as action from fp2.checks c join fp2.jobs j on j.id=c.job join fp2.members m on m.id=c.actor",
          )
        ).rows,
      );
    const decisions = job?.data.run
      ? (
          await db.query(
            "select figure from fp2.decisions where job=$1 and run=$2",
            [job.id, job.data.run],
          )
        ).rows.map((x) => x.figure)
      : [];
    const access =
      job?.stage === "Released" && user.role === "Owner"
        ? (await db.query("select * from fp2.access_status($1)", [job.id]))
            .rows[0]
        : null;
    const events = access
      ? (
          await db.query(
            "select event,occurred from fp2.events where job=$1 order by occurred desc",
            [job!.id],
          )
        ).rows
      : [];
    const checked = job?.data.run
      ? (
          await db.query(
            "select file from fp2.checks where job=$1 and run=$2",
            [job.id, job.data.run],
          )
        ).rows.map((x) => x.file)
      : [];
    if (user.role === "Owner" && p.view === "audit")
      history.push(...(await db.query("select * from fp2.activity()")).rows);
    history.sort((a, b) => +b.created - +a.created);
    const checkedRows =
      user.role === "Reviewer"
        ? (
            await db.query(
              "select c.job,c.file from fp2.checks c join fp2.jobs j on j.id=c.job and (j.data->>'run')::int=c.run where j.stage='Review'",
            )
          ).rows
        : [];
    const decided =
      user.role === "Reviewer"
        ? (
            await db.query(
              "select d.job,d.figure from fp2.decisions d join fp2.jobs j on j.id=d.job and (j.data->>'run')::int=d.run where j.stage='Review'",
            )
          ).rows
        : [];
    const approved: number =
      user.role === "Reviewer"
        ? (
            await db.query(
              "select count(*)::int n from fp2.decisions where reviewer=$1 and created>=date_trunc('month',now())",
              [actor],
            )
          ).rows[0].n
        : 0;
    return {
      user,
      decided,
      approved,
      jobs,
      history,
      decisions,
      access,
      events,
      checked,
      checkedRows,
      warnings,
      runs,
    };
  });
  if (!data) return null;
  return { ...data, ctx: await context(actor) };
}
export type Home = NonNullable<Awaited<ReturnType<typeof home>>>;

// A buyer opening a shared report with their private code.
async function report(p: Args) {
  const session = (await cookies()).get("viewer")?.value;
  const reports = session ? await versions(session) : [];
  const result = reports.find((x) =>
    p.report === "1" ? x.original : x.id === p.report,
  );
  if (result)
    await pool.query("insert into fp2.events(job,event) values($1,$2)", [
      result.id,
      p.trace ? "Trace viewed" : "Report viewed",
    ]);
  return { reports, current: result?.id || null };
}

async function billing() {
  const actor = await identity();
  if (!actor) return [];
  const me = await transaction(
    actor,
    "billing",
    async (db) =>
      (await db.query("select fp2.org() company,fp2.kind() role")).rows[0],
  );
  if (me?.role !== "Owner") return [];
  return (
    await pool.query(
      "select * from fp2.orders where company=$1 and (paid is not null or due is not null) order by created desc",
      [me.company],
    )
  ).rows;
}

async function team() {
  const actor = await identity();
  if (!actor) return null;
  const members = await transaction(
    actor,
    "team",
    async (db) =>
      (
        await db.query(
          "select r.*,m.suspended from fp2.roster() r join fp2.members m using(id)",
        )
      ).rows,
  );
  if (!members.some((m) => m.id === actor && m.role === "Owner")) return null;
  const pending = (
    await pool.query(
      "select email,purpose,expires from fp2.account_links where creator=$1 and purpose<>'reset' and expires>now() order by issued",
      [actor],
    )
  ).rows;
  const company = await transaction(
    actor,
    "capacity",
    async (db) =>
      (
        await db.query(
          "select seats,analyst from fp2.companies where id=fp2.org()",
        )
      ).rows[0],
  );
  return { actor, members, pending, company, mail: mode() };
}

async function plans() {
  const actor = await identity();
  if (!actor) return [];
  return transaction(
    actor,
    "plans",
    async (db) =>
      (
        await db.query(
          "select p.id,p.created,p.data,m.name author from fp2.plans p join fp2.members m on m.id=p.actor order by p.created desc",
        )
      ).rows,
  );
}

// The order waiting for payment, from the checkout cookie.
async function checkout() {
  const order = (
    await pool.query(
      "select plan,amount,details->>'email' email from fp2.orders where id=$1 and paid is null and created>now()-interval '24 hours'",
      [(await cookies()).get("checkout")?.value],
    )
  ).rows[0];
  const open = payments(process.env.STRIPE_SECRET_KEY, local());
  return {
    order: order || null,
    simulate: open === "simulation",
    ready: open === "stripe",
  };
}

// Factors added by Footprove staff on top of the built-in catalogue.
async function rates() {
  return (
    await pool.query<{ id: string; fuel: string; unit: string }>(
      "select distinct on(fuel,unit) id,fuel,unit from fp2.effective_rates order by fuel,unit,starts desc",
    )
  ).rows;
}

// Footprove staff screens.
async function admin(p: Args) {
  const who = await staff();
  if (!who) return null;
  const view = p.view || "customers";
  const data = await ops(async (db) => {
    const rows = async (sql: string, params: string[] = []) =>
      (await db.query(sql, params)).rows;
    if (view === "quality")
      return { quality: await rows("select * from fp2.quality order by k") };
    if (view === "factors")
      return {
        sets: await rows("select * from fp2.library order by starts desc"),
        runs: await rows("select * from fp2.factor_runs"),
      };
    if (view === "audit")
      return {
        log: await rows(
          "select l.*,c.name from fp2.platform_log l left join fp2.customers c on c.id=l.company order by seq desc",
        ),
      };
    if (view === "staff")
      return {
        staff: await rows("select * from fp2.staff_logins($1)", [who.token]),
      };
    const customers = await rows("select * from fp2.customers order by name");
    if (view === "billing")
      return {
        customers,
        orders: await rows(
          "select i.*,coalesce(u.files,0) monthly from fp2.usage_invoices i left join fp2.month_usage u on u.company=i.company and u.month=date_trunc('month',i.created at time zone 'UTC')::date order by created desc",
        ),
      };
    if (view === "customer") {
      const c = customers.find((c) => c.id === p.id);
      return {
        customers,
        team: c
          ? await rows("select * from fp2.staff_team($1,$2)", [who.token, c.id])
          : [],
        pending: c
          ? await rows("select * from fp2.staff_pending($1,$2)", [
              who.token,
              c.id,
            ])
          : [],
        tickets: c
          ? await rows(
              "select * from fp2.support where company=$1 order by requested desc",
              [c.id],
            )
          : [],
      };
    }
    return { customers };
  });
  return { who: who.who, view, data };
}

async function support(p: Args) {
  const who = await staff();
  if (!who) return null;
  return ops(
    async (db) =>
      (
        await db.query(
          "select file_id from fp2.support_files($1,$2,null)",
          [p.ticket, who.token],
        )
      ).rows as { file_id: string }[],
  ).catch(() => null);
}

export const views: Record<string, (p: Args) => Promise<unknown>> = {
  home,
  report,
  billing,
  team,
  plans,
  checkout,
  rates,
  admin,
  support,
  setup: async () => setup(),
};

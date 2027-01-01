// Builds Footprove in an empty Supabase project and copies the local data into it.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { localOwner, supabaseOwnerUrl, usesLocal } from "./owner.mjs";

const scripts = [
  "phase1",
  "phase1-access",
  "phase2",
  "workspace",
  "platform",
  "completion",
  "protection",
  "director",
  "staff-roles",
  "staff-accounts",
  "direct-accounts",
];
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';

async function columns(db) {
  const { rows } = await db.query(`
    select c.relname as table, a.attname as column, a.attidentity as identity
    from pg_class c join pg_attribute a on a.attrelid=c.oid
    where c.relnamespace='fp2'::regnamespace and c.relkind='r'
      and a.attnum>0 and not a.attisdropped`);
  const tables = new Map();
  for (const r of rows) {
    const t = tables.get(r.table) || { columns: [], identity: null };
    t.columns.push(r.column);
    if (r.identity) t.identity = r.column;
    tables.set(r.table, t);
  }
  return tables;
}

// Parents before children, so every foreign key already has its row.
async function order(db, names) {
  const { rows } = await db.query(`
    select child.relname as child, parent.relname as parent
    from pg_constraint k
    join pg_class child on child.oid=k.conrelid
    join pg_class parent on parent.oid=k.confrelid
    where k.contype='f' and child.relnamespace='fp2'::regnamespace`);
  const done = [];
  const visit = (name) => {
    if (done.includes(name)) return;
    for (const r of rows)
      if (r.child === name && r.parent !== name) visit(r.parent);
    done.push(name);
  };
  names.forEach(visit);
  return done;
}

const fingerprint = async (db, table, list) =>
  (
    await db.query(
      `select count(*)::int as rows, md5(coalesce(string_agg(to_jsonb(t)::text,'' order by to_jsonb(t)::text),'')) as sum from (select ${list} from fp2.${quote(table)}) t`,
    )
  ).rows[0];

// An older local database may lack newer tables or columns; those keep their defaults.
async function copy(source, target) {
  const from = await columns(source),
    to = await columns(target);
  for (const [name, table] of from) {
    const missing = table.columns.filter(
      (c) => !to.get(name)?.columns.includes(c),
    );
    if (missing.length)
      throw Error(
        `fp2.${name} has columns the scripts do not create: ${missing}`,
      );
  }
  const names = await order(target, [...to.keys()]);
  await target.query("begin");
  await target.query("set local timezone='UTC'");
  for (const name of names)
    await target.query(`alter table fp2.${quote(name)} disable trigger user`);
  await target.query(
    "truncate " + names.map((n) => "fp2." + quote(n)).join(","),
  );
  const report = [];
  for (const name of names.filter((n) => from.has(n))) {
    const table = "fp2." + quote(name);
    const list = from.get(name).columns.map(quote).join(",");
    const identity = to.get(name).identity;
    const { rows } = await source.query(
      `select to_json(t)::text as row from ${table} t`,
    );
    for (const { row } of rows)
      await target.query(
        `insert into ${table}(${list}) ${identity ? "overriding system value " : ""}select ${list} from json_populate_record(null::${table},$1::json)`,
        [row],
      );
    if (identity && rows.length)
      await target.query(
        `select setval(pg_get_serial_sequence($1,$2),(select max(${quote(identity)}) from ${table}))`,
        ["fp2." + name, identity],
      );
    const before = await fingerprint(source, name, list),
      after = await fingerprint(target, name, list);
    if (before.rows !== after.rows || before.sum !== after.sum)
      throw Error(`Copy check failed for fp2.${name}`);
    report.push([name, after.rows]);
  }
  for (const name of names)
    await target.query(`alter table fp2.${quote(name)} enable trigger user`);
  await target.query("commit");
  return report;
}

// The pooler can take a few seconds to accept a new role.
async function checkLogin(connectionString) {
  for (let attempt = 1; ; attempt++) {
    const db = new pg.Client({ connectionString });
    try {
      await db.connect();
      await db.query("select count(*) from fp2.accounts");
      await db.query("begin");
      await db.query("set local role fp2_app");
      await db.query("rollback");
      return;
    } catch (e) {
      if (attempt === 6) throw e;
      await new Promise((r) => setTimeout(r, 5000));
    } finally {
      await db.end().catch(() => {});
    }
  }
}

export async function migrate(sourceConfig, targetUrl) {
  const source = new pg.Client(sourceConfig),
    target = new pg.Client({ connectionString: targetUrl });
  await source.connect();
  try {
    await source.query("begin isolation level repeatable read read only");
    await source.query("set local timezone='UTC'");
    await target.connect();
    const existing = await target.query(
      "select 1 from pg_namespace where nspname='fp2' union all select 1 from pg_roles where rolname in ('fp2_app','fp2_server','fp2_ops')",
    );
    if (existing.rowCount)
      throw Error(
        "This database already has Footprove tables or roles. Nothing was changed.",
      );
    try {
      for (const name of scripts)
        await target.query(
          readFileSync(`database/${name}.sql`, "utf8").replace(/^\uFEFF/, ""),
        );
      const report = await copy(source, target);
      const password = randomBytes(24).toString("hex");
      await target.query(`alter role fp2_server password '${password}'`);
      const app = new URL(targetUrl);
      const project = decodeURIComponent(app.username).split(".")[1];
      app.username = project ? "fp2_server." + project : "fp2_server";
      app.password = password;
      await checkLogin(app.toString());
      return { report, appUrl: app.toString() };
    } catch (e) {
      // Everything here was created by this run, so remove it and allow a retry.
      await target.query("rollback");
      await target.query("drop schema if exists fp2 cascade");
      await target.query("drop role if exists fp2_server, fp2_app, fp2_ops");
      throw e;
    }
  } finally {
    await source.end();
    await target.end().catch(() => {});
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  try {
    if (!usesLocal())
      throw Error(".env.local already points away from the local database.");
    const targetUrl = supabaseOwnerUrl();
    console.log("Creating tables in Supabase and copying your data...");
    const { report, appUrl } = await migrate(localOwner(), targetUrl);
    for (const [table, rows] of report)
      if (rows) console.log(`  ${table}: ${rows}`);
    const settings = readFileSync(".env.local", "utf8");
    copyFileSync(".env.local", ".env.local.before-supabase");
    writeFileSync(
      ".env.local",
      settings.replace(/^DATABASE_URL=.*$/m, () => "DATABASE_URL=" + appUrl),
    );
    console.log(
      "Done. Every table matches, and the app now uses Supabase. Restart the app.\nTo go back: copy .env.local.before-supabase over .env.local.",
    );
  } catch (e) {
    console.error("Not switched: " + e.message);
    process.exitCode = 1;
  }
}

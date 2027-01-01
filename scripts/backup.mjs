// Saves every Footprove table to one compressed file in backups/, and puts a
// backup back into an empty database.
//   npm run db:backup                       save the database the app uses now
//   npm run db:restore -- <file>            restore into RESTORE_DATABASE_URL
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { owner } from "./owner.mjs";

// The same order the database was built in. Restore runs them on an empty database.
export const scripts = [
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

// One fingerprint per table: the row count and an MD5 of the rows in byte order.
// Rows are kept as the database's own JSON text, so nothing is rounded or reformatted.
const digest = (rows) => {
  const h = createHash("md5");
  for (const row of rows.map((r) => Buffer.from(r)).sort(Buffer.compare))
    h.update(row);
  return h.digest("hex");
};
const tableSum = async (db, table, list) =>
  (
    await db.query(
      `select count(*)::int as rows, md5(coalesce(string_agg(r,'' order by r collate "C"),'')) as sum from (select to_json(t)::text as r from (select ${list} from fp2.${quote(table)}) t) x`,
    )
  ).rows[0];

async function tables(db) {
  const { rows } = await db.query(`
    select c.relname as table, a.attname as column, a.attidentity as identity
    from pg_class c join pg_attribute a on a.attrelid=c.oid
    where c.relnamespace='fp2'::regnamespace and c.relkind='r'
      and a.attnum>0 and not a.attisdropped
    order by c.relname, a.attnum`);
  const out = new Map();
  for (const r of rows) {
    const t = out.get(r.table) || { columns: [], identity: null };
    t.columns.push(r.column);
    if (r.identity) t.identity = r.column;
    out.set(r.table, t);
  }
  return out;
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

// Reads every table inside one snapshot and returns the file's bytes.
export async function backup(config) {
  const db = new pg.Client(config);
  await db.connect();
  try {
    await db.query("begin isolation level repeatable read read only");
    await db.query("set local timezone='UTC'");
    const data = { format: 1, created: new Date().toISOString(), tables: {} };
    for (const [name, t] of await tables(db)) {
      const list = t.columns.map(quote).join(",");
      const rows = (
        await db.query(
          `select to_json(t)::text as row from (select ${list} from fp2.${quote(name)}) t`,
        )
      ).rows.map((r) => r.row);
      const check = await tableSum(db, name, list);
      if (check.rows !== rows.length || check.sum !== digest(rows))
        throw Error(`fp2.${name} changed while it was read. Try again.`);
      data.tables[name] = {
        columns: t.columns,
        identity: t.identity,
        sum: check.sum,
        rows,
      };
    }
    await db.query("commit");
    return gzipSync(JSON.stringify(data));
  } finally {
    await db.end();
  }
}

// Opens a backup file and checks every table against its fingerprint.
export function read(bytes) {
  const data = JSON.parse(gunzipSync(bytes).toString("utf8"));
  if (data.format !== 1) throw Error("Unknown backup format.");
  for (const [name, t] of Object.entries(data.tables))
    if (digest(t.rows) !== t.sum)
      throw Error(`The backup copy of fp2.${name} is damaged.`);
  return data;
}

// Builds Footprove in an empty database and loads the backup into it.
export async function restore(bytes, config) {
  const data = read(bytes);
  const db = new pg.Client(config);
  await db.connect();
  try {
    const existing = await db.query(
      "select 1 from pg_namespace where nspname='fp2' union all select 1 from pg_roles where rolname in ('fp2_app','fp2_server','fp2_ops')",
    );
    if (existing.rowCount)
      throw Error(
        "This database already has Footprove tables or roles. Nothing was changed.",
      );
    try {
      for (const name of scripts)
        await db.query(
          readFileSync(`database/${name}.sql`, "utf8").replace(/^\uFEFF/, ""),
        );
      const to = await tables(db);
      for (const [name, t] of Object.entries(data.tables)) {
        const missing = t.columns.filter(
          (c) => !to.get(name)?.columns.includes(c),
        );
        if (missing.length)
          throw Error(`fp2.${name} has columns the scripts do not create: ${missing}`);
      }
      const names = await order(db, [...to.keys()]);
      await db.query("begin");
      await db.query("set local timezone='UTC'");
      for (const name of names)
        await db.query(`alter table fp2.${quote(name)} disable trigger user`);
      // The scripts add a little starter data; the backup replaces all of it.
      await db.query(
        "truncate " + names.map((n) => "fp2." + quote(n)).join(","),
      );
      const report = [];
      for (const name of names.filter((n) => data.tables[n])) {
        const t = data.tables[name],
          table = "fp2." + quote(name),
          list = t.columns.map(quote).join(","),
          identity = to.get(name).identity;
        for (const row of t.rows)
          await db.query(
            `insert into ${table}(${list}) ${identity ? "overriding system value " : ""}select ${list} from json_populate_record(null::${table},$1::json)`,
            [row],
          );
        if (identity && t.rows.length)
          await db.query(
            `select setval(pg_get_serial_sequence($1,$2),(select max(${quote(identity)}) from ${table}))`,
            ["fp2." + name, identity],
          );
        const check = await tableSum(db, name, list);
        if (check.rows !== t.rows.length || check.sum !== t.sum)
          throw Error(`Restore check failed for fp2.${name}`);
        report.push([name, t.rows.length]);
      }
      for (const name of names)
        await db.query(`alter table fp2.${quote(name)} enable trigger user`);
      await db.query("commit");
      return report;
    } catch (e) {
      // Everything here was created by this run, so remove it and allow a retry.
      await db.query("rollback");
      await db.query("drop schema if exists fp2 cascade");
      await db.query("drop role if exists fp2_server, fp2_app, fp2_ops");
      throw e;
    }
  } finally {
    await db.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  try {
    if (process.argv[2] === "restore") {
      const file = process.argv[3],
        target = process.env.RESTORE_DATABASE_URL;
      if (!file || !target)
        throw Error(
          "Give a backup file and set RESTORE_DATABASE_URL to an empty database.",
        );
      const report = await restore(readFileSync(file), {
        connectionString: target,
      });
      for (const [table, rows] of report)
        if (rows) console.log(`  ${table}: ${rows}`);
      // The app needs its own login, with a new password nobody has seen.
      const password = randomBytes(24).toString("hex");
      const db = new pg.Client({ connectionString: target });
      await db.connect();
      await db.query(`alter role fp2_server password '${password}'`);
      await db.end();
      const app = new URL(target);
      const project = decodeURIComponent(app.username).split(".")[1];
      app.username = project ? "fp2_server." + project : "fp2_server";
      app.password = password;
      writeFileSync(".env.local.restored", "DATABASE_URL=" + app + "\n", {
        mode: 0o600,
      });
      console.log(
        "Restored. Every table matches the backup. To use it, copy the DATABASE_URL line from .env.local.restored into .env.local.",
      );
    } else {
      console.log("Saving every table...");
      const bytes = await backup(owner());
      const data = read(bytes);
      mkdirSync("backups", { recursive: true });
      const name = join(
        "backups",
        "footprove-" +
          data.created.slice(0, 19).replaceAll(":", "").replace("T", "-") +
          ".json.gz",
      );
      writeFileSync(name, bytes, { mode: 0o600, flag: "wx" });
      read(readFileSync(name));
      const rows = Object.values(data.tables).reduce(
        (n, t) => n + t.rows.length,
        0,
      );
      console.log(
        `Saved ${Object.keys(data.tables).length} tables (${rows} rows) to ${name}, and checked it. Keep this file private: it holds the whole database.`,
      );
    }
  } catch (e) {
    console.error("Stopped: " + e.message);
    process.exitCode = 1;
  }
}

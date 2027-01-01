import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import pg from "pg";
import { usesLocal } from "./owner.mjs";
const mode = process.argv[2],
  root = resolve(".pgdata"),
  dir = resolve(root, "db");
const invoke = (name, ...args) =>
  execFileSync(
    resolve(
      process.env.PG_BIN ||
        "node_modules/@embedded-postgres/windows-x64/native/bin",
      name + ".exe",
    ),
    args,
    { windowsHide: true, stdio: "inherit" },
  );
const key = () => randomBytes(24).toString("hex");
const start = () => {
  if (!existsSync(dir)) throw Error("Run npm run db:init first.");
  if (existsSync(resolve(dir, "postmaster.pid"))) {
    try {
      invoke("pg_ctl", "-D", dir, "status");
      return;
    } catch {}
  }
  invoke(
    "pg_ctl",
    "-D",
    dir,
    "-l",
    resolve(root, "postgres.log"),
    "-o",
    "-h 127.0.0.1 -p 55472",
    "-w",
    "start",
  );
};
// npm run dev and npm start call this; skip it once the app uses a hosted database.
if (mode === "start") {
  if (usesLocal()) start();
}
else if (mode === "stop")
  invoke("pg_ctl", "-D", dir, "-m", "fast", "-w", "stop");
else if (mode === "init") {
  if (existsSync(root) || existsSync(".env.local"))
    throw Error("Existing local database or settings preserved.");
  mkdirSync(root);
  const owner = key(),
    pass = key(),
    pw = resolve(root, "owner-password");
  writeFileSync(pw, owner, { mode: 0o600, flag: "wx" });
  invoke(
    "initdb",
    "-D",
    dir,
    "-U",
    "postgres",
    "--pwfile=" + pw,
    "-A",
    "scram-sha-256",
    "--encoding=UTF8",
    "--locale=C",
  );
  start();
  const db = new pg.Client({
    connectionString:
      "postgresql://postgres:" + owner + "@127.0.0.1:55472/postgres",
  });
  await db.connect();
  try {
    await db.query(readFileSync("database/phase1.sql", "utf8"));
    await db.query(readFileSync("database/phase1-access.sql", "utf8"));
    await db.query(readFileSync("database/phase2.sql", "utf8"));

    await db.query("alter role fp2_server password '" + pass + "'");
    const company = randomUUID(),
      accounts = [];
    for (const [name, role] of [
      ["Dave Cole", "Owner"],
      ["Priya Shah", "Preparer"],
      ["Sam Reid", "Reviewer"],
    ]) {
      const id = randomUUID(),
        salt = key(),
        password = randomBytes(18).toString("base64url"),
        email = name.split(" ")[0].toLowerCase() + "@northbank.example";
      await db.query("insert into fp2.members values($1,$2,$3,$4)", [
        id,
        company,
        name,
        role,
      ]);
      await db.query("insert into fp2.accounts values($1,$2,$3,$4)", [
        id,
        email,
        salt,
        scryptSync(password, salt, 64),
      ]);
      accounts.push([role, email, password].join("  "));
    }
    await db.query(readFileSync("database/workspace.sql", "utf8"));
    await db.query(readFileSync("database/platform.sql", "utf8"));
  await db.query(readFileSync("database/completion.sql", "utf8"));
  await db.query(readFileSync("database/protection.sql", "utf8"));
  await db.query(readFileSync("database/director.sql", "utf8"));

  await db.query(readFileSync("database/staff-roles.sql", "utf8"));
  await db.query(readFileSync("database/staff-accounts.sql", "utf8"));
  await db.query(readFileSync("database/direct-accounts.sql", "utf8"));
    writeFileSync(resolve(root, "accounts.txt"), accounts.join("\n"), {
      mode: 0o600,
      flag: "wx",
    });
    writeFileSync(
      ".env.local",
      "APP_ORIGIN=http://127.0.0.1:4200\nDATABASE_URL=postgresql://fp2_server:" +
        pass +
        "@127.0.0.1:55472/postgres\n",
      { mode: 0o600, flag: "wx" },
    );
    console.log(
      "Local accounts saved in .pgdata/accounts.txt. Move the passwords to a private password manager.",
    );
  } finally {
    await db.end();
  }
}

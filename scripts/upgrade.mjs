import { readFileSync } from "node:fs";
import pg from "pg";
import { owner } from "./owner.mjs";
const db = new pg.Client(owner());
await db.connect();
try {
  await db.query(readFileSync("database/phase1-access.sql", "utf8"));
  await db.query(readFileSync("database/phase2.sql", "utf8"));
  await db.query(readFileSync("database/workspace.sql", "utf8"));
  await db.query(readFileSync("database/platform.sql", "utf8"));
  await db.query(readFileSync("database/completion.sql", "utf8"));
  await db.query(readFileSync("database/protection.sql", "utf8"));
  await db.query(readFileSync("database/director.sql", "utf8"));

  await db.query(readFileSync("database/staff-roles.sql", "utf8"));
  await db.query(readFileSync("database/staff-accounts.sql", "utf8"));
  await db.query(readFileSync("database/direct-accounts.sql", "utf8"));
  console.log("Account, access and platform controls ready");
} finally {
  await db.end();
}

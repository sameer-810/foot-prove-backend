import { cookies } from "next/headers";
import type { PoolClient } from "pg";
import { pool, hash, secret, attempts } from "./db";
import { promisify } from "node:util";
import { scrypt, timingSafeEqual } from "node:crypto";
// True when this email is an active platform admin login.
export async function isStaff(email: string) {
  return !!(
    await pool.query(
      "select 1 from fp2.staff where email=$1 and removed is null",
      [email.trim().toLowerCase()],
    )
  ).rowCount;
}
// Platform admin sign-in, used by both login pages. Returns the session key
// for the fp_ops cookie, or undefined when the email or password is wrong.
export async function staffLogin(
  raw: string,
  password: string,
  from: string,
) {
  const email = raw.trim().toLowerCase();
  const attempt = await attempts("staff", email, from);
  const user = (
    await pool.query(
      "select * from fp2.staff where email=$1 and removed is null",
      [email],
    )
  ).rows[0];
  const digest = (await promisify(scrypt)(
    password,
    user?.salt || secret(),
    64,
  )) as Buffer;
  if (!user || !timingSafeEqual(digest, user.digest)) {
    await attempt.failed();
    return;
  }
  await attempt.passed();
  const key = secret();
  await pool.query("delete from fp2.staff_sessions where expires<=now()");
  await pool.query(
    "insert into fp2.staff_sessions values($1,$2,now()+interval '4 hours')",
    [hash(key), email],
  );
  await ops((db) => log(db, email, "Signed in"));
  return key;
}
export async function staff() {
  const raw = (await cookies()).get("fp_ops")?.value;
  if (!raw) return;
  const token = hash(raw);
  const who = (
    await pool.query(
      "select fp2.staff_mail($1) as staff",
      [token],
    )
  ).rows[0]?.staff;
  if (who) return { who: String(who), token };
}
export async function ops<T>(fn: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query("begin");
    await db.query("set local role fp2_ops");
    await db.query("set local time zone 'UTC'");
    await db.query(`with expired as (update fp2.support set ended=coalesce(until_at,requested+interval '48 hours') where ended is null and coalesce(until_at,requested+interval '48 hours')<=now() returning company,approved)
 insert into fp2.platform_log(who,action,company) select 'System',case when approved is null then 'Support request expired' else 'Closed expired support access' end,company from expired`);
    const result = await fn(db);
    await db.query("commit");
    return result;
  } catch (e) {
    await db.query("rollback");
    throw e;
  } finally {
    db.release();
  }
}
export function log(
  db: PoolClient,
  who: string,
  action: string,
  company?: string,
) {
  return db.query(
    "insert into fp2.platform_log(who,action,company) values($1,$2,$3)",
    [who, action, company || null],
  );
}
export const units = ["L", "kg", "t", "m³", "kWh (gross)", "kWh (net)", "kWh"];
export type Rate = { fuel: string; unit: string; kg: number };
export const money = (amount: number) =>
  "£" +
  (amount / 100).toLocaleString("en-GB", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
export const stamp = (d: Date) =>
  d.toLocaleString("en-GB", {
    timeZone: "Europe/London",
    dateStyle: "medium",
    timeStyle: "short",
  });

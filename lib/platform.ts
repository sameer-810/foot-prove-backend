import { cookies } from "next/headers";
import type { PoolClient } from "pg";
import { pool, hash } from "./db";
export async function staff() {
  const raw = (await cookies()).get("fp_ops")?.value;
  if (!raw) return;
  const token = hash(raw);
  const who = (
    await pool.query(
      "select staff from fp2.staff_sessions where token=$1 and expires>now()",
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

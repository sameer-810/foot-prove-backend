import pg from "pg";
import { scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { createHash, randomBytes } from "node:crypto";
// PostgreSQL calendar dates have no offset. Keep them independent of the Windows time zone.
pg.types.setTypeParser(1082, (value: string) => value);
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 4,
});
export const secret = () => randomBytes(32).toString("hex");
export const hash = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
export const secure = {
  httpOnly: true,
  secure: process.env.APP_ORIGIN?.startsWith("https:"),
  sameSite: "lax" as const,
  path: "/",
};
export async function identity(): Promise<string | undefined> {
  const token = (await cookies()).get("fp2")?.value;
  if (!token) return;
  return (
    await pool.query(
      "select member from fp2.sessions where token=$1 and expires>now() and fp2.active(member)",
      [hash(token)],
    )
  ).rows[0]?.member;
}
// The address a request came from. Behind a host such as Vercel this is the
// visitor's address; on this computer every request shares one.
export const address = (req: Request) =>
  req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
  req.headers.get("x-real-ip") ||
  "direct";

// Five wrong passwords for one email, or twenty from one address, within 15
// minutes pause sign-in for that email or address. Checked before the password.
export async function attempts(kind: "user" | "staff", email: string, from: string) {
  const account = hash(kind + ":" + email.trim().toLowerCase()),
    origin = hash("ip:" + from);
  const count = (
    await pool.query(
      "select count(*) filter(where key=$1)::int account,count(*) filter(where key=$2)::int origin from fp2.login_failures where key in ($1,$2) and at>now()-interval '15 minutes'",
      [account, origin],
    )
  ).rows[0];
  if (count.account >= 5 || count.origin >= 20)
    throw new RangeError(
      "Too many failed attempts. Wait 15 minutes, or reset your password.",
    );
  return {
    failed: () =>
      pool.query(
        "with old as (delete from fp2.login_failures where at<now()-interval '1 day') insert into fp2.login_failures(key) values($1),($2)",
        [account, origin],
      ),
    passed: () =>
      pool.query("delete from fp2.login_failures where key=$1", [account]),
  };
}

export async function login(email: string, password: string, from: string) {
  const attempt = await attempts("user", email, from);
  const account = (
    await pool.query(
      "select * from fp2.accounts where email=$1 and fp2.active(member)",
      [email.toLowerCase()],
    )
  ).rows[0];
  const digest = (await promisify(scrypt)(
    password,
    account?.salt || secret(),
    64,
  )) as Buffer;
  if (!account || !timingSafeEqual(digest, account.digest)) {
    await attempt.failed();
    return;
  }
  await attempt.passed();
  const token = secret();
  await pool.query("delete from fp2.sessions where expires<=now()");
  await pool.query(
    "insert into fp2.sessions values($1,$2,now()+interval '8 hours')",
    [hash(token), account.member],
  );
  return token;
}
export async function logout() {
  const c = await cookies();
  await pool.query("delete from fp2.sessions where token=$1", [
    hash(c.get("fp2")?.value || ""),
  ]);
  await pool.query(
    "update fp2.links set session_hash=null,until_at=null where session_hash=$1",
    [hash(c.get("viewer")?.value || "")],
  );
}
export async function transaction<T>(
  actor: string,
  action: string,
  fn: (db: pg.PoolClient) => Promise<T>,
) {
  const db = await pool.connect();
  try {
    await db.query("begin");
    await db.query("set local role fp2_app");
    await db.query(
      "select set_config('fp.actor',$1,true),set_config('fp.action',$2,true)",
      [actor, action],
    );
    const data = await fn(db);
    await db.query("commit");
    return data;
  } catch (e) {
    await db.query("rollback");
    throw e;
  } finally {
    db.release();
  }
}

export async function versions(session: string) {
  return (
    await pool.query(
      `select j.id,j.data,j.id=src.id as original
 from fp2.links l join fp2.jobs src on src.id=l.job
 join fp2.jobs j on j.company=src.company and j.data->>'email'=src.data->>'email'
 and coalesce(j.data->>'series',j.id::text)=coalesce(src.data->>'series',src.id::text)
 join fp2.links access on access.job=j.id
 where l.session_hash=$1 and l.until_at>now() and l.revoked_at is null and l.valid_until>now()
 and src.stage='Released' and j.stage='Released' and access.revoked_at is null and access.valid_until>now()
 order by j.data->>'released' desc`,
      [hash(session)],
    )
  ).rows as { id: string; data: import("./ledger").Job; original: boolean }[];
}
export async function recipient(session: string, id?: string | null) {
  return (await versions(session)).find((x) =>
    id && id !== "1" ? x.id === id : x.original,
  );
}

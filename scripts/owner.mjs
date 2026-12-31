// Which database the app uses, and how to reach it as the owner.
import { existsSync, readFileSync } from "node:fs";

export const supabaseFile = ".env.supabase.local";
export const caFile = "database/supabase-ca.crt";
const isLocal = (host) => host === "127.0.0.1" || host === "localhost";

export function readEnv(file) {
  if (!existsSync(file)) return {};
  return Object.fromEntries(
    readFileSync(file, "utf8")
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)
      .map((line) => line.match(/^\s*([A-Z_]+)\s*=(.*)$/))
      .filter(Boolean)
      .map(([, key, value]) => [key, value.trim().replace(/^"(.*)"$/, "$1")]),
  );
}

export function usesLocal() {
  const value = readEnv(".env.local").DATABASE_URL;
  if (!value) return true;
  const url = new URL(value);
  return isLocal(url.hostname) && url.port === "55472";
}

export const localOwner = () => ({
  host: "127.0.0.1",
  port: 55472,
  database: "postgres",
  user: "postgres",
  password: readFileSync(".pgdata/owner-password", "utf8").trim(),
});

export function supabaseOwnerUrl() {
  const { SUPABASE_DB_URL, SUPABASE_DB_PASSWORD } = readEnv(supabaseFile);
  if (!SUPABASE_DB_URL)
    throw Error("Add SUPABASE_DB_URL to " + supabaseFile + " first.");
  // Supabase shows a placeholder such as [YOUR-PASSWORD] or [YOUR-DATABASE-PASSWORD].
  const url = new URL(SUPABASE_DB_URL.replace(/\[YOUR-[A-Z-]*PASSWORD\]/, ""));
  if (SUPABASE_DB_PASSWORD)
    url.password = encodeURIComponent(SUPABASE_DB_PASSWORD);
  if (!url.password)
    throw Error("Add SUPABASE_DB_PASSWORD to " + supabaseFile + " first.");
  if (url.port === "6543")
    throw Error(
      "That is the Transaction pooler. Copy the Session pooler string.",
    );
  if (!isLocal(url.hostname)) {
    if (!existsSync(caFile))
      throw Error("Save the Supabase SSL certificate as " + caFile + " first.");
    url.searchParams.set("sslmode", "verify-full");
    url.searchParams.set("sslrootcert", caFile);
  }
  return url.toString();
}

export const owner = () =>
  usesLocal() ? localOwner() : { connectionString: supabaseOwnerUrl() };

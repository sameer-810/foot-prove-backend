import { promisify } from "node:util";
import { scrypt } from "node:crypto";
import { pool, secret } from "./db";
// Creates or resets the platform admin named in the server settings
// (ADMIN_EMAIL and ADMIN_PASSWORD, e.g. in Render > Environment). The password
// is applied only when that setting changes; a password changed on the
// website is kept until then.
export async function applyEnvAdmin() {
  const email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase(),
    password = process.env.ADMIN_PASSWORD || "";
  if (!email || !password) return;
  if (password.length < 12) {
    console.warn("ADMIN_PASSWORD must be at least 12 characters. Not applied.");
    return;
  }
  const run = promisify(scrypt);
  const salt = secret();
  const digest = (await run(password, salt, 64)) as Buffer;
  const marker = ((await run(password, "render:" + email, 64)) as Buffer).toString("hex");
  const changed = (
    await pool.query("select fp2.env_admin_apply($1,$2,$3,$4) as changed", [
      email,
      salt,
      digest,
      marker,
    ])
  ).rows[0].changed;
  if (changed) console.log("Platform admin " + email + " set from ADMIN_PASSWORD.");
}

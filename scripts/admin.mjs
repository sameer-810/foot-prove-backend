import { writeFileSync, existsSync } from "node:fs";
import { randomBytes, scryptSync } from "node:crypto";
import pg from "pg";
import { owner } from "./owner.mjs";
const db = new pg.Client(owner());
// npm run admin:init                      the default local admin
// npm run admin:init -- you@company.com   a staff login for that email
const given = (process.argv[2] || "").trim().toLowerCase();
if (given && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(given))
  throw Error("Give a valid email address.");
const file = given
  ? ".pgdata/platform-admin-" + given.replace(/[^a-z0-9.@-]/g, "_") + ".txt"
  : ".pgdata/platform-admin.txt";
await db.connect();
try {
  const email = given || "admin@footprove.example";
  if (
    !(await db.query("select 1 from fp2.staff where email=$1", [email]))
      .rowCount
  ) {
    if (existsSync(file))
      throw Error(
        "Existing credentials file found. Move it to a safe location first.",
      );
    const salt = randomBytes(24).toString("hex"),
      pass = randomBytes(21).toString("base64url");
    await db.query("begin");
    await db.query("insert into fp2.staff values($1,$2,$3)", [
      email,
      salt,
      scryptSync(pass, salt, 64),
    ]);
    writeFileSync(
      file,
      "Footprove platform administrator\n" +
        (process.env.APP_ORIGIN || "http://127.0.0.1:4200") +
        "/admin\n" +
        email +
        "\n" +
        pass +
        "\n",
      { flag: "wx", mode: 0o600 },
    );
    await db.query("commit");
    console.log(
      "Platform admin " + email + " created. Move " + file + " into a password manager.",
    );
  } else console.log("Platform admin " + email + " already exists.");
} finally {
  await db.end();
}

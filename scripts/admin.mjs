import { writeFileSync, existsSync } from "node:fs";
import { randomBytes, scryptSync } from "node:crypto";
import pg from "pg";
import { owner } from "./owner.mjs";
const db = new pg.Client(owner());
const file = ".pgdata/platform-admin.txt";
await db.connect();
try {
  const email = "admin@footprove.example";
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
      "Footprove local platform administrator\nhttp://127.0.0.1:4200/admin\n" +
        email +
        "\n" +
        pass +
        "\n",
      { flag: "wx", mode: 0o600 },
    );
    await db.query("commit");
    console.log(
      "Local admin created. Move .pgdata/platform-admin.txt into a password manager.",
    );
  } else console.log("Local platform admin already exists.");
} finally {
  await db.end();
}

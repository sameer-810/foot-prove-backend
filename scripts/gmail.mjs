import { readFileSync, writeFileSync } from "node:fs";
import nodemailer from "nodemailer";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
const settings = readFileSync(".env.local", "utf8");
const input = createInterface({ input: process.stdin, output: process.stdout });
const user = (
  await input.question("Gmail or Workspace sender address: ")
).trim();
input.close();
if (!/^[a-z0-9_+.-]+@[a-z0-9.-]+\.[a-z]+$/i.test(user))
  throw Error("Use one valid Gmail or Workspace email address.");
if (!process.stdin.isTTY)
  throw Error("Use an interactive PowerShell terminal.");
const hidden = createInterface({
  input: process.stdin,
  output: new Writable({
    write(_c, _e, done) {
      done();
    },
  }),
  terminal: true,
});
process.stdout.write("Google app password (hidden, not your usual password): ");
const pass = (await hidden.question("")).replace(/\s/g, "");
hidden.close();
console.log();
if (!/^[a-zA-Z0-9]{16}$/.test(pass))
  throw Error("Use the 16-character Google app password.");
const smtp = nodemailer.createTransport({
  host: "smtp.gmail.com",
  port: 465,
  secure: true,
  auth: { user, pass },
  connectionTimeout: 10000,
  socketTimeout: 15000,
});
try {
  await smtp.verify();
  const next = settings
    .split(/\r?\n/)
    .filter((s) => !/^\s*(MAIL_MODE|GMAIL_USER|GMAIL_APP_PASSWORD)\s*=/.test(s))
    .join("\n")
    .trimEnd();
  writeFileSync(
    ".env.local",
    next +
      "\nMAIL_MODE=gmail\nGMAIL_USER=" +
      user +
      "\nGMAIL_APP_PASSWORD=" +
      pass +
      "\n",
    { mode: 0o600 },
  );
  console.log(
    "Gmail verified. Restart Footprove. Use a new request with a real recipient email.",
  );
} catch {
  console.error(
    "Setup failed. Check your connection, app password and Workspace policy.",
  );
  process.exitCode = 1;
} finally {
  smtp.close();
}

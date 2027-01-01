import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import nodemailer from "nodemailer";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { gmailTransport, publicOrigin, replaceSettings } from "../lib/gmail-config.mjs";

const file = fileURLToPath(new URL("../.env.local", import.meta.url));
const command = process.argv[2] || "setup";
let smtp;
try {
  if (!["setup", "--check", "--test"].includes(command)) throw new RangeError("Use mail:setup, mail:check or mail:test.");
  const settings = existsSync(file) ? readFileSync(file, "utf8") : "";
  const env = { ...parseEnv(settings), ...process.env };
  const origin = publicOrigin(env.APP_ORIGIN);
  let user = env.GMAIL_USER || "", pass = env.GMAIL_APP_PASSWORD || "";
  if (command === "setup") {
    if (!process.stdin.isTTY) throw new RangeError("Run mail:setup in your own interactive PowerShell terminal.");
    const input = createInterface({ input: process.stdin, output: process.stdout });
    try { user = (await input.question("Gmail or Workspace sender address: ")).trim(); }
    finally { input.close(); }
    const hidden = createInterface({ input: process.stdin, output: new Writable({ write(_c, _e, done) { done(); } }), terminal: true });
    process.stdout.write("Google app password (hidden, not your normal password): ");
    try { pass = (await hidden.question("")).replace(/\s/g, ""); }
    finally { hidden.close(); console.log(); }
  } else if (env.MAIL_MODE !== "gmail") {
    throw new RangeError("Gmail sending is not enabled. Run mail:setup first.");
  }
  smtp = nodemailer.createTransport(gmailTransport(user, pass));
  await smtp.verify();
  if (command === "setup") {
    writeFileSync(file, replaceSettings(settings, { MAIL_MODE: "gmail", GMAIL_USER: user, GMAIL_APP_PASSWORD: pass }), { mode: 0o600 });
    console.log("Gmail verified and saved privately. Restart the backend. Run npm.cmd run mail:test to send a test to this mailbox.");
  } else if (command === "--test") {
    const result = await smtp.sendMail({
      from: { name: "Footprove", address: user }, to: { name: "", address: user },
      subject: "Footprove email connection test",
      text: "Footprove can send through this mailbox.\nWebsite: " + origin + "\n" +
        (origin.startsWith("http:") ? "This local website opens only on the computer running Footprove.\n" : "") +
        "This is a connection test. No report or account access is included.",
    });
    if (result.accepted.length !== 1) throw new RangeError("Gmail did not accept the test email.");
    console.log("Gmail accepted the test message for your sender mailbox. Check Inbox and Spam; SMTP acceptance does not confirm inbox delivery.");
  } else console.log("Gmail authentication and SMTP connection passed. No email was sent.");
  if (origin.startsWith("http:")) console.log("Local testing only: external recipients need a public HTTPS APP_ORIGIN.");
} catch (e) {
  // Never print SMTP objects: they may contain account or authentication data.
  console.error(e instanceof RangeError ? e.message : "Gmail setup failed. Check file access, the app password, 2-Step Verification, Workspace policy and access to SMTP port 465.");
  process.exitCode = 1;
} finally { smtp?.close(); }

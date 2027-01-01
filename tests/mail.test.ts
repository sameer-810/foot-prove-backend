import test from "node:test";
import assert from "node:assert/strict";
import nodemailer from "nodemailer";
import { deliver, accountMail, staffMail } from "../lib/mail";
import { gmailTransport, publicOrigin, replaceSettings } from "../lib/gmail-config.mjs";

test("Gmail configuration requires an app password and preserves unrelated settings", () => {
  const options = gmailTransport("sender@gmail.com", "abcd efgh ijkl mnop");
  assert.equal(options.auth.pass, "abcdefghijklmnop");
  assert.equal(options.secure, true);
  assert.equal(options.port, 465);
  for (const user of ["two@gmail.com,other@gmail.com", "demo@footprove.example", "bad\r\nBcc:x@gmail.com"])
    assert.throws(() => gmailTransport(user, "abcdefghijklmnop"));
  assert.throws(() => gmailTransport("sender@gmail.com", "normal-password"));
  assert.equal(publicOrigin("https://app.footprove.example/"), "https://app.footprove.example");
  assert.equal(publicOrigin("http://127.0.0.1:4200"), "http://127.0.0.1:4200");
  for (const value of [undefined, "http://public.example", "https://example.com/path", "https://user:pass@example.com"])
    assert.throws(() => publicOrigin(value));
  assert.equal(replaceSettings("DATABASE_URL=preserve\r\nMAIL_MODE=console\r\nexport MAIL_MODE=test\r\n# keep me\r\n", { MAIL_MODE: "gmail" }),
    "DATABASE_URL=preserve\n# keep me\nMAIL_MODE=gmail\n");
});

test("Mail templates escape organisation names, include private links and close SMTP on failure", async (t) => {
  const before = { APP_ORIGIN: process.env.APP_ORIGIN, MAIL_MODE: process.env.MAIL_MODE };
  process.env.APP_ORIGIN = "http://127.0.0.1:4281";
  process.env.MAIL_MODE = "test";
  t.after(() => { for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const sent: Record<string, unknown>[] = [];
  let fail = false, closed = 0;
  t.mock.method(nodemailer, "createTransport", (() => ({
    sendMail: async (mail: Record<string, unknown>) => {
      if (fail) throw Error("SMTP unavailable");
      sent.push(mail); return { accepted: ["recipient@footprove.example"] };
    },
    close: () => { closed++; },
  })) as typeof nodemailer.createTransport);
  const link = "http://127.0.0.1:4281/?invite=1#private-token";
  await deliver("recipient@footprove.example", { org: '<img src=x onerror="bad">', link, message: "<b>Private</b>", start: "2026-01-01", end: "2026-12-31" });
  assert.match(String(sent[0].html), /&lt;img/);
  assert.doesNotMatch(String(sent[0].html), /<img|<b>Private/);
  assert.match(String(sent[0].text), /only opens on the computer/);
  assert(String(sent[0].text).includes(link));
  await deliver("recipient@footprove.example", { code: "123456" });
  assert.match(String(sent[1].text), /123456/);
  assert.match(String(sent[1].text), /10 minutes/);
  await accountMail("recipient@footprove.example", "reset", "https://app.example/?view=join#token");
  assert.match(String(sent[2].text), /30 minutes/);
  await accountMail("recipient@footprove.example", "Preparer", "https://app.example/?view=join#token");
  assert.match(String(sent[3].text), /48 hours/);
  await staffMail("recipient@footprove.example", "Request returned", "request-id");
  assert.match(String(sent[4].text), /\?id=request-id/);
  fail = true;
  await assert.rejects(deliver("recipient@footprove.example", { code: "234567" }), /Email delivery failed/);
  assert.equal(closed, 6);
  process.env.MAIL_MODE = "gmail";
  await assert.rejects(deliver("recipient@footprove.example", { code: "234567" }), /real inbox/);
});

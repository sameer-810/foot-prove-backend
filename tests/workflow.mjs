import { platform } from "./platform.mjs";
import { checkMailQueue } from "./mail-workflow.mjs";
import { backup, read, restore } from "../scripts/backup.mjs";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { scryptSync } from "node:crypto";

import { SMTPServer } from "smtp-server";
import { once } from "node:events";
import pg from "pg";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
const root = mkdtempSync(join(tmpdir(), "fp2-test-"));
const run = (exe, ...args) =>
  execFileSync(
    resolve(
      process.env.PG_BIN ||
        "node_modules/@embedded-postgres/windows-x64/native/bin",
      exe + ".exe",
    ),
    args,
    { windowsHide: true, stdio: "inherit" },
  );
const pw = randomUUID(),
  url = "postgresql://postgres:" + pw + "@127.0.0.1:55473/postgres";
writeFileSync(join(root, "password"), pw);
run(
  "initdb",
  "-D",
  join(root, "db"),
  "-U",
  "postgres",
  "--pwfile=" + join(root, "password"),
  "-A",
  "scram-sha-256",
  "--encoding=UTF8",
  "--locale=C",
);
run(
  "pg_ctl",
  "-D",
  join(root, "db"),
  "-l",
  join(root, "log"),
  "-o",
  "-h 127.0.0.1 -p 55473",
  "-w",
  "start",
);
const db = new pg.Client({ connectionString: url });
const users = {
  dave: randomUUID(),
  priya: randomUUID(),
  sam: randomUUID(),
  other: randomUUID(),
};
const messages = [];
let rejectNext = false;
const smtp = new SMTPServer({
  disabledCommands: ["AUTH", "STARTTLS"],
  authOptional: true,
  onData(stream, session, cb) {
    let raw = "";
    stream.on("data", (b) => (raw += b.toString()));
    stream.on("end", () => {
      if (rejectNext) {
        rejectNext = false;
        return cb(new Error("Delivery rejected"));
      }
      messages.push(raw.replace(/=\r?\n/g, "").replaceAll("=3D", "="));
      cb();
    });
  },
});
smtp.listen(0, "127.0.0.1");
await once(smtp.server, "listening");
let browser,
  server,
  site,
  log = "";
try {
  await db.connect();
  await db.query(
    readFileSync("database/phase1.sql", "utf8").replace(/^\uFEFF/, ""),
  );
  const company = randomUUID();
  for (const [i, id] of Object.values(users).entries())
    await db.query("insert into fp2.members values($1,$2,$3,$4)", [
      id,
      i === 3 ? randomUUID() : company,
      ["Dave Cole", "Priya Shah", "Sam Reid", "Other"][i],
      ["Owner", "Preparer", "Reviewer", "Owner"][i],
    ]);
  for (const [name, id] of Object.entries(users)) {
    const salt = randomUUID();
    await db.query("insert into fp2.accounts values($1,$2,$3,$4)", [
      id,
      name + "@northbank.example",
      salt,
      scryptSync("test-only-password", salt, 64),
    ]);
  }
  await db.query(readFileSync("database/phase1-access.sql", "utf8"));
  await db.query(readFileSync("database/phase2.sql", "utf8"));
  await db.query(readFileSync("database/workspace.sql", "utf8"));
  await db.query(readFileSync("database/platform.sql", "utf8"));
  await db.query(readFileSync("database/completion.sql", "utf8"));
  await db.query(readFileSync("database/protection.sql", "utf8"));
  await db.query(readFileSync("database/director.sql", "utf8"));
  await db.query(readFileSync("database/staff-roles.sql", "utf8"));
  await db.query(readFileSync("database/staff-accounts.sql", "utf8"));
  await db.query(readFileSync("database/direct-accounts.sql", "utf8"));
  // Existing installations receive only these function changes; applying twice is safe.
  await db.query(readFileSync("database/workflow-mail-upgrade.sql", "utf8"));
  await db.query(readFileSync("database/workflow-mail-upgrade.sql", "utf8"));
  await db.query(readFileSync("database/launch-upgrade.sql", "utf8"));
  await db.query(readFileSync("database/launch-upgrade.sql", "utf8"));
  execFileSync(process.execPath, ["--import", "tsx", "tests/checkout-integration.ts"], {
    windowsHide: true, stdio: "inherit", env: { ...process.env, FOOTPROVE_TEST_DATABASE: url },
  });
  execFileSync(process.execPath, ["--import", "tsx", "tests/billing-integration.ts"], {
    windowsHide: true, stdio: "inherit", env: { ...process.env, FOOTPROVE_TEST_DATABASE: url },
  });
  await db.query("alter role fp2_server password '" + pw + "'");
  // The frontend (the website, port 4281) passes forms to the backend (port 4282)
  // and reads every screen's data from it, as on Vercel and Render.
  const origin = "http://127.0.0.1:4281",
    backendURL = "http://127.0.0.1:4282",
    internal = randomUUID() + randomUUID();
  const frontendDir = resolve(process.env.FRONTEND_DIR || "../frontend");
  // The frontend's forwarding address is fixed at build time, so build a test copy.
  const siteEnv = {
    APP_ORIGIN: origin,
    BACKEND_URL: backendURL,
    INTERNAL_KEY: internal,
    MAIL_MODE: "console", // Intentionally differs: UI must use the backend's mode.
    DATABASE_URL: "",
    NEXT_DIST_DIR: ".next-test",
  };
  execFileSync(
    process.execPath,
    [resolve(frontendDir, "node_modules/next/dist/bin/next"), "build", "--webpack"],
    { cwd: frontendDir, windowsHide: true, stdio: "ignore", env: { ...process.env, ...siteEnv } },
  );
  const start = (cwd, port, env, name) => {
    const child = spawn(
      process.execPath,
      [resolve(cwd, "node_modules/next/dist/bin/next"), "start", "-p", port, "-H", "127.0.0.1"],
      { cwd, windowsHide: true, env: { ...process.env, ...env } },
    );
    child.stdout.on("data", (s) => (log += name + ": " + s));
    child.stderr.on("data", (s) => console.error(name + ": " + String(s)));
    return child;
  };
  server = start(
    process.cwd(),
    "4282",
    {
      APP_ORIGIN: origin,
      INTERNAL_KEY: internal,
      MAIL_MODE: "test",
      STRIPE_SECRET_KEY: "",
      ADMIN_EMAIL: "render-admin@footprove.example",
      ADMIN_PASSWORD: "render-admin-test-pass",
      TEST_MAIL_PORT: String(smtp.server.address().port),
      DATABASE_URL: url.replace("//postgres:", "//fp2_server:"),
    },
    "backend",
  );
  site = start(frontendDir, "4281", siteEnv, "frontend");

  for (let i = 0; i < 100 && (log.match(/Ready/g) || []).length < 2; i++)
    await new Promise((r) => setTimeout(r, 200));
  // The backend refuses data requests without the shared key.
  assert.equal(
    (await fetch(backendURL + "/api/view/home", { method: "POST", body: "{}" })).status,
    403,
  );
  assert.equal(await (await fetch(backendURL + "/health")).text(), "OK");  browser = await chromium.launch({
    executablePath:
      process.env.FOOTPROVE_BROWSER_PATH ||
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    headless: true,
  });
  async function page(name) {
    const p = await browser.newPage();
    p.setDefaultTimeout(20000);
    p.setDefaultNavigationTimeout(60000);
    // Pages stream behind app/loading.tsx, so wait for the real content.
    const goto = p.goto.bind(p);
    p.goto = async (...args) => {
      const response = await goto(...args);
      await p.getByText("Loading your workspace…").waitFor({ state: "hidden" });
      return response;
    };
    if (name) {
      await p.goto(origin);
      await p.fill("[name=email]", name + "@northbank.example");
      await p.fill("[name=password]", "test-only-password");
      await click(p, "login");
    }
    return p;
  }
  async function click(p, action) {
    await p.locator("button[value=" + action + "]").waitFor();
    await Promise.all([
      p.waitForNavigation(),
      p.locator('button[value="' + action + '"]').click(),
    ]);
    await p.locator("h1").first().waitFor();
    if (p.url().includes("error=")) throw Error(decodeURIComponent(p.url()));
  }
  const signup = await page(null);
  await signup.goto(origin + "/?view=signup");
  for (const [k, v] of Object.entries({
    name: "Test Owner",
    company: "Test Company",
    email: "new-owner@company.example",
    password: "test-only-password",
  }))
    await signup.fill("[name=" + k + "]", v);
  await signup.check("[name=plan][value=pilot]");
  await click(signup, "signup");
  await click(signup, "pay");
  await signup.fill("[name=site]", "North depot");
  await signup.fill("[name=address]", "Unit 1");
  await click(signup, "company");
  await signup.goto(origin + "/?view=billing");
  await click(signup, "upgrade");
  await click(signup, "pay");
  await signup.getByText("Annual subscription", { exact: true }).waitFor();
  assert.equal(await signup.locator("a[href*='invoice=']").count(), 2);
  await signup.goto(origin + "/?view=sites");
  await signup.getByText("North depot", { exact: true }).waitFor();
  console.log("PASS: local checkout, setup, sites, upgrade and invoices");
  const d = await page("dave"),
    p = await page("priya"),
    s = await page("sam"),
    o = await page("other"),
    h = await page(null);
  async function checkLayout(page, name) {
    await page.locator("h1").first().waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 820 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      );
      assert.equal(overflow, 0, name + " at " + width);
    }
    if (
      process.env.GUIDE &&
      (process.env.GUIDE === "1" ||
        (process.env.GUIDE === "admin" && name.startsWith("admin-")) ||
        process.env.GUIDE === name)
    )
      await page.screenshot({
        path: ".test-guide/" + name + ".png",
        fullPage: true,
      });
  }
  async function create(fuel = "demo", unit = "L") {
    await d.goto(origin + "/?view=new");
    for (const [k, v] of Object.entries({
      buyer: "Harbour Build Group",
      email: "helen.ward@harbour.example",
      start: "2026-04-01",
      end: "2027-03-31",
      due: "2027-05-31",
    })) {
      const input = d.locator("[name=" + k + "]");
      assert.equal(await input.inputValue(), "");
      await input.fill(v);
    }
    await d.selectOption("[name=fuel]", fuel);
    await d.selectOption("[name=unit]", unit);
    if (fuel === "demo") {
      await d.setInputFiles(
        "[name=attachment]",
        "sample-statements/sample-1.pdf",
      );
      await checkLayout(d, "newform");
    }
    if (await d.locator("select[name=scope]").count()) {
      await d.selectOption("[name=scope]", "Head office");
      await d.check("[name=allowReuse]");
    }
    await click(d, "create");
    return d.url();
  }
  await platform({
    db,
    company,
    origin,
    page,
    click,
    create,
    d,
    p,
    checkLayout,
    messages,
  });
  const path = await create(),
    id = new URL(path).searchParams.get("id");
  const attachment = await d
    .locator('a[href*="/file?id="]')
    .first()
    .getAttribute("href");
  const buyerCopy = await d.request.get(origin + attachment);
  assert.equal(buyerCopy.status(), 200);
  assert.notDeepEqual(
    await buyerCopy.body(),
    readFileSync("sample-statements/sample-1.pdf"),
  );
  const stored = await db.query("select content from fp2.files where job=$1", [
    id,
  ]);
  assert.deepEqual(stored.rows[0].content, await buyerCopy.body());
  assert.equal((await o.request.get(origin + attachment)).status(), 404);
  await o.goto(path);
  await o.locator("h1").first().waitFor();
  assert(!(await o.innerText("body")).includes("Harbour"));
  await p.goto(path + "&view=upload");
  await click(p, "sample");
  assert.match(await p.innerText("body"), /48,305/);
  await p.goto(path + "&view=estimate");
  await p.fill("[name=reason]", "Missing July statement");
  await click(p, "estimate");
  assert.match(await p.innerText("body"), /132.0/);
  await p.goto(path + "&view=answers");
  await p.fill("[name=answer]", "Missing fuel was estimated.");
  await click(p, "submit");
  const forbidden = await p.request.post(origin + "/action", {
    headers: { Origin: origin },
    form: { id, action: "approve", version: "4" },
    maxRedirects: 0,
  });
  assert.match(forbidden.headers().location, /error=/);
  await s.goto(path);
  await s.getByRole("link", { name: "Return with a comment" }).click();
  await s.fill("[name=comment]", "Please explain the gap");
  await click(s, "return");
  await p.goto(path + "&view=answers");
  await p.locator("textarea[name=answer]").waitFor();
  assert.match(await p.innerText("body"), /Please explain/);
  await p.fill("[name=answer]", "31 days at the average evidenced rate.");
  await click(p, "submit");
  await s.goto(path);
  await Promise.all([
    s.waitForNavigation(),
    s.locator("button[value=figure]").first().click(),
  ]);
  await s.locator("button[value=figure]").first().waitFor();
  assert.equal(await s.locator("button[value=figure]").count(), 4);
  await checkLayout(s, "partial");
  await click(s, "approve");
  await d.goto(path);
  await d.check("[name=confirm]");
  assert.doesNotMatch(await d.innerText("body"), /Preview only\. No email/);
  rejectNext = true;
  await assert.rejects(click(d, "release"), /Email delivery failed/);
  assert.equal(
    (await db.query("select stage from fp2.jobs where id=$1", [id])).rows[0]
      .stage,
    "Approved",
  );
  await d.goto(path);
  await d.check("[name=confirm]");
  await d.fill("[name=days]", "7");
  await checkLayout(d, "sendform");
  await click(d, "release");
  assert.equal(messages.length, 1);
  const link = messages[0].match(
    /http:\/\/127.0.0.1:4281\/\?invite=1#[a-f0-9]{64}/,
  )[0];
  await h.goto(link);
  rejectNext = true;
  await assert.rejects(click(h, "code"), /Email delivery failed/);
  await h.goto(link);
  await click(h, "code");
  assert.equal(messages.length, 2);
  const code = messages[1].match(/Report code (\d+)/)[1];
  await h.fill("[name=code]", code);
  await click(h, "open");
  await checkLayout(h, "buyerreport");
  assert.equal((await h.request.get(origin + attachment)).status(), 404);
  const pdf = origin + "/download?format=pdf";
  assert.equal(
    (await (await h.request.get(pdf)).body()).subarray(0, 4).toString(),
    "%PDF",
  );
  assert.match(
    await (await h.request.get(origin + "/download?format=csv")).text(),
    /52788/,
  );
  await h.getByRole("link", { name: "Download", exact: true }).click();
  await h.getByRole("heading", { name: "Download", exact: true }).waitFor();
  await checkLayout(h, "phase3-download-pack");
  await h.goto(origin + "/?report=1");
  await h.screenshot({ path: ".test-report.png" });
  await h.locator('a[href*="trace="]').first().click();
  await h.getByRole("heading", { name: /comes from/ }).waitFor();
  const trace = await h.innerText("body");
  assert.match(trace, /52,788/);
  assert.match(trace, /132.0/);
  assert(!trace.includes("Please explain"));
  assert.equal(
    (await h.request.get(origin + "/file?file=sample-1")).status(),
    404,
  );
  await p.goto(path);
  await p.getByText("Correct a record", { exact: true }).click();
  await p.fill("[name=reason]", "Statement 5 arrived");
  await click(p, "correct");
  const correction = p.url();
  await p.goto(correction + "&view=upload");
  const { PDFDocument } = await import("pdf-lib");
  const source = await PDFDocument.create();
  const sheet = source.addPage();
  sheet.drawText("15 Jul 2026 to 14 Aug 2026", { x: 40, y: 650 });
  sheet.drawText("Total diesel 4,300 L", { x: 40, y: 580 });
  await p.setInputFiles("[name=files]", {
    name: "fifth.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await source.save()),
  });
  await p.fill("[name=site]", "Head office");
  await p.fill("[name=supplier]", "Test");
  await p.check("[name=redacted]");
  await click(p, "upload");
  await p.getByText("Enter values →", { exact: true }).last().click();
  assert.equal(await p.inputValue("[name=litres]"), "4300");
  assert.equal(await p.inputValue("[name=start]"), "2026-07-15");
  await p.fill("[name=number]", "MF-2026-07");
  await click(p, "saveLater");
  await p.getByText("Enter values →", { exact: true }).last().click();
  assert.equal(await p.inputValue("[name=number]"), "MF-2026-07");
  await click(p, "entry");
  await p.goto(correction + "&view=answers");
  await p.fill("[name=answer]", "Complete coverage");
  await click(p, "submit");
  await s.goto(correction);
  await s.locator("h1").first().waitFor();
  assert.match(await s.innerText("body"), /-183 L/);
  assert.match(await s.innerText("body"), /-31 days/);
  await checkLayout(s, "phase3-correction");
  await click(s, "approve");
  await d.goto(correction);
  await d.check("[name=confirm]");
  await click(d, "release");
  await h.goto(origin + "/?report=1");
  await h.getByText("Open Release 2").click();
  await h.getByText("Release 2,", { exact: false }).waitFor();
  assert.match(await h.innerText("body"), /131.5/);
  assert.match(
    await (await h.request.get(origin + "/download?format=csv")).text(),
    /52788/,
  );
  await h.getByText("Compare with Release 1", { exact: true }).click();
  assert.match(await h.innerText("body"), /-0.5 t CO₂e/);
  await checkLayout(h, "phase3-release-comparison");
  console.log(
    "PASS: automatic extraction, independent correction review and buyer comparison",
  );
  await db.query("begin");
  await db.query("set local role fp2_app");
  await db.query("select set_config('fp.actor',$1,true)", [users.dave]);
  assert.equal(
    (await db.query("update fp2.jobs set stage='Draft' where id=$1", [id]))
      .rowCount,
    0,
  );
  await db.query("rollback");
  await d.goto(path);
  await checkLayout(d, "history");
  await db.query("update fp2.links set valid_until=now() where job=$1", [id]);
  assert.equal((await h.request.get(pdf)).status(), 404);
  await db.query(
    "update fp2.links set valid_until=now()+interval '1 day' where job=$1",
    [id],
  );
  await d.check("[name=rotate]");
  await click(d, "resend");
  assert.equal((await h.request.get(pdf)).status(), 404);
  await d.check("[name=confirm]");
  await click(d, "revoke");
  assert.equal((await h.request.get(pdf)).status(), 404);
  // A replaced release cannot get a new link. The newest one can, once its link has ended.
  assert.match(await d.innerText("body"), /A newer release replaced this report/);
  const version = async (job) =>
    String(
      (await db.query("select version from fp2.jobs where id=$1", [job]))
        .rows[0].version,
    );
  const stale = await d.request.post(origin + "/action", {
    headers: { Origin: origin },
    form: { id, action: "renew", confirm: "1", version: await version(id) },
    maxRedirects: 0,
  });
  assert.match(
    decodeURIComponent(stale.headers().location),
    /newer release replaced it/,
  );
  const latest = new URL(correction).searchParams.get("id");
  const early = await d.request.post(origin + "/action", {
    headers: { Origin: origin },
    form: { id: latest, action: "renew", confirm: "1", version: await version(latest) },
    maxRedirects: 0,
  });
  assert.match(
    decodeURIComponent(early.headers().location),
    /still has a working link/,
  );
  await db.query("update fp2.links set valid_until=now() where job=$1", [
    latest,
  ]);
  await d.goto(correction);
  await d.locator("form:has(button[value=renew]) [name=days]").fill("3");
  await d.check("form:has(button[value=renew]) [name=confirm]");
  await click(d, "renew");
  await h.goto(
    messages
      .at(-1)
      .match(/http:\/\/127\.0\.0\.1:4281\/\?invite=1#[a-f0-9]{64}/)[0],
  );
  await click(h, "code");
  await h.fill("[name=code]", messages.at(-1).match(/Report code (\d+)/)[1]);
  await click(h, "open");
  assert.equal((await h.request.get(pdf)).status(), 200);
  assert.equal(
    (
      await db.query(
        "select count(*)::int n from fp2.events where job=$1 and event='New report link for 3 days'",
        [latest],
      )
    ).rows[0].n,
    1,
  );
  console.log("PASS: new link for an expired report, refused when replaced or still working");
  const gas = await create("Natural gas", "m³");
  await p.goto(gas + "&view=upload");
  await p.getByText("Upload evidence", { exact: true }).first().waitFor();
  assert.equal(await p.locator("button[value=sample]").count(), 0);
  assert.match(await p.innerText("body"), /Natural gas/);
  await p.goto(gas);
  await p.locator("summary").filter({ hasText: "Add another fuel" }).click();
  await p.selectOption("[name=fuel]", "Petrol (average biofuel blend)");
  await p.selectOption("[name=unit]", "L");
  await click(p, "addFuel");
  await checkLayout(p, "mixed");
  assert.match(await p.innerText("body"), /Natural gas/);
  for (const i of [0, 1]) {
    await p.goto(gas + "&view=upload&stream=" + i);
    await p.setInputFiles(
      "[name=files]",
      "sample-statements/sample-" + (i + 1) + ".pdf",
    );
    await p.fill("[name=site]", "Synthetic site");
    await p.fill("[name=supplier]", "Test supplier");
    await p.check("[name=redacted]");
    await click(p, "upload");
    await p.locator('a[href*="view=entry"]').first().click();
    for (const [key, v] of Object.entries({
      number: "PRIVATE-" + i,
      start: "2026-04-01",
      end: "2027-03-31",
      litres: "100",
      counted: "100",
    }))
      await p.fill("[name=" + key + "]", v);
    if (await p.locator("[name=verifyUnit]").count())
      await p.check("[name=verifyUnit]");
    await click(p, "entry");
  }
  await p.goto(gas + "&view=answers");
  await p.fill("[name=answer]", "No gaps in this synthetic test.");
  await click(p, "submit");
  await s.goto(gas);
  await click(s, "approve");
  await d.goto(gas);
  await d.check("[name=share]");
  await d.check("[name=confirm]");
  await click(d, "release");
  await h.goto(
    messages
      .at(-1)
      .match(/http:\/\/127\.0\.0\.1:4281\/\?invite=1#[a-f0-9]{64}/)[0],
  );
  await click(h, "code");
  await h.fill("[name=code]", messages.at(-1).match(/Report code (\d+)/)[1]);
  await click(h, "open");
  const csv = await (
    await h.request.get(origin + "/download?format=csv")
  ).text();
  assert.match(csv, /Natural gas/);
  assert.match(csv, /Petrol/);
  await h.locator('a[href*="trace="]').first().click();
  await h.getByRole("heading", { name: /comes from/ }).waitFor();
  assert(!(await h.innerText("body")).includes("PRIVATE-"));
  const copies = await h.locator('a[href^="/file?"]').all();
  assert.equal(copies.length, 2);
  for (const [i, copy] of copies.entries()) {
    const content = await (
      await h.request.get(origin + (await copy.getAttribute("href")))
    ).body();
    assert.equal(content.subarray(0, 4).toString(), "%PDF");
    assert.notDeepEqual(
      content,
      readFileSync("sample-statements/sample-" + (i + 1) + ".pdf"),
    );
  }
  // Every scope in one return: electricity and travel typed in from CSV files,
  // then a director (Approver) signs it off and publishes a Carbon Reduction Plan.
  const director = randomUUID(),
    salt = randomUUID();
  await db.query("insert into fp2.members values($1,$2,'Ada Lane','Approver')", [
    director,
    company,
  ]);
  await db.query("insert into fp2.accounts values($1,$2,$3,$4)", [
    director,
    "ada@northbank.example",
    salt,
    scryptSync("test-only-password", salt, 64),
  ]);
  const a = await page("ada");
  const power = await create("Electricity (UK grid)", "kWh");
  const pid = new URL(power).searchParams.get("id");
  const sheetCsv = (rows) => ({
    name: "records.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("reference,start,end,quantity\r\n" + rows),
  });
  await p.goto(power + "&view=upload");
  await p.getByText("Or enter many records at once").click();
  await p.fill("form:has(button[value=csv]) [name=site]", "Head office");
  await p.fill("form:has(button[value=csv]) [name=supplier]", "Grid Energy");
  await p.setInputFiles(
    "[name=csv]",
    sheetCsv("EL-1,2026-04-01,2026-09-30,30000\r\nEL-1 ,2026-10-01,2027-03-31,1\r\n"),
  );
  await assert.rejects(click(p, "csv"), /Row 3: reference EL-1 is already recorded/);
  await p.goto(power + "&view=upload");
  await p.getByText("Or enter many records at once").click();
  await p.fill("form:has(button[value=csv]) [name=site]", "Head office");
  await p.fill("form:has(button[value=csv]) [name=supplier]", "Grid Energy");
  await p.setInputFiles(
    "[name=csv]",
    sheetCsv("EL-1,2026-04-01,2026-09-30,30000\r\nEL-2,01/10/2026,31/03/2027,20000\r\n"),
  );
  await click(p, "csv");
  await p.goto(power);
  await p.locator("summary").filter({ hasText: "Add another fuel" }).click();
  await p.selectOption("[name=fuel]", "Business travel · car (petrol)");
  await p.selectOption("[name=unit]", "km");
  await click(p, "addFuel");
  await p.goto(power + "&view=upload&stream=1");
  await p.getByText("Or enter many records at once").click();
  await p.fill("form:has(button[value=csv]) [name=site]", "Head office");
  await p.fill("form:has(button[value=csv]) [name=supplier]", "Grid Energy");
  await p.setInputFiles("[name=csv]", sheetCsv("MILES-26,2026-04-01,2027-03-31,10000\r\n"));
  await click(p, "csv");
  const typed = (
    await db.query("select data from fp2.jobs where id=$1", [pid])
  ).rows[0].data;
  assert.equal(typed.questions[1], "Activity data");
  assert.equal(typed.files.length, 2);
  const row = await d.request.get(
    origin + "/file?id=" + pid + "&file=" + typed.files[1].id,
  );
  assert.match(await row.text(), /EL-2,2026-10-01,2027-03-31,20000/);
  await p.goto(power + "&view=answers");
  await p.fill("[name=answer]", "Every month has a bill.");
  await click(p, "submit");
  await s.goto(power);
  await click(s, "approve");
  // A director cannot prepare, and signs off with a job title.
  const prepare = await a.request.post(origin + "/action", {
    headers: { Origin: origin },
    form: { id: pid, action: "assign", assignee: "", version: await version(pid) },
    maxRedirects: 0,
  });
  assert.match(prepare.headers().location, /error=/);
  await a.goto(origin);
  await a.getByText(/for your sign-off/).first().waitFor();
  await a.getByText("Harbour Build Group:", { exact: false }).first().waitFor();
  await a.goto(power);
  await a.fill("[name=title]", "Managing Director");
  await a.check("[name=confirm]");
  await checkLayout(a, "director-signoff");
  await click(a, "release");
  const signed = (
    await db.query("select stage,data from fp2.jobs where id=$1", [pid])
  ).rows[0];
  assert.equal(signed.stage, "Released");
  assert.deepEqual(
    [signed.data.director.name, signed.data.director.title],
    ["Ada Lane", "Managing Director"],
  );
  await d.goto(power + "&view=report");
  const report = await d.innerText("body");
  assert.match(report, /Emissions by scope/);
  assert.match(report, /Scope 2 · purchased energy/);
  assert.match(report, /6\.548/); // 50,000 kWh × 0.13096 kg ÷ 1,000
  assert.match(report, /Ada Lane \(Managing Director\)/);
  const refused = await p.request.post(origin + "/plan", {
    headers: { Origin: origin },
    form: { current: pid },
    maxRedirects: 0,
  });
  assert.match(decodeURIComponent(refused.headers().location), /owner or a director/);
  await a.goto(origin + "/?view=plans");
  await a.selectOption("[name=current]", pid);
  await a.fill("[name=targets]", "Cut Scope 1 and 2 emissions by 42% by 2030.");
  await a.fill("[name=completed]", "LED lighting at the depot.");
  await a.check("[name=signoff]");
  await assert.rejects(click(a, "plan"), /explain why they are left out/);
  await a.goto(origin + "/?view=plans");
  await a.selectOption("[name=current]", pid);
  await a.fill("[name=targets]", "Cut Scope 1 and 2 emissions by 42% by 2030.");
  await a.fill("[name=completed]", "LED lighting at the depot.");
  await a.fill("[name=exclusions]", "No deliveries, waste or commuting in this pilot.");
  await a.check("[name=signoff]");
  await checkLayout(a, "carbon-reduction-plan");
  await click(a, "plan");
  const plan = (await db.query("select id,data from fp2.plans")).rows;
  assert.equal(plan.length, 1);
  assert.equal(plan[0].data.signer.name, "Ada Lane");
  const planPdf = await d.request.get(origin + "/plan?id=" + plan[0].id);
  assert.equal((await planPdf.body()).subarray(0, 4).toString(), "%PDF");
  assert.equal(
    (await o.request.get(origin + "/plan?id=" + plan[0].id)).status(),
    404,
  );
  console.log(
    "PASS: every scope from CSV, director sign-off and Carbon Reduction Plan",
  );
  const scanned = await create();
  await p.goto(scanned + "&view=upload");
  const { createCanvas } = await import("@napi-rs/canvas");
  const canvas = createCanvas(1200, 380);
  const paint = canvas.getContext("2d");
  paint.fillStyle = "white";
  paint.fillRect(0, 0, 1200, 380);
  paint.fillStyle = "black";
  paint.font = "46px Arial";
  paint.fillText("01 Apr 2026 to 31 Mar 2027", 50, 90);
  paint.fillText("Total diesel 4300 L", 50, 200);
  await p.setInputFiles("[name=files]", {
    name: "scan.png",
    mimeType: "image/png",
    buffer: canvas.toBuffer("image/png"),
  });
  await p.fill("[name=site]", "Head office");
  await p.fill("[name=supplier]", "Test");
  await p.check("[name=redacted]");
  await click(p, "upload");
  await p.getByText("Enter values →", { exact: true }).last().click();
  await p.fill("[name=number]", "SCAN-01");
  await p.fill("[name=start]", "2026-04-01");
  await p.fill("[name=end]", "2027-03-31");
  await p.fill("[name=litres]", "4300");
  await click(p, "entry");
  await p.goto(scanned + "&view=answers");
  await p.fill("[name=answer]", "All days covered");
  await click(p, "submit");
  await s.goto(scanned);
  await s.locator("button[value=check]").first().waitFor();
  assert((await s.locator("button[value=check]").count()) > 0);
  await checkLayout(s, "phase3-field-check");
  const sourceFrame = s.locator('iframe[title="Highlighted source"]');
  assert.equal(
    (
      await s.request.get(origin + (await sourceFrame.getAttribute("src")))
    ).status(),
    200,
  );
  assert.equal(
    (
      await o.request.get(origin + (await sourceFrame.getAttribute("src")))
    ).status(),
    404,
  );
  await s.getByText("No, correct it", { exact: true }).click();
  await s
    .locator("form:has(button[value=returnField]) [name=suggested]")
    .fill("2026-04-01");
  await s
    .locator("form:has(button[value=returnField]) [name=comment]")
    .fill("Please reconfirm this date against the source.");
  await click(s, "returnField");
  await p.goto(scanned);
  await p.getByText(/Review issues/).click();
  await p
    .getByRole("link", { name: /Correct start|Correct end|Correct litres/ })
    .first()
    .click();
  await p.fill("[name=start]", "2026-04-01");
  await p.fill("[name=end]", "2027-03-31");
  await p.fill("[name=litres]", "4300");
  await click(p, "entry");
  await p.goto(scanned + "&view=answers");
  await p.fill("[name=answer]", "All dates reconfirmed against source");
  await p.fill(
    "[name=response]",
    "Checked the date on the retained statement.",
  );
  await click(p, "submit");
  await s.goto(scanned);
  assert.equal(await s.locator("button[value=approve]").count(), 0);
  for (let i = 0; await s.locator("button[value=check]").count(); i++) {
    assert(i < 30, "Field checks should finish");
    await Promise.all([
      s.waitForNavigation(),
      s.locator("button[value=check]").first().click(),
    ]);
  }
  await click(s, "approve");
  console.log("PASS: scanned evidence requires reviewer field checks");
  const reconcile = await create();
  const candidateFiles = [];
  for (let i = 0; i < 2; i++) {
    const duplicate = await PDFDocument.create();
    duplicate.setTitle("Copy " + i);
    const page = duplicate.addPage();
    page.drawText("01 Apr 2026 to 31 Mar 2027", { x: 40, y: 650 });
    page.drawText("Total diesel 100 L", { x: 40, y: 580 });
    candidateFiles.push({
      name: "candidate-" + i + ".pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(await duplicate.save()),
    });
  }
  await p.goto(reconcile + "&view=upload");
  await p.setInputFiles("[name=files]", candidateFiles);
  await p.fill("[name=site]", "Head office");
  await p.fill("[name=supplier]", "Supplier");
  await p.check("[name=redacted]");
  await click(p, "upload");
  await p.goto(reconcile + "&view=reconcile");
  await p.getByRole("heading", { name: /Possible duplicate/ }).waitFor();
  await checkLayout(p, "phase3-reconciliation");
  await Promise.all([
    p.waitForNavigation(),
    p.locator("button[value=resolveDuplicate]").first().click(),
  ]);
  await p.getByText("Loading your workspace…").waitFor({ state: "hidden" });
  assert.match(await p.innerText("body"), /No unresolved duplicate candidates/);
  const reconciled = (
    await db.query("select data from fp2.jobs where id=$1", [
      new URL(reconcile).searchParams.get("id"),
    ])
  ).rows[0].data;
  assert.equal(reconciled.files.length, 1);
  assert.equal(reconciled.reconciliation[0].decision, "aside");
  console.log(
    "PASS: duplicate comparison and audited keep/set-aside resolution",
  );
  const second = await create();
  await p.goto(second + "&view=upload");
  const fixtures = JSON.parse(readFileSync("tests/fixtures.json", "utf8"));
  await p.setInputFiles(
    "[name=files]",
    fixtures.map((item) => resolve("sample-statements", item.file)),
  );
  await p.fill("[name=site]", "Head office");
  await p.fill("[name=supplier]", "Midland Fuel Cards");
  await p.check("[name=redacted]");
  if (process.env.GUIDE === "mask")
    await p
      .locator("form:has([name=files])")
      .screenshot({ path: ".test-guide/maskform.png" });
  await click(p, "upload");
  const fileUrl =
    origin +
    (await p.locator('a[href^="/file?"]').first().getAttribute("href"));
  assert.equal((await p.request.get(fileUrl)).status(), 200);
  assert.notDeepEqual(
    await (await p.request.get(fileUrl)).body(),
    readFileSync("sample-statements/sample-1.pdf"),
  );
  assert.equal((await o.request.get(fileUrl)).status(), 404);

  for (const { file, ...fields } of fixtures) {
    await p.goto(second + "&view=vault");
    await p
      .locator('a[href*="view=entry"]')
      .nth(fixtures.findIndex((x) => x.file === file))
      .click();
    for (const [k, v] of Object.entries(fields))
      await p.fill("[name=" + k + "]", v);
    if (await p.locator("[name=verifyUnit]").count())
      await p.check("[name=verifyUnit]");
    await click(p, "entry");
  }
  assert.match(await p.innerText("body"), /48,305/);
  assert.match(await p.innerText("body"), /1,960/);
  await p.goto(second + "&view=estimate");
  await p.fill("[name=reason]", "Missing July statement");
  await click(p, "estimate");
  assert.match(await p.innerText("body"), /132.0/);
  await d.goto(origin + "/?view=sites&add=1");
  await d.fill("[name=site]", "Head office");
  await d.fill("[name=address]", "Example road");
  await click(d, "site");
  const recycled = await create();
  await p.goto(recycled + "&view=reuse");
  const reuseForm = p.locator("form:has(button[value=reuse])").first();
  await reuseForm.locator("[name=permission]").check();
  await checkLayout(p, "phase3-reuse");
  await Promise.all([
    p.waitForNavigation(),
    reuseForm.getByRole("button", { name: "Accept and use" }).click(),
  ]);
  await p
    .getByText(/52,605/)
    .first()
    .waitFor();
  assert.equal((await p.request.get(origin + "/manage?audit=1")).status(), 403);
  assert.equal((await d.request.get(origin + "/manage?audit=1")).status(), 200);
  assert.equal(
    (await d.request.get(origin + "/manage?export=1")).status(),
    200,
  );
  await p.goto(origin + "/?view=notifications");
  await click(p, "read");
  await p.goto(origin + "/?view=profile");
  await click(p, "profile");
  console.log(
    "PASS: approved reuse, site scope, audit permissions, notifications and profile",
  );
  await d.goto(origin + "/?view=team");
  await d.getByRole("heading", { name: "Team", exact: true }).waitFor();
  const mail = "newmember@northbank.example";
  const invite = async () => {
    await d.goto(origin + "/?view=team&add=1");
    await d.fill("[name=email]", mail);
    await d.check("[type=radio][value=Preparer]");
    await click(d, "invite");
    return messages
      .at(-1)
      .match(/http:\/\/127\.0\.0\.1:4281\/\?view=join#[a-f0-9]{64}/)[0];
  };
  const denied = await p.request.post(origin + "/account", {
    headers: { Origin: origin },
    form: { action: "invite", email: mail, role: "Reviewer" },
    maxRedirects: 0,
  });
  assert.match(denied.headers().location, /error=/);
  const canceled = await invite();
  rejectNext = true;
  await assert.rejects(click(d, "reinvite"), /Invitation saved.*email delivery failed/);
  await d.goto(origin + "/?view=team");
  await click(d, "reinvite");
  assert(!messages.at(-1).includes(canceled));
  await click(d, "cancel");
  const guest = await page(null);
  await guest.goto(canceled);
  await guest.getByText(/invalid, expired/).waitFor();
  const join = await invite();
  await guest.goto(join);
  await guest.fill("[name=name]", "Local Tester");
  async function finish(account, password) {
    await account.fill("[name=password]", password);
    await account.fill("[name=repeat]", password);
    await click(account, "finish");
  }
  await finish(guest, "only-a-test-password");
  assert.match(await guest.innerText("body"), /Local Tester/);
  const fresh = await page(null);
  await fresh.goto(join);
  await fresh.getByText(/invalid, expired/).waitFor();
  await fresh.goto(origin + "/?view=forgot");
  await fresh.fill("[name=email]", mail);
  await click(fresh, "forgot");
  const resetLink = messages
    .at(-1)
    .match(/http:\/\/127\.0\.0\.1:4281\/\?view=join#[a-f0-9]{64}/)[0];
  await fresh.goto(resetLink);
  await finish(fresh, "a-new-test-password");
  await guest.goto(origin);
  await guest.locator("button[value=login]").waitFor();
  await guest.goto(resetLink);
  await guest.getByText(/invalid, expired/).waitFor();
  await d.goto(origin + "/?view=team");
  await d.getByText("Local Tester").waitFor();
  const member = (
    await db.query("select id from fp2.members where name='Local Tester'")
  ).rows[0].id;
  for (const action of ["suspend", "restore"]) {
    const result = await d.request.post(origin + "/manage", {
      headers: { Origin: origin },
      form: { action, member, view: "team" },
      maxRedirects: 0,
    });
    assert(!result.headers().location.includes("error="));
    assert.equal(
      (await db.query("select fp2.active($1) ok", [member])).rows[0].ok,
      action === "restore",
    );
  }
  assert(
    (await db.query("select count(*) n from fp2.artifacts")).rows[0].n >= 3,
  );
  await db.query("select * from fp2.schedule_mail()");
  await d.goto(origin + "/?view=library");
  assert.match(await d.innerText("body"), /records across/);
  const changed = await create("Natural gas", "m³");
  const cid = new URL(changed).searchParams.get("id");
  await db.query(
    "insert into fp2.library(name,source,starts,rates,published) values('Replacement','Synthetic','2026-04-01',$1,now())",
    [JSON.stringify([{ fuel: "Natural gas", unit: "m³", kg: 7.13 }])],
  );
  await p.goto(changed);
  assert.match(await p.innerText("body"), /Recalculation required/);
  const blocked = await p.request.post(origin + "/action", {
    headers: { Origin: origin },
    form: { id: cid, version: "1", action: "submit" },
    maxRedirects: 0,
  });
  assert.match(
    decodeURIComponent(blocked.headers().location),
    /Refresh changed inputs/,
  );
  await p.check("form:has(button[value=refreshInputs]) [name=confirm]");
  await click(p, "refreshInputs");
  const updated = (await db.query("select * from fp2.jobs where id=$1", [cid]))
    .rows[0];
  assert.equal(updated.data.factor, 7.13);
  assert.equal(updated.stage, "Draft");
  assert.equal(
    (
      await db.query("select data->>'factor' as f from fp2.jobs where id=$1", [
        new URL(gas).searchParams.get("id"),
      ])
    ).rows[0].f === "7.13",
    false,
  );
  const signIn = (path, email, password) =>
    o.request
      .post(origin + path, {
        headers: { Origin: origin },
        form: { action: "login", email, password },
        maxRedirects: 0,
      })
      .then((r) => decodeURIComponent(r.headers().location));
  await d.goto(origin + "/?view=team&make=1");
  const makeForm = d.locator('[role=dialog][aria-label="Create a login directly"]');
  await makeForm.locator("[name=name]").fill("Direct Hire");
  await makeForm.locator("[name=username]").fill("direct-hire");
  await makeForm.locator("[type=radio][value=Reviewer]").check();
  await makeForm.locator("[name=password]").fill("direct-hire-password");
  await makeForm.locator("[name=repeat]").fill("direct-hire-password");
  await click(d, "create");
  await d.getByText("Direct Hire").waitFor();
  assert(
    !(
      await signIn("/action", "direct-hire", "direct-hire-password")
    ).includes("error="),
  );
  const taken = await d.request.post(origin + "/account", {
    headers: { Origin: origin },
    form: {
      action: "create",
      name: "Someone Else",
      username: "direct-hire",
      role: "Preparer",
      password: "another-password",
      repeat: "another-password",
    },
    maxRedirects: 0,
  });
  assert.match(
    decodeURIComponent(taken.headers().location),
    /already in use/,
  );
  await d.goto(origin + "/?view=team");
  const directRow = d.locator("tr", { hasText: "Direct Hire" });
  await directRow.locator("summary[aria-label='Change Direct Hire']").click();
  await directRow.locator("summary", { hasText: "Set new password" }).click();
  await directRow.locator("[name=password]").fill("replaced-password");
  await directRow.locator("[name=repeat]").fill("replaced-password");
  await Promise.all([
    d.waitForNavigation(),
    directRow.locator("button[value=setpass]").click(),
  ]);
  if (d.url().includes("error=")) throw Error(decodeURIComponent(d.url()));
  assert(
    (
      await signIn("/action", "direct-hire", "direct-hire-password")
    ).includes("Check your email and password"),
  );
  assert(
    !(await signIn("/action", "direct-hire", "replaced-password")).includes(
      "error=",
    ),
  );
  console.log(
    "PASS: an owner creates a username-and-password login directly and resets its password without email",
  );
  for (let i = 0; i < 5; i++)
    assert.match(
      await signIn("/action", "other@northbank.example", "wrong-" + i),
      /Check your email and password/,
    );
  // Even the right password waits once an account has five recent failures.
  assert.match(
    await signIn("/action", "other@northbank.example", "test-only-password"),
    /Too many failed attempts/,
  );
  for (let i = 0; i < 5; i++)
    assert.match(
      await signIn("/admin/action", "nobody@footprove.example", "wrong"),
      /Check your platform staff email/,
    );
  assert.match(
    await signIn("/admin/action", "nobody@footprove.example", "wrong"),
    /Too many failed attempts/,
  );
  assert(
    !(
      await db.query("select string_agg(key,'') k from fp2.login_failures")
    ).rows[0].k.includes("@"),
  );
  console.log("PASS: sign-in pauses after repeated failures");
  await checkMailQueue(db, users);
  site.kill();
  server.kill();
  await once(server, "exit");
  const saved = await backup({ connectionString: url });
  const before = read(saved);
  assert(before.tables.files.rows.length && before.tables.audit.rows.length);
  await db.query("drop schema fp2 cascade");
  await db.query("drop role fp2_server, fp2_app, fp2_ops");
  await restore(saved, { connectionString: url });
  const after = read(await backup({ connectionString: url }));
  assert.deepEqual(Object.keys(after.tables).sort(), Object.keys(before.tables).sort());
  for (const [name, t] of Object.entries(before.tables))
    assert.equal(after.tables[name].sum, t.sum, name);
  console.log("PASS: backup, restore into an empty database and identical tables");
  console.log(
    "PASS: replacement link, frozen export, access lifecycle, reminder function, library and factor invalidation",
  );
  console.log(
    "PASS: owner-only invitations, cancellation, acceptance, reset, session invalidation and single-use links",
  );
  console.log(
    "PASS: role isolation, manual upload, clipping, return, approval, frozen release, private code and trace",
  );
} finally {
  await browser?.close();
  site?.kill();
  server?.kill();
  smtp.close();

  await db.end();
  run("pg_ctl", "-D", join(root, "db"), "-m", "fast", "-w", "stop");
  rmSync(root, { recursive: true, force: true });
}

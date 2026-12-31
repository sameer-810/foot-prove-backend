import assert from "node:assert/strict";
import { scryptSync } from "node:crypto";

export async function platform({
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
}) {
  const admin = await page(null),
    url = origin + "/admin";
  const email = "staff@footprove.example";
  await db.query("insert into fp2.staff values($1,'test-salt',$2)", [
    email,
    scryptSync("local-test-only", "test-salt", 64),
  ]);
  assert.equal((await d.request.get(url + "/export")).status(), 403);
  assert.equal(
    (
      await d.request.post(url + "/action", {
        headers: { Origin: origin },
        form: { action: "change", company, seats: "99" },
      })
    ).status(),
    403,
  );
  await admin.goto(url);
  await admin.fill("[name=email]", email);
  await admin.fill("[name=password]", "local-test-only");
  await click(admin, "login");
  await checkLayout(admin, "admin-customers");
  const detail = url + "?view=customer&id=" + company;
  await admin.goto(detail);
  await checkLayout(admin, "admin-detail");
  await admin.fill("[name=seats]", "7");
  await click(admin, "change");
  assert.equal(await admin.inputValue("[name=seats]"), "7");
  await d.goto(origin + "/?view=team");
  await d.getByText(/of 7\s*seats/).waitFor();
  await admin.fill("[name=reason]", "Check source rendering");
  await click(admin, "request");
  console.log("PASS: seat changes and support request");
  const ticket = (
    await db.query("select id from fp2.support where company=$1", [company])
  ).rows[0].id;
  const list = url + "/support?ticket=" + ticket;
  await admin.goto(list);
  await admin.getByText(/No active grant/).waitFor();
  await d.goto(origin + "/?view=company");
  await d.selectOption("[name=hours]", "1");
  await click(d, "support");
  await admin.goto(list);
  await admin
    .getByText("No masked statements available.", { exact: false })
    .waitFor();
  await admin.goto(url + "?view=factors");
  await admin.getByText("＋ Add a factor set", { exact: true }).click();
  for (const [k, v] of Object.entries({
    name: "Training set",
    source: "Synthetic figures",
    starts: "2026-03-01",
    fuel: "Training fuel",
    kg: "3.21",
  }))
    await admin.fill("[name=" + k + "]", v);
  await admin.selectOption("[name=unit]", "L");
  await click(admin, "draft");
  await admin.check("[name=confirm]");
  await click(admin, "publish");
  await checkLayout(admin, "admin-factors");
  assert.match(await admin.innerText("body"), /1 Mar 2026/);
  await assert.rejects(
    db.query("update fp2.library set name='changed'"),
    /Immutable/,
  );
  console.log("PASS: draft and publish");
  const job = await create("Training fuel", "L");
  const snapshot = (
    await db.query("select data from fp2.jobs where id=$1", [
      new URL(job).searchParams.get("id"),
    ])
  ).rows[0].data;
  assert.equal(snapshot.factor, 3.21);
  await p.goto(job + "&view=upload");
  await p.setInputFiles("[name=files]", "sample-statements/sample-1.pdf");
  await p.fill("[name=site]", "Head office");
  await p.fill("[name=supplier]", "Test");
  await p.check("[name=redacted]");
  await click(p, "upload");
  await p.getByText("Enter values →", { exact: true }).first().click();
  await p.fill("[name=number]", "TEST-PRIVATE-REF");
  await p.fill("[name=counted]", "1960");
  await click(p, "entry");
  assert.equal((await admin.request.get(job)).status(), 200);
  assert(
    !(await (await admin.request.get(job)).text()).includes("TEST-PRIVATE-REF"),
  );

  await admin.goto(list);
  const file = await admin
    .locator('a[href*="/support/file"]')
    .first()
    .getAttribute("href");
  assert.equal((await admin.request.get(origin + file)).status(), 200);
  assert.equal((await d.request.get(origin + file)).status(), 403);
  await d.goto(origin + "/?view=company");
  await d.selectOption("[name=hours]", "0");
  await click(d, "support");
  assert.equal((await admin.request.get(origin + file)).status(), 403);
  await admin.goto(detail);
  await admin.fill("[name=reason]", "Check automatic expiry");
  await click(admin, "request");
  await d.goto(origin + "/?view=company");
  await d.selectOption("[name=hours]", "4");
  await click(d, "support");
  const expiring = (
    await db.query(
      "select id from fp2.support where company=$1 and ended is null",
      [company],
    )
  ).rows[0].id;
  const secondURL = origin + file.replace(ticket, expiring);
  assert.equal((await admin.request.get(secondURL)).status(), 200);
  await db.query(
    "update fp2.support set until_at=now()-interval '1 second' where id=$1",
    [expiring],
  );
  assert.equal((await admin.request.get(secondURL)).status(), 403);
  await admin.goto(url + "?view=billing");
  await admin.getByText("＋ Create an invoice", { exact: true }).click();
  await admin.selectOption("[name=company]", company);
  await admin.selectOption("[name=plan]", "subscription");
  await admin.fill("[name=due]", "2035-01-01");
  await click(admin, "invoice");
  await checkLayout(admin, "admin-billing");
  assert.match(await admin.innerText("body"), /1 Jan 2035/);
  await d.goto(origin + "/?view=billing");
  const invoice = await d
    .locator('a[href*="invoice="]')
    .first()
    .getAttribute("href");
  assert.equal((await d.request.get(origin + invoice)).status(), 200);
  await admin.getByText("Record payment", { exact: true }).click();
  await admin.check("[name=confirm]");
  await click(admin, "paid");
  await admin.goto(url + "?view=quality");
  await admin.getByText("Extraction quality", { exact: true }).last().waitFor();
  await checkLayout(admin, "admin-quality");
  assert.match(await admin.innerText("body"), /100.0%/);
  assert(!(await admin.innerText("body")).includes("TEST-PRIVATE-REF"));
  await admin.goto(url);
  await admin.getByText("＋ Add a customer", { exact: true }).click();
  for (const [k, v] of Object.entries({
    name: "Training firm",
    owner: "Local Owner",
    email: "another@training.example",
    seats: "6",
    term: "2035-01-01",
  }))
    await admin.fill("[name=" + k + "]", v);
  await admin.selectOption("[name=plan]", "pilot");
  await click(admin, "create");
  await admin.getByText("Training firm", { exact: true }).waitFor();
  const newOwner = await page(null);
  const activation = messages
    .at(-1)
    .match(/http:\/\/127\.0\.0\.1:4281\/\?view=join#[a-f0-9]{64}/)[0];
  await newOwner.goto(activation);
  await newOwner.fill("[name=password]", "temporary-demo-test");
  await newOwner.fill("[name=repeat]", "temporary-demo-test");
  await click(newOwner, "finish");
  assert.match(await newOwner.innerText("body"), /Training firm/);
  assert(!(await newOwner.innerText("body")).includes("Harbour Build Group"));
  assert.equal((await newOwner.request.get(url + "/export")).status(), 403);
  await newOwner.close();
  messages.length = 0;
  // Platform staff add and remove other staff logins from the dashboard.
  const shownLink = async () => {
    const box = admin.locator("[aria-label='Setup link']");
    await box.waitFor();
    return box.inputValue();
  };
  await admin.goto(url + "?view=staff");
  await admin.getByText("＋ Add platform staff", { exact: true }).click();
  await admin.fill("[name=email]", "second@footprove.example");
  await click(admin, "staffAdd");
  const staffLink = await shownLink();
  assert.match(staffLink, /\/admin\?view=setup#[a-f0-9]{64}$/);
  assert(!admin.url().includes("#"));
  const second = await page(null);
  await second.goto(staffLink);
  await second.fill("[name=password]", "second-staff-test");
  await second.fill("[name=repeat]", "second-staff-test");
  await click(second, "setup");
  assert.match(await second.innerText("body"), /Platform staff/);
  await second.goto(url + "?view=staff");
  assert.match(await second.innerText("body"), /second@footprove\.example · You/);
  await admin.goto(url + "?view=staff");
  await Promise.all([
    admin.waitForNavigation(),
    admin
      .locator("tr", { hasText: "second@footprove.example" })
      .locator("button[value=staffRemove]")
      .click(),
  ]);
  await second.goto(url);
  await second.getByText("Staff login", { exact: true }).waitFor();
  assert.match(
    await second.evaluate(async () => {
      const f = new FormData();
      f.set("action", "login");
      f.set("email", "second@footprove.example");
      f.set("password", "second-staff-test");
      return (await fetch("/admin/action", { method: "POST", body: f })).url;
    }),
    /Check%20your%20platform%20staff/,
  );
  await second.close();
  // Platform staff add a person with any role to a customer company.
  await admin.goto(detail);
  await admin.getByText("＋ Add a person", { exact: true }).click();
  await admin.fill("details [name=email]", "director@northbank.example");
  await admin.selectOption("details [name=role]", "Approver");
  await click(admin, "invite");
  const memberLink = await shownLink();
  await admin.getByText("director@northbank.example").waitFor();
  const director = await page(null);
  await director.goto(memberLink);
  await director.fill("[name=name]", "Nadia Director");
  await director.fill("[name=password]", "director-test-pass");
  await director.fill("[name=repeat]", "director-test-pass");
  await click(director, "finish");
  await director.close();
  assert.equal(
    (
      await db.query(
        "select m.role from fp2.members m join fp2.accounts a on a.member=m.id where a.email='director@northbank.example' and m.company=$1",
        [company],
      )
    ).rows[0].role,
    "Approver",
  );
  // Platform staff send a member a password reset link.
  await admin.goto(detail);
  await Promise.all([
    admin.waitForNavigation(),
    admin
      .locator("tr", { hasText: "director@northbank.example" })
      .locator("button[value=reset]")
      .click(),
  ]);
  const resetLink = await shownLink();
  const resetter = await page(null);
  await resetter.goto(resetLink);
  await resetter.fill("[name=password]", "director-new-pass");
  await resetter.fill("[name=repeat]", "director-new-pass");
  await click(resetter, "finish");
  await resetter.close();
  const tryLogin = async (who, pass) => {
    const probe = await page(null);
    const r = await probe.request.post(origin + "/action", {
      headers: { Origin: origin },
      form: { action: "login", email: who, password: pass },
      maxRedirects: 0,
    });
    await probe.close();
    return decodeURIComponent(r.headers().location);
  };
  assert.doesNotMatch(await tryLogin("director@northbank.example", "director-new-pass"), /error/);
  // The platform admin named in the server settings (Render) can sign in.
  assert.match(
    await tryLogin("render-admin@footprove.example", "render-admin-test-pass"),
    /\/admin$/,
  );
  console.log("PASS: staff logins added and removed, people added to a company with a role, password reset, admin from settings");
  messages.length = 0;
  // A platform admin changes their own password and stays signed in.
  await admin.goto(url + "?view=password");
  await admin.fill("[name=current]", "wrong-password-here");
  await admin.fill("[name=password]", "changed-staff-pass");
  await admin.fill("[name=repeat]", "changed-staff-pass");
  await assert.rejects(click(admin, "password"), /current password is not right/);
  await admin.goto(url + "?view=password");
  await admin.fill("[name=current]", "local-test-only");
  await admin.fill("[name=password]", "changed-staff-pass");
  await admin.fill("[name=repeat]", "changed-staff-pass");
  await click(admin, "password");
  await admin.getByText("✓ Saved").waitFor();
  console.log("PASS: platform admin changes own password");
  // A platform admin who forgot their password gets a working reset link,
  // and a second request right after does not send a new one.
  const guestAdmin = await page(null);
  await guestAdmin.goto(origin + "/?view=forgot");
  await guestAdmin.fill("[name=email]", email);
  await click(guestAdmin, "forgot");
  const staffResetLink = messages
    .at(-1)
    .match(/http:\/\/127\.0\.0\.1:4281\/admin\?view=setup#[a-f0-9]{64}/)[0];
  const before = messages.length;
  await guestAdmin.goto(origin + "/?view=forgot");
  await guestAdmin.fill("[name=email]", email);
  await click(guestAdmin, "forgot");
  assert.equal(messages.length, before);
  await guestAdmin.goto(staffResetLink);
  await guestAdmin.fill("[name=password]", "staff-reset-test-pass");
  await guestAdmin.fill("[name=repeat]", "staff-reset-test-pass");
  await click(guestAdmin, "setup");
  assert.match(await guestAdmin.innerText("body"), /Platform staff/);
  // An email with no platform admin account falls through unharmed.
  await guestAdmin.goto(origin + "/?view=forgot");
  await guestAdmin.fill("[name=email]", "nobody-at-all@footprove.example");
  await click(guestAdmin, "forgot");
  await guestAdmin.close();
  await admin.goto(url);
  await admin.fill("[name=email]", email);
  await admin.fill("[name=password]", "staff-reset-test-pass");
  await click(admin, "login");
  assert.equal((await admin.request.get(url + "/export")).status(), 200);
  console.log("PASS: platform admin resets a forgotten password");
  messages.length = 0;
  await admin.goto(url + "?view=audit");
  await checkLayout(admin, "admin-audit");
  const csv = await (await admin.request.get(url + "/export")).text();
  assert.match(csv, /Viewed masked statement/);
  assert.match(csv, /Closed expired support access/);
  assert.match(csv, /Recorded payment/);
  await assert.rejects(db.query("delete from fp2.platform_log"), /Immutable/);
  await click(admin, "logout");
  assert.equal((await admin.request.get(url + "/export")).status(), 403);
  // One login page for everyone: the main page opens the admin dashboard.
  await admin.goto(origin + "/");
  await admin.fill("[name=email]", email);
  await admin.fill("[name=password]", "staff-reset-test-pass");
  await click(admin, "login");
  assert.equal(new URL(admin.url()).pathname, "/admin");
  assert.equal((await admin.request.get(url + "/export")).status(), 200);
  console.log("PASS: platform admin signs in from the main login page");
  await click(admin, "logout");
  console.log(
    "PASS: platform isolation, customers, seats, publication, support grant and revocation, invoicing and permanent audit",
  );
}

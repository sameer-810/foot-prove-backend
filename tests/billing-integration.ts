// Called only by workflow.mjs against its disposable database.
// Exercises the billing reconciliation and report-link functions that have
// no other automated coverage: fp2.billing_event, fp2.renew_report and
// fp2.rotate_report.
import pg from "pg";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const url = process.env.FOOTPROVE_TEST_DATABASE;
if (!url || new URL(url).hostname !== "127.0.0.1" || new URL(url).port !== "55473")
  throw Error("This check requires the disposable workflow database.");
const db = new pg.Client({ connectionString: url });
await db.connect();
// Runs a query expected to raise inside a savepoint, so the enclosing
// transaction survives to make further assertions.
async function expectError(sql: string, params: unknown[], pattern: RegExp, message?: string) {
  await db.query("savepoint check_error");
  await assert.rejects(db.query(sql, params), pattern, message);
  await db.query("rollback to savepoint check_error");
}
try {
  await db.query("begin");
  const company = randomUUID(), owner = randomUUID();
  await db.query("insert into fp2.companies(id,name) values($1,$2)", [company, "Billing test co"]);
  await db.query("insert into fp2.members values($1,$2,$3,$4)", [owner, company, "Billing owner", "Owner"]);

  // --- fp2.billing_event -------------------------------------------------
  const missing = randomUUID();
  await expectError(
    "select fp2.billing_event($1,'invoice.paid',now())",
    [missing],
    /Awaiting checkout/,
    "An order that was never paid cannot carry a billing event",
  );
  const first = randomUUID();
  await db.query(
    "insert into fp2.orders(id,company,plan,amount,details,provider,paid) values($1,$2,'subscription',54000,'{}','Stripe',now()-interval '1 day')",
    [first, company],
  );
  await expectError(
    "select fp2.billing_event($1,'not.a.real.event',now())",
    [first],
    /Unknown event/,
  );
  const until = new Date(Date.now() + 365 * 86400000).toISOString();
  await db.query("select fp2.billing_event($1,'invoice.paid',$2)", [first, until]);
  let state = (await db.query("select billing_state,until_at from fp2.companies where id=$1", [company])).rows[0];
  assert.equal(state.billing_state, "invoice.paid");
  assert.equal(new Date(state.until_at).toISOString(), new Date(until).toISOString());

  await db.query("select fp2.billing_event($1,'invoice.payment_failed',null)", [first]);
  state = (await db.query("select billing_state,until_at from fp2.companies where id=$1", [company])).rows[0];
  assert.equal(state.billing_state, "invoice.payment_failed", "A failed invoice is recorded");
  assert.equal(new Date(state.until_at).toISOString(), new Date(until).toISOString(), "Access keeps its existing expiry until the subscription is actually cancelled");

  // A second, more recently paid order (a renewal) now exists for this company.
  // An event arriving late for the superseded first order must not regress state.
  const second = randomUUID();
  await db.query(
    "insert into fp2.orders(id,company,plan,amount,details,provider,paid) values($1,$2,'subscription',54000,'{}','Stripe',now())",
    [second, company],
  );
  await db.query("select fp2.billing_event($1,'invoice.paid',now())", [first]);
  state = (await db.query("select billing_state from fp2.companies where id=$1", [company])).rows[0];
  assert.equal(state.billing_state, "invoice.payment_failed", "An out-of-order event for a superseded order is ignored");

  const soon = new Date(Date.now() + 86400000).toISOString();
  await db.query("select fp2.billing_event($1,'customer.subscription.deleted',$2)", [second, soon]);
  state = (await db.query("select billing_state,until_at from fp2.companies where id=$1", [company])).rows[0];
  assert.equal(state.billing_state, "customer.subscription.deleted");
  assert.equal(new Date(state.until_at).toISOString(), new Date(soon).toISOString(), "Cancellation pulls access forward to the cancellation date");
  console.log("PASS: billing events reconcile, ignore out-of-order arrivals and record cancellation");

  // --- fp2.renew_report / fp2.rotate_report -------------------------------
  const job = randomUUID();
  await db.query(
    "insert into fp2.jobs(id,company,stage,data) values($1,$2,'Released',jsonb_build_object('buyer','Renewal test'))",
    [job, company],
  );
  await db.query(
    "insert into fp2.links(job,token,valid_until) values($1,$2,now()+interval '30 days')",
    [job, randomUUID()],
  );
  await db.query("select set_config('fp.actor',$1,true)", [owner]);

  assert.equal(
    (await db.query("select fp2.rotate_report($1,$2) ok", [job, randomUUID()])).rows[0].ok,
    true,
    "An active link can be resent",
  );
  assert.equal(
    (await db.query("select fp2.renew_report($1,$2,30) ok", [job, randomUUID()])).rows[0].ok,
    false,
    "A still-working link refuses renewal",
  );
  assert.equal(
    (await db.query("select fp2.renew_report($1,$2,0) ok", [job, randomUUID()])).rows[0].ok,
    false,
    "Renewal rejects an out-of-range day count",
  );

  await db.query("update fp2.links set valid_until=now()-interval '1 day' where job=$1", [job]);
  assert.equal(
    (await db.query("select fp2.rotate_report($1,$2) ok", [job, randomUUID()])).rows[0].ok,
    false,
    "An expired link cannot simply be resent",
  );
  assert.equal(
    (await db.query("select fp2.renew_report($1,$2,14) ok", [job, randomUUID()])).rows[0].ok,
    true,
    "An expired link can be renewed",
  );
  const renewed = (await db.query("select valid_until,revoked_at from fp2.links where job=$1", [job])).rows[0];
  assert.equal(renewed.revoked_at, null);
  assert(new Date(renewed.valid_until).getTime() > Date.now() + 13 * 86400000);

  const newer = randomUUID();
  await db.query(
    "insert into fp2.jobs(id,company,stage,data) values($1,$2,'Released',jsonb_build_object('previous',$3::text))",
    [newer, company, job],
  );
  await db.query("update fp2.links set valid_until=now()-interval '1 day' where job=$1", [job]);
  assert.equal(
    (await db.query("select fp2.renew_report($1,$2,14) ok", [job, randomUUID()])).rows[0].ok,
    false,
    "A superseded release cannot be renewed once a newer one is released",
  );

  const other = randomUUID();
  await db.query("select set_config('fp.actor',$1,true)", [other]);
  assert.equal(
    (await db.query("select fp2.rotate_report($1,$2) ok", [job, randomUUID()])).rows[0].ok,
    false,
    "Only the owner can manage report links",
  );
  console.log("PASS: report links resend while working, and renew only for the owner's latest release");
} finally {
  await db.query("rollback");
  await db.end();
}

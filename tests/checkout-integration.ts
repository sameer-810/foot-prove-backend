// Called only by workflow.mjs against its disposable database.
import pg from "pg";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { checkoutReturn } from "../lib/checkout";

const url = process.env.FOOTPROVE_TEST_DATABASE;
if (!url || new URL(url).hostname !== "127.0.0.1" || new URL(url).port !== "55473")
  throw Error("This check requires the disposable workflow database.");
const db = new pg.Client({ connectionString: url });
await db.connect();
try {
  await db.query("begin");
  const id = randomUUID(), company = randomUUID(), token = randomUUID();
  await db.query("insert into fp2.orders(id,company,plan,amount,details) values($1,$2,'pilot',90000,$3)", [id,company,{
    company:"Checkout race test",name:"Test owner",email:randomUUID()+"@example.test",salt:"test",digest:"ab".repeat(64),
  }]);
  const member = (await db.query("select fp2.activate($1,'Stripe test','test-checkout',null) member",[id])).rows[0].member;
  assert.equal((await db.query("select count(*)::int n from fp2.sessions where member=$1",[member])).rows[0].n,0);
  assert.equal(await checkoutReturn(db as unknown as pg.PoolClient,id,"test-checkout","Stripe test",token),true);
  assert.equal((await db.query("select member from fp2.sessions where token=$1",[token])).rows[0].member,member);
  const order = (await db.query("select details from fp2.orders where id=$1",[id])).rows[0];
  assert.deepEqual(Object.keys(order.details).sort(),["activatedMember","signup"]);
  await assert.rejects(checkoutReturn(db as unknown as pg.PoolClient,id,"wrong-session","Stripe test","unused"),/does not match/);
  console.log("PASS: webhook-first signup creates the browser session and removes signup password data");
} finally {
  await db.query("rollback");
  await db.end();
}

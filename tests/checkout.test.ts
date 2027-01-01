import test from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { checkoutReturn, payments } from "../lib/checkout";

function database(order: unknown) {
  const queries: string[] = [];
  const db = { query: async (sql: string) => {
    queries.push(sql);
    return { rows: sql.startsWith("select *") ? (order ? [order] : []) : [], rowCount: 1 };
  } } as unknown as Pick<PoolClient, "query">;
  return { db, queries };
}
test("Browser checkout activates once when it arrives first", async () => {
  const {db, queries} = database({ paid: null, details: { salt: "signup" } });
  assert.equal(await checkoutReturn(db,"order","session","Stripe test","hash"),true);
  assert.match(queries[0],/for update/);
  assert.match(queries[1],/fp2.activate/);
});
test("Webhook-first checkout creates a browser session without activating twice", async () => {
  const {db, queries} = database({ paid: true, provider: "Stripe test", reference: "session", details: { signup:true, activatedMember:"member" } });
  assert.equal(await checkoutReturn(db,"order","session","Stripe test","hash"),true);
  assert.match(queries[1],/insert into fp2.sessions/);
  assert(!queries.some(q=>q.includes("fp2.activate")));
  await assert.rejects(checkoutReturn(db,"order","other-session","Stripe test","hash"),/does not match/);
});
test("Paid upgrades never issue a new login session", async () => {
  const {db, queries} = database({ paid:true, provider:"Stripe test", reference:"session", details:{signup:false} });
  assert.equal(await checkoutReturn(db,"order","session","Stripe test","hash"),false);
  assert.equal(queries.length,1);
  await assert.rejects(checkoutReturn(database(null).db,"missing","session","Stripe test","hash"),/Invalid checkout/);
});
test("Payment stays closed in production until a Stripe key is set", () => {
  assert.equal(payments(undefined, false), "closed");
  assert.equal(payments("", true), "simulation");
  assert.equal(payments("sk_test_x", false), "stripe");
  assert.equal(payments("sk_test_x", true), "stripe");
  assert.equal(payments("sk_live_x", true), "stripe");
});

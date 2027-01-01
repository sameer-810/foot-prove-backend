import type { PoolClient } from "pg";

// How the payment page can take money: Stripe once its key is set, a pretend
// payment on this computer only, otherwise closed.
export function payments(key: string | undefined, local: boolean) {
  if (key?.startsWith("sk_test_") || key?.startsWith("sk_live_")) return "stripe";
  return !key && local ? "simulation" : "closed";
}

// Caller has verified the paid provider session and the browser checkout cookie.
// The lock serialises this return against the webhook's activation transaction.
export async function checkoutReturn(db: Pick<PoolClient, "query">, id: string, ref: string, provider: string, sessionHash: string) {
  const order = (await db.query(
    "select * from fp2.orders where id=$1 and created>now()-interval '24 hours' for update", [id],
  )).rows[0];
  if (!order) throw Error("Invalid checkout");
  if (!order.paid) {
    await db.query("select fp2.activate($1,$2,$3,$4)", [id, provider, ref, sessionHash]);
    return !!order.details.salt;
  }
  if (order.provider !== provider || order.reference !== ref) throw Error("Checkout reference does not match");
  if (!order.details.signup) return false;
  const member = order.details.activatedMember;
  const result = await db.query(
    "insert into fp2.sessions(token,member,expires) select $1,$2,now()+interval '8 hours' where fp2.active($2) returning member", [sessionHash, member],
  );
  if (!result.rowCount) throw Error("Account unavailable");
  return true;
}

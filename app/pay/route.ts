import Stripe from "stripe";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  pool,
  hash,
  secure,
  secret,
  identity,
  transaction,
} from "../../lib/db";
import { validAddress, local } from "../../lib/mail";
import { promisify } from "node:util";
import { scrypt, randomUUID } from "node:crypto";
import { checkoutReturn, payments } from "../../lib/checkout";
const origin = process.env.APP_ORIGIN;
function go(path: string) {
  return NextResponse.redirect(origin + path, 303);
}
function stripe() {
  const k = process.env.STRIPE_SECRET_KEY;
  if (!k?.startsWith("sk_test_") && !k?.startsWith("sk_live_")) throw Error();
  return new Stripe(k);
}
async function finish(id: string, ref: string, provider: string) {
  const token = secret();
  const db = await pool.connect();
  let fresh;
  try {
    await db.query("begin");
    fresh = await checkoutReturn(db, id, ref, provider, hash(token));
    await db.query("commit");
  } catch (e) {
    await db.query("rollback");
    throw e;
  } finally { db.release(); }
  const res = go(fresh ? "/?view=setup" : "/?view=billing");
  if (fresh) res.cookies.set("fp2", token, { ...secure, maxAge: 28800 });
  res.cookies.delete("checkout");
  return res;
}
export async function GET(req: Request) {
  try {
    const id = (await cookies()).get("checkout")?.value;
    const session = await stripe().checkout.sessions.retrieve(
      new URL(req.url).searchParams.get("session") || "",
    );
    if (
      !id ||
      session.client_reference_id !== id ||
      session.payment_status !== "paid" ||
      session.currency !== "gbp"
    )
      throw Error();
    const order = (
      await pool.query("select amount from fp2.orders where id=$1", [id])
    ).rows[0];
    if (order.amount !== session.amount_total) throw Error();
    return await finish(id, session.id, session.livemode ? "Stripe" : "Stripe test");
  } catch {
    return go("/?view=payment&error=Payment+could+not+be+verified");
  }
}
export async function POST(req: Request) {
  if (!origin || req.headers.get("origin") !== origin)
    return new Response(null, { status: 403 });
  const f = await req.formData(),
    v = (k: string) => String(f.get(k) || "").trim();
  const action = v("action");
  try {
    if (action === "pay") {
      const id = (await cookies()).get("checkout")?.value;
      const order = (
        await pool.query(
          "select * from fp2.orders where id=$1 and paid is null and created>now()-interval '24 hours'",
          [id],
        )
      ).rows[0];
      if (!id || !order) throw Error();
      if (!order.details.salt && order.details.owner !== (await identity()))
        throw Error();
      const open = payments(process.env.STRIPE_SECRET_KEY, local());
      if (open === "closed") return go("/?view=payment");
      if (open === "simulation" && v("simulate") === "yes")
        return await finish(id, "simulation-" + id, "Local simulation");
      const yearly = order.plan === "subscription";
      const result = await stripe().checkout.sessions.create(
        {
          mode: yearly ? "subscription" : "payment",
          client_reference_id: id,...(yearly?{subscription_data:{metadata:{order:id}}}:{}),
          customer_email: order.details.email,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: "gbp",
                unit_amount: order.amount,
                product_data: {
                  name: "Footprove " + order.plan + " including VAT",
                },
                ...(yearly ? { recurring: { interval: "year" as const } } : {}),
              },
            },
          ],
          success_url: origin + "/pay?session={CHECKOUT_SESSION_ID}",
          cancel_url: origin + "/?view=payment",
        },
        { idempotencyKey: id },
      );
      return NextResponse.redirect(result.url!, 303);
    }
    let company = randomUUID() as string;
    const plan = v("plan");
    if (!["pilot", "subscription"].includes(plan)) throw Error();
    let details;
    if (action === "upgrade") {
      const owner = await identity();
      if (!owner || plan !== "subscription") throw Error();
      const user = await transaction(
        owner,
        "billing",
        async (db) =>
          (
            await db.query(
              "select fp2.org() company,fp2.my_mail() email where fp2.kind()='Owner'",
            )
          ).rows[0],
      );
      if (!user) throw Error();
      company = user.company;
      details = { owner, email: user.email };
    } else {
      const email = v("email").toLowerCase(),
        password = String(f.get("password") || "");
      if (
        !validAddress(email) ||
        password.length < 12 ||
        password.length > 256 ||
        !v("name") ||
        !v("company") ||
        (await pool.query("select 1 from fp2.accounts where email=$1", [email]))
          .rowCount
      )
        throw Error();
      const salt = secret(),
        digest = (await promisify(scrypt)(password, salt, 64)) as Buffer;
      details = {
        email,
        salt,
        digest: digest.toString("hex"),
        name: v("name").slice(0, 80),
        company: v("company").slice(0, 120),
      };
    }
    await pool.query(
      "update fp2.orders set details='{}' where paid is null and created<now()-interval '24 hours' and details ? 'salt'",
    );
    const order = (
      await pool.query(
        "insert into fp2.orders(company,plan,amount,details) values($1,$2,$3,$4) returning id",
        [company, plan, plan === "pilot" ? 90000 : 54000, details],
      )
    ).rows[0];
    const res = go("/?view=payment");
    res.cookies.set("checkout", order.id, { ...secure, maxAge: 86400 });
    return res;
  } catch {
    return go(
      action === "pay"
        ? "/?view=payment&error=Payment+could+not+be+started.+Nothing+was+charged.+Please+try+again."
        : "/?view=signup&error=Check+your+details+or+use+another+email.",
    );
  }
}

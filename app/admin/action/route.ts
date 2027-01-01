import { NextResponse } from "next/server";
import { promisify } from "node:util";
import { randomUUID, scrypt, timingSafeEqual, randomBytes } from "node:crypto";
import {
  staff,
  ops,
  log,
  units,
  staffLogin,
  type Rate,
} from "../../../lib/platform";
import {
  pool,
  hash,
  secure,
  secret,
  address,
} from "../../../lib/db";
import { accountMail, validAddress } from "../../../lib/mail";
export async function POST(req: Request) {
  const origin = process.env.APP_ORIGIN;
  if (!origin || req.headers.get("origin") !== origin)
    return new Response(null, { status: 403 });
  const f = await req.formData();
  const v = (k: string) =>
    String(f.get(k) || "")
      .trim()
      .slice(0, 250);
  const a = v("action"),
    cid = v("company"),
    email = v("email").toLowerCase(),
    plan = v("plan"),
    seats = Number(v("seats"));
  const go = (path = "") =>
    NextResponse.redirect(origin + "/admin" + path, 303);
  const who = await staff();
  const fail = (message: string): never => {
    throw new RangeError(message);
  };
  const view = a === "setup"
    ? "setup"
    : ["invoice", "paid"].includes(a)
    ? "billing"
    : ["draft", "publish", "rate"].includes(a)
      ? "factors"
      : ["change", "request", "end", "role", "invite", "uninvite", "reset", "close"].includes(a)
        ? "customer"
        : ["staffAdd", "staffCancel", "staffRemove"].includes(a)
          ? "staff"
          : a === "password"
            ? "password"
            : "customers";
  // A new setup link, shown once to the staff member who made it. It goes
  // after the # so it never reaches a server log.
  let shown = "";
  // Sent only after the database work below has committed, so a slow or
  // failing mail server can never undo (or hold open) the real work.
  let mail: { to: string; role: string; url: string } | null = null;
  const back =
    "?view=" +
    view +
    (view === "customer" ? "&id=" + encodeURIComponent(cid) : "");
  try {
    if (a === "login") {
      const key =
        (await staffLogin(email, String(f.get("password") || ""), address(req))) ||
        fail("Check your platform staff email and password.");
      const res = go();
      res.cookies.set("fp_ops", key, {
        ...secure,
        path: "/admin",
        maxAge: 14400,
      });
      return res;
    }
    if (a === "setup") {
      const pass = String(f.get("password") || "");
      if (pass.length < 12 || pass.length > 256 || pass !== f.get("repeat"))
        fail("Use 12–256 characters and enter the same password twice.");
      const salt = secret(),
        key = secret();
      const digest = (await promisify(scrypt)(pass, salt, 64)) as Buffer;
      const joined = (
        await pool.query("select fp2.staff_finish($1,$2,$3,$4) as email", [
          hash(String(f.get("token") || "")),
          salt,
          digest,
          hash(key),
        ])
      ).rows[0].email;
      if (!joined) fail("This setup link is invalid or expired. Ask for a new one.");
      const res = go();
      res.cookies.set("fp_ops", key, {
        ...secure,
        path: "/admin",
        maxAge: 14400,
      });
      return res;
    }
    if (!who) return new Response(null, { status: 403 });
    if (a === "logout") {
      await pool.query("delete from fp2.staff_sessions where token=$1", [
        who.token,
      ]);
      const res = go();
      res.cookies.set("fp_ops", "", { ...secure, path: "/admin", maxAge: 0 });
      return res;
    }
    if (a === "password") {
      const me = (
        await pool.query("select salt,digest from fp2.staff where email=$1", [
          who.who,
        ])
      ).rows[0];
      const old = (await promisify(scrypt)(
        String(f.get("current") || ""),
        me.salt,
        64,
      )) as Buffer;
      if (!timingSafeEqual(old, me.digest))
        fail("Your current password is not right.");
      const pass = String(f.get("password") || "");
      if (pass.length < 12 || pass.length > 256 || pass !== f.get("repeat"))
        fail("Use 12–256 characters and enter the same new password twice.");
      const salt = secret();
      const digest = (await promisify(scrypt)(pass, salt, 64)) as Buffer;
      await ops((db) =>
        db.query("select fp2.staff_password($1,$2,$3)", [
          who.token,
          salt,
          digest,
        ]),
      );
      return go("?view=password&saved=1");
    }
    const dest = await ops(async (db) => {
      const audit = (msg: string, id?: string) => log(db, who.who, msg, id);
      if (a === "staffAdd") {
        if (!validAddress(email)) fail("Enter a valid email.");
        const key = secret();
        await db.query("select fp2.staff_add($1,$2,$3)", [
          who.token,
          email,
          hash(key),
        ]);
        mail = { to: email, role: "staff", url: origin + "/admin?view=setup#" + key };
        shown = "staff#" + key;
        return "?view=staff";
      }
      if (a === "staffCancel" || a === "staffRemove") {
        await db.query(
          a === "staffCancel"
            ? "select fp2.staff_cancel($1,$2)"
            : "select fp2.staff_remove($1,$2)",
          [who.token, email],
        );
        return "?view=staff";
      }
      if (a === "draft" || a === "rate") {
        const fuel = v("fuel"),
          unit = v("unit"),
          kg = Number(v("kg"));
        if (
          !fuel ||
          fuel === "demo" ||
          !units.includes(unit) ||
          !Number.isFinite(kg) ||
          kg <= 0 ||
          kg > 100000000
        )
          fail("Enter an activity, supported unit and positive factor.");
        const rate: Rate = { fuel, unit, kg };
        if (a === "draft") {
          if(v("ends")&&v("ends")<v("starts"))fail("Check the effective dates.");
          if (!v("name") || !v("source") || !v("starts"))
            fail("Give the set a name, source and effective date.");
          const id = (
            await db.query(
              "insert into fp2.library(name,source,starts,rates,ends,geography) values($1,$2,$3,$4,$5,$6) returning id",
              [v("name"), v("source"), v("starts"), JSON.stringify([rate]),v("ends")||null,"UK"],
            )
          ).rows[0].id;
          await audit("Created draft " + v("name"));
          return back + "&set=" + id;
        }
        const set = (
          await db.query(
            "select * from fp2.library where id=$1 and published is null for update",
            [v("set")],
          )
        ).rows[0];
        if (!set) fail("Only drafts can be changed.");
        const values = set.rates.filter(
          (r: Rate) => r.fuel !== fuel || r.unit !== unit,
        );
        await db.query("update fp2.library set rates=$1 where id=$2", [
          JSON.stringify([...values, rate]),
          v("set"),
        ]);
        await audit("Updated draft " + set.name + " · " + fuel + " / " + unit);
        return back + "&set=" + v("set");
      }
      if (a === "publish") {
        if (!v("confirm"))
          fail("Confirm the source, date and rates before publishing.");
        const set = (
          await db.query(
            "update fp2.library set published=now() where id=$1 and published is null returning name",
            [v("set")],
          )
        ).rows[0];
        if (!set) fail("This set is already published or unavailable.");
        await audit("Published " + set.name);
        return back + "&set=" + v("set");
      }
      if (
        ["create", "change", "invoice"].includes(a) &&
        ![
          "pilot",
          "subscription",
          ...(a === "change" ? ["existing"] : []),
        ].includes(plan)
      )
        fail("Choose a plan.");
      if (
        ["create", "change"].includes(a) &&
        (!Number.isInteger(seats) || seats < 3 || seats > 10000)
      )
        fail("Choose between 3 and 10,000 seats.");
      if (a === "create") {
        const id = randomUUID(),
          key = secret();
        if (!v("name") || !v("owner") || !validAddress(email) || !v("term"))
          fail("Enter company and owner details and a plan date.");
        await db.query(
          "select fp2.create_customer($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
          [
            id,
            v("name"),
            v("owner"),
            email,
            plan,
            seats,
            v("term"),
            secret(),
            randomBytes(64),
            hash(key),
          ],
        );
        await audit(
          "Created customer · " + plan + " · " + seats + " seats",
          id,
        );
        mail = { to: email, role: "owner", url: origin + "/?view=join#" + key };
        shown = "member#" + key;
        return "?view=customer&id=" + id;
      }
      await db.query("select pg_advisory_xact_lock(hashtext($1::text))", [cid]);
      const c = (
        await db.query("select * from fp2.customers where id=$1", [cid])
      ).rows[0];
      if (!c || c.closed) fail("Customer unavailable or closed.");
      if (a === "change") {
        const analyst = v("analyst").toLowerCase();
        if (analyst && (!validAddress(analyst) || analyst === who.who))
          fail("Use a separate analyst email.");
        if (seats < Number(c.used) + Number(c.pending))
          fail("Seats cannot be fewer than active and pending members.");
        if (plan !== "existing" && !v("term"))
          fail("Enter a renewal or end date.");
        await db.query(
          "update fp2.companies set seats=$1,plan=$2,until_at=$3::date,analyst=$4 where id=$5",
          [seats, plan, v("term") || null, analyst || null, cid],
        );
        await audit(
          "Seats " +
            c.seats +
            " → " +
            seats +
            " · " +
            c.plan +
            " → " +
            plan +
            " · term " +
            (v("term") || "open") +
            " · reviewer " +
            (analyst || "in-house"),
          cid,
        );
      } else if (a === "role") {
        await db.query("select fp2.staff_set_role($1,$2,$3,$4)", [
          who.token,
          cid,
          v("member"),
          v("role"),
        ]);
      } else if (a === "invite") {
        if (!validAddress(email)) fail("Enter a valid email.");
        const key = secret();
        await db.query("select fp2.staff_invite($1,$2,$3,$4,$5)", [
          who.token,
          cid,
          email,
          v("role"),
          hash(key),
        ]);
        mail = { to: email, role: v("role"), url: origin + "/?view=join#" + key };
        shown = "member#" + key;
      } else if (a === "reset") {
        const key = secret();
        const to = (
          await db.query("select fp2.staff_reset($1,$2,$3,$4) as email", [
            who.token,
            cid,
            v("member"),
            hash(key),
          ])
        ).rows[0].email;
        mail = { to, role: "reset", url: origin + "/?view=join#" + key };
        shown = "reset#" + key;
      } else if (a === "uninvite") {
        await db.query("select fp2.staff_uninvite($1,$2,$3)", [
          who.token,
          cid,
          email,
        ]);
      } else if (a === "request") {
        if (!v("reason")) fail("Explain why support access is needed.");
        await db.query(
          "insert into fp2.support(company,staff,reason) values($1,$2,$3)",
          [cid, who.who, v("reason")],
        );
        await audit("Requested time-limited support", cid);
      } else if (a === "end") {
        const r = await db.query(
          "update fp2.support set ended=now() where company=$1 and staff=$2 and ended is null",
          [cid, who.who],
        );
        if (!r.rowCount) fail("Access is already closed.");
        await audit("Closed support request", cid);
      } else if (a === "close") {
        if (!v("confirm"))
          fail("Confirm that every login should lose access now.");
        await db.query("select fp2.staff_close_customer($1,$2)", [
          who.token,
          cid,
        ]);
      } else if (a === "invoice") {
        if (!v("due") || v("due") < new Date().toISOString().slice(0, 10))
          fail("Choose a due date today or later.");
        const id = randomUUID();
        await db.query(
          "insert into fp2.orders(id,company,plan,amount,details,provider,due) values($1,$2,$3,$4,'{}','Staff invoice',$5)",
          [id, cid, plan, plan === "pilot" ? 90000 : 54000, v("due")],
        );
        await audit("Issued " + plan + " invoice " + id, cid);
      } else if (a === "paid" && v("confirm")) {
        const r = await db.query(
          "update fp2.orders set paid=now() where id=$1 and company=$2 and due is not null and paid is null",
          [v("invoice"), cid],
        );
        if (!r.rowCount) fail("Invoice unavailable or already paid.");
        await audit("Recorded payment for " + v("invoice"), cid);
      } else fail("Choose a valid action.");
      return back;
    });
    const m = mail as { to: string; role: string; url: string } | null;
    if (m) {
      try {
        await accountMail(m.to, m.role, m.url);
      } catch (e) {
        console.error("Mail failed:", e instanceof Error ? e.message : e);
      }
    }
    return go(dest + "&saved=1" + (shown ? "&link=" + shown : ""));
  } catch (e) {
    // Messages the database gives for role changes, worded for staff.
    const told: Record<string, string> = {
      "Sign in again": "Your session ended. Sign in again.",
      "Choose a role": "Choose a role.",
      "Member not found": "That member is not in this company.",
      "They already have that role": "They already have that role.",
      "Enter a valid email": "Enter a valid email.",
      "Already platform staff": "That person is already platform staff.",
      "Invitation unavailable": "That invitation has already been used or cancelled.",
      "You cannot remove yourself":
        "You can't remove your own login. Ask another platform admin.",
      "Staff login not found": "That staff login no longer exists.",
      "Customer unavailable or closed": "This customer is closed.",
      "Email already used":
        "That email already has a Footprove login or a pending invitation.",
      "No free seats":
        "All seats are in use or reserved. Raise the seat limit under Plan first.",
      "Make another member Owner first":
        "A company needs an active Owner. Make another member Owner first.",
      "Reassign active work first":
        "Reassign their open requests first. A company also keeps at least one active Preparer and Reviewer.",
    };
    const said = e instanceof Error ? told[e.message] : undefined;
    const err =
      e instanceof RangeError
        ? e.message
        : said ||
          "Unable to save. Check for duplicate entries, dates or pending requests.";
    const token = String(f.get("token") || "");
    return go(
      back +
        "&error=" +
        encodeURIComponent(err) +
        (a === "setup" && /^[A-Za-z0-9_-]{20,}$/.test(token) ? "#" + token : ""),
    );
  }
}

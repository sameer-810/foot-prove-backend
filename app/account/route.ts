import { NextResponse } from "next/server";
import { scrypt } from "node:crypto";
import { promisify } from "node:util";
import {
  pool,
  identity,
  hash,
  secret,
  secure,
  transaction,
} from "../../lib/db";
import { accountMail, checkRecipient, local } from "../../lib/mail";
import { isStaff } from "../../lib/platform";
export async function POST(req: Request) {
  const origin = process.env.APP_ORIGIN;
  if (
    !origin ||
    req.headers.get("origin") !== origin ||
    (!local() && !origin.startsWith("https://"))
  )
    return new Response(null, { status: 403 });
  const f = await req.formData();
  const get = (k: string) => String(f.get(k) || "").trim();
  const action = get("action"),
    email = get("email").toLowerCase();
  const go = (path: string) => NextResponse.redirect(origin + path, 303);
  const reset = action === "forgot";
  const done = "/?view=forgot&sent=1";
  const team = "/?view=team";
  const token = get("token");
  const back =
    action === "finish" ? "/?view=join" : reset ? "/?view=forgot" : team;
  const actor =
    action === "invite" || action==="reinvite" || action === "cancel" ? await identity() : null;
  const db = await pool.connect();
  // Sent only after the transaction below commits, so a slow or failing
  // mail server can never undo (or hold open) the database work.
  let mail: { to: string; role: string; url: string } | null = null;
  try {
    if (action === "finish") {
      const pass = String(f.get("password") || "");
      if (pass.length < 12 || pass.length > 256 || pass !== f.get("repeat"))
        throw new RangeError(
          "Use 12–256 characters and enter the same password twice.",
        );
      const salt = secret(),
        session = secret();
      const digest = await promisify(scrypt)(pass, salt, 64);
      const result = await db.query(
        "select fp2.consume_account_link($1,$2,$3,$4,$5) as member",
        [hash(token), get("name"), salt, digest, hash(session)],
      );
      if (!result.rows[0].member)
        throw new RangeError("This link is invalid or expired.");
      const response = go("/");
      response.cookies.set("fp2", session, { ...secure, maxAge: 28800 });
      return response;
    }
    if (action === "create" || action === "setpass") {
      const who = await identity();
      if (!who) return go("/");
      const pass = String(f.get("password") || "");
      if (pass.length < 12 || pass.length > 256 || pass !== f.get("repeat"))
        throw new RangeError(
          "Use 12–256 characters and enter the same password twice.",
        );
      const salt = secret();
      const digest = await promisify(scrypt)(pass, salt, 64);
      await db.query("begin");
      await db.query("set local role fp2_app");
      await db.query("select set_config('fp.actor',$1,true)", [who]);
      if (action === "create")
        await db.query("select fp2.member_create($1,$2,$3,$4,$5,$6)", [
          get("name"),
          get("username"),
          get("contact"),
          get("role"),
          salt,
          digest,
        ]);
      else
        await db.query("select fp2.member_password_set($1,$2,$3)", [
          get("member"),
          salt,
          digest,
        ]);
      await db.query("commit");
      return go(team);
    }
    if (!["invite","reinvite", "cancel", "forgot"].includes(action))
      return new Response(null, { status: 400 });
    checkRecipient(email);
    if (reset && (await isStaff(email))) {
      const key = secret();
      const send = (
        await pool.query("select fp2.staff_forgot($1,$2) as ok", [
          email,
          hash(key),
        ])
      ).rows[0].ok;
      if (send)
        await accountMail(
          email,
          "staff-reset",
          origin + "/admin?view=setup#" + key,
        );
      return go(done);
    }
    const member = reset
      ? (
          await db.query("select member from fp2.accounts where email=$1", [
            email,
          ])
        ).rows[0]?.member
      : actor;
    if (!member) return go(reset ? done : "/");
    await db.query("begin");
    await db.query("set local role fp2_app");
    await db.query("select set_config('fp.actor',$1,true)", [member]);
    const user = (
      await db.query("select * from fp2.members where id=$1", [member])
    ).rows[0];
    if (!user || (!reset && user.role !== "Owner"))
      throw new RangeError("Only owners can manage invitations.");
    const company = user.company;
    await db.query("select pg_advisory_xact_lock(hashtext($1::text))", [
      company,
    ]);
    const count = (await db.query("select count(*)::int n from fp2.members"))
      .rows[0].n;
    const capacity = (
      await db.query("select seats from fp2.companies where id=fp2.org()")
    ).rows[0].seats;
    await db.query("reset role");
    const args = [company, email];
    if (action === "cancel") {
      await db.query(
        "delete from fp2.account_links where company=$1 and email=$2 and purpose<>'reset'",
        args,
      );
    } else {
      const role = reset ? "reset" : get("role");
      if (reset) {
        const recent = await db.query(
          "select 1 from fp2.account_links where company=$1 and email=$2 and purpose='reset' and issued>now()-interval '1 minute'",
          args,
        );
        if (recent.rowCount) {
          await db.query("rollback");
          return go(done);
        }
        await db.query(
          "delete from fp2.account_links where company=$1 and email=$2 and purpose='reset'",
          args,
        );
      } else {
        if (!["Reviewer", "Preparer", "Approver"].includes(role))
          throw new RangeError("Choose Preparer, Reviewer or Approver.");
        await db.query(
          "delete from fp2.account_links where company=$1 and expires<=now()",
          [company],
        );
        if(action==="reinvite"&&!(await db.query("delete from fp2.account_links where company=$1 and email=$2 and purpose=$3 and creator=$4",[company,email,role,member])).rowCount)throw new RangeError("Invitation unavailable.");
        const pending = await db.query(
          "select email from fp2.account_links where company=$1 and purpose<>'reset'",
          [company],
        );
        if (count + pending.rows.length >= capacity)
          throw new RangeError("All seats are in use or reserved.");
        if (
          pending.rows.some((x) => x.email === email) ||
          (await db.query("select 1 from fp2.accounts where email=$1", [email]))
            .rowCount
        )
          throw new RangeError("This address cannot be invited again.");
      }
      const key = secret();
      await db.query(
        "insert into fp2.account_links(token,company,email,creator,purpose,expires) values($1,$2,$3,$4,$5,now()+$6::interval)",
        [
          hash(key),
          company,
          email,
          member,
          role,
          reset ? "30 minutes" : "48 hours",
        ],
      );
      mail = { to: email, role, url: origin + "/?view=join#" + key };
    }
    await db.query(
      "insert into fp2.account_events(company,actor,action) values($1,$2,$3)",
      [company, member, action],
    );
    await db.query("commit");
    if (mail) {
      try {
        await accountMail(mail.to, mail.role, mail.url);
      } catch (e) {
        console.error("Mail failed:", e instanceof Error ? e.message : e);
        if (!reset)
          return go(team + "&error=" + encodeURIComponent("Invitation saved, but email delivery failed. Check the sender settings, then resend the invitation from Team."));
      }
    }
    return go(reset ? done : team);
  } catch (e) {
    await db.query("rollback");
    if (reset) return go(done);
    // Messages the database gives for a direct create or reset, worded for an Owner.
    const told: Record<string, string> = {
      "Only owners can manage invitations": "Only owners can manage invitations.",
      "Choose a role": "Choose Preparer, Reviewer or Approver.",
      "Enter their name": "Enter their name.",
      "Choose a username between 3 and 80 characters":
        "Choose a username between 3 and 80 characters.",
      "Enter a valid email, or leave it blank":
        "Enter a valid email, or leave it blank.",
      "Customer unavailable or closed": "This company is closed.",
      "No free seats":
        "All seats are in use or reserved. Ask the platform admin to raise the seat limit.",
      "That username is taken": "That username is already in use.",
      "Member not found": "That member is not in this company.",
    };
    const said = e instanceof Error ? told[e.message] : undefined;
    return go(
      back +
        "&error=" +
        encodeURIComponent(
          e instanceof RangeError
            ? e.message
            : said ||
              "Unable to complete this request. Check the link or try again.",
        ) +
        (action === "finish" && /^[a-f0-9]{64}$/.test(token)
          ? "#" + token
          : ""),
    );
  } finally {
    db.release();
  }
}
export async function GET(req: Request) {
  const key = req.headers.get("authorization")?.slice(7) || "";
  const link = (
    await pool.query(
      "select email,purpose,c.name as company,creator from fp2.account_links l join fp2.companies c on c.id=l.company where not c.closed and token=$1 and expires>now()",
      [hash(key)],
    )
  ).rows[0];
  let info = null;
  if (link) {
    const { creator, ...rest } = link;
    // The person invited is told who asked them; a reset needs no name.
    const inviter =
      link.purpose === "reset"
        ? undefined
        : await transaction(
            creator,
            "join",
            async (db) =>
              (
                await db.query("select name from fp2.members where id=$1", [
                  creator,
                ])
              ).rows[0]?.name,
          );
    info = { ...rest, inviter };
  }
  return Response.json(info, {
    headers: { "Cache-Control": "no-store" },
  });
}

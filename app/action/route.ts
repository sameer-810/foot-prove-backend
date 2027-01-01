import { reportPdf, reportCsv } from "../../lib/documents";
import { impacts } from "../../lib/impact";
import { possibleDuplicates } from "../../lib/phase3";
import { needsCheck } from "../../lib/evidence";
import { correction, duplicateFiles } from "../../lib/corrections";
import { reuseMatch, type FileRow } from "../../lib/ledger";
import { maskUpload } from "../../lib/mask";
import { applicable } from "../../lib/rates";
import { checkRecipient, deliver } from "../../lib/mail";
import { isStaff, staffLogin } from "../../lib/platform";
import { after, NextResponse } from "next/server";
import { dispatchSafely } from "../../lib/dispatch";
import { randomInt, randomUUID } from "node:crypto";
import {
  hash,
  secret,
  pool,
  transaction,
  secure,
  identity,
  login,
  logout,
  address,
} from "../../lib/db";
import {
  complete,
  fuels,
  day,
  ledger,
  questionsFor,
  type Row,
} from "../../lib/ledger";
import { samples } from "../../lib/sample";
import { csvRecords, parseCsv } from "../../lib/csv";

function ensure(
  ok: unknown,
  message = "This action is unavailable. Refresh and try again.",
): asserts ok {
  if (!ok) throw new RangeError(message);
}
export async function POST(req: Request) {
  const origin = process.env.APP_ORIGIN;
  if (!origin || req.headers.get("origin") !== origin)
    return new Response("Invalid origin", { status: 403 });
  const go = (path: string) =>
    NextResponse.redirect(new URL(path, origin), 303);
  const f = await req.formData();
  const field = (name: string) => String(f.get(name) ?? "").trim();
  const pressed = field("action"),
    // The Adjust button is a reuse that opens the copies for editing.
    action = pressed === "adjustReuse" ? "reuse" : pressed,
    id = field("id"),
    token = field("token");
  let back = "/";

  try {
    if (action === "out") {
      const res = go("/");
      await logout();
      res.cookies.delete("fp2");
      res.cookies.delete("viewer");
      return res;
    }
    if (action === "login") {
      // One login page for everyone: a platform admin's email opens the
      // platform admin dashboard instead of a company workspace.
      if (await isStaff(field("email"))) {
        const key = await staffLogin(
          field("email"),
          String(f.get("password") ?? ""),
          address(req),
        );
        ensure(key, "Check your email and password.");
        const res = go("/admin");
        res.cookies.set("fp_ops", key, {
          ...secure,
          path: "/admin",
          maxAge: 14400,
        });
        return res;
      }
      const session = await login(
        field("email"),
        String(f.get("password")),
        address(req),
      );
      ensure(session, "Check your email and password.");
      const res = go("/");
      res.cookies.set("fp2", session, {
        ...secure,
        maxAge: 28800,
      });
      return res;
    }
    if (action === "code" || action === "open") {
      ensure(/^[a-f0-9]{64}$/.test(token));
      back = "/?invite=1";
      if (action === "code") {
        const code = String(randomInt(100000, 1000000));
        const db = await pool.connect();
        try {
          await db.query("begin");
          const result = await db.query(
            `update fp2.links l set code=$2,expires=now()+interval '10 minutes',tries=0
     from fp2.jobs j where j.id=l.job and j.stage='Released' and token=$1 and revoked_at is null and valid_until>now() and (expires is null or expires<now()+interval '9 minutes') returning j.data->>'email' as email,l.job`,
            [hash(token), hash(token + code)],
          );
          ensure(
            result.rowCount,
            "Wait a minute before requesting another code, or check your link.",
          );
          await deliver(result.rows[0].email, { code });
          await db.query(
            "insert into fp2.events(job,event) values($1,'Code requested')",
            [result.rows[0].job],
          );
          await db.query("commit");
        } catch (e) {
          await db.query("rollback");
          throw e;
        } finally {
          db.release();
        }
        return go(back + "&sent=1#" + token);
      }
      const session = secret();
      const result = await pool.query(
        `update fp2.links set tries=tries+1,
    session_hash=case when code=$2 then $3 else session_hash end,
    until_at=case when code=$2 then now()+interval '30 minutes' else until_at end,
    code=case when code=$2 then null else code end
    where token=$1 and revoked_at is null and valid_until>now() and code is not null and expires>now() and tries<5 returning session_hash=$3 as valid,job`,
        [hash(token), hash(token + field("code")), hash(session)],
      );
      ensure(
        result.rows[0]?.valid,
        "Invalid or expired code. Try again or request a new one.",
      );
      await pool.query(
        "insert into fp2.events(job,event) values($1,'Code verified')",
        [result.rows[0].job],
      );
      const res = go("/?report=1");
      res.cookies.set("viewer", session, { ...secure, maxAge: 1800 });
      return res;
    }
    const actor = await identity();
    if (!actor) return new Response("Sign in first.", { status: 401 });
    const dest = await transaction(actor, action, async (db) => {
      const user = (
        await db.query("select * from fp2.members where id=$1", [actor])
      ).rows[0];
      ensure(user);
      const owner = user.role === "Owner";
      const org = (
        await db.query("select * from fp2.companies where id=fp2.org()")
      ).rows[0];
      ensure(org && !org.closed);
      if (action !== "revoke")
        ensure(
          !org.until_at || org.until_at > new Date(),
          "Plan expired. Ask the owner to renew.",
        );
      await db.query("select pg_advisory_xact_lock(hashtext(fp2.org()::text))");
      if (action === "create") {
        await db.query(
          "select pg_advisory_xact_lock(hashtext(fp2.org()::text))",
        );
        if (org.plan === "pilot")
          ensure(
            !(await db.query("select 1 from fp2.jobs limit 1")).rowCount,
            "The pilot includes one request. Upgrade under Billing.",
          );
        const site = field("scope");
        const sites = (await db.query("select name from fp2.sites")).rows;
        ensure(
          sites.length ? sites.some((x) => x.name === site) : !site,
          "Select a company site.",
        );
        back = "/?view=new";
        ensure(owner);
        const buyer = field("buyer"),
          email = field("email"),
          start = field("start"),
          end = field("end"),
          due = field("due");
        ensure(
          buyer &&
            /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
            day(due) >= day(end) &&
            day(end) >= day(start) &&
            day(end) - day(start) < 366,
          "Check buyer, email and dates. The deadline must follow the reporting period.",
        );
        checkRecipient(email);
        const fuel = field("fuel"),
          unit = field("unit");
        const selected = await applicable(db, start, fuel, unit);
        const demo = fuel === "demo" && unit === "L";
        ensure(
          demo || selected,
          "No published rate for this fuel, unit and start date.",
        );
        const factor = selected
          ? selected
          : (
              await db.query("select * from fp2.factors where name=$1", [
                "Factor set 2026 · Diesel · Demo",
              ])
            ).rows[0];
        const attachment = f.get("attachment");
        const file =
          attachment instanceof File && attachment.size ? attachment : null;
        const ext = file?.name.split(".").pop()?.toLowerCase() || "";
        const types: Record<string, string> = {
          pdf: "application/pdf",
          docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        };
        const bytes = file ? Buffer.from(await file.arrayBuffer()) : null;
        if (bytes)
          ensure(
            bytes.length <= 20971520 &&
              ["pdf", "docx", "xlsx"].includes(ext) &&
              (ext === "pdf"
                ? bytes.subarray(0, 5).toString() === "%PDF-"
                : bytes.subarray(0, 4).toString("hex") === "504b0304"),
            "Choose a PDF, DOCX or XLSX buyer form up to 20 MB.",
          );
        const assignee = field("assignee"),
          reviewer = field("reviewer") || org.settings.reviewer;
        for (const [person, role] of [
          [assignee, "Preparer"],
          [reviewer, "Reviewer"],
        ])
          if (person)
            ensure(
              (
                await db.query(
                  "select 1 from fp2.members where company=fp2.org() and id=$1 and role=$2 and not suspended",
                  [person, role],
                )
              ).rowCount,
              "Select an active team member.",
            );
        const typed = f
          .getAll("custom")
          .map((x) => String(x).trim())
          .map((label, i) => ({ label, format: String(f.getAll("format")[i]) }))
          .filter((x) => x.label);
        ensure(
          typed.every((x) =>
            ["text", "number", "date", "yes/no"].includes(x.format),
          ),
        );
        const data = {
          instructions: field("instructions"),
          assignee,
          formats: typed.map((x) => x.format),
          org: org.name,
          ownerName: user.name,
          logo: org.settings.logo,
          site,
          reviewer,
          allowReuse: !!field("allowReuse") && !!site,
          reportId: randomUUID(),
          attachment: file
            ? { id: randomUUID(), type: types.pdf, ext: "pdf", masked: true }
            : undefined,
          buyer,
          email,
          start,
          end,
          due,
          files: [],
          unit,
          fuel: demo ? undefined : fuel,
          factorId: selected?.id,
          factor: Number(factor.kg),
          factorName: factor.name,
          questions: [
            ...questionsFor(demo ? undefined : fuel),
            ...typed.map((x) => x.label),
            ...field("questions")
              .split("\n")
              .filter((q) => q.trim()),
          ],
        };
        const row = (
          await db.query(
            "insert into fp2.jobs(company,data) values($1,$2) returning id",
            [user.company, data],
          )
        ).rows[0];
        if (bytes)
          await db.query(
            "insert into fp2.files(job,id,content) values($1,$2,$3)",
            [row.id, data.attachment!.id, await maskUpload(bytes!, ext)],
          );
        return "/?id=" + row.id;
      }
      ensure(/^[a-f0-9-]{36}$/.test(id));
      const job: Row = (
        await db.query(
          ["correct", "revoke", "resend", "renew"].includes(action)
            ? "select * from fp2.jobs where id=$1"
            : "select * from fp2.jobs where id=$1 for update",
          [id],
        )
      ).rows[0];
      ensure(
        job && job.version === Number(field("version")),
        "This request changed. Reload the latest version.",
      );
      const root = job.data;
      const index = Number(field("stream") || 0);
      const j = [
          "upload",
          "csv",
          "entry",
          "estimate",
          "sample",
          "reuse",
          "aside",
          "resolveDuplicate",
          "distinct",
          "saveLater",
        ].includes(action)
          ? fuels(root)[index]
          : root,
        base = "/?id=" + id;
      ensure(j);
      back =
        base +
        "&stream=" +
        index +
        "&view=" +
        encodeURIComponent(field("view")) +
        "&file=" +
        encodeURIComponent(field("file"));
      let stage = job.stage,
        next = "workspace";
      const now = new Date().toISOString();
      if (action === "assign") {
        ensure(owner && ["Draft", "Returned", "Review"].includes(stage));
        for (const key of ["assignee", "reviewer"] as const) {
          const member = field(key);
          if (member)
            ensure(
              (
                await db.query(
                  "select 1 from fp2.members where id=$1 and role=$2 and not suspended",
                  [member, key === "assignee" ? "Preparer" : "Reviewer"],
                )
              ).rowCount,
            );
          root[key] = member;
        }
        await db.query(
          "update fp2.jobs set data=$1,version=version+1 where id=$2",
          [root, id],
        );
        return base;
      }
      if (user.role === "Reviewer" && root.reviewer)
        ensure(root.reviewer === actor, "Assigned to another reviewer.");
      if (user.role === "Preparer" && root.assignee && action !== "correct")
        ensure(root.assignee === actor, "Assigned to another preparer.");
      if (
        [
          "submit",
          "check",
          "approve",
          "figure",
          "release",
          "refreshInputs",
          "returnField",
        ].includes(action)
      ) {
        const affected = await impacts(
          db,
          job,
          (await db.query("select * from fp2.jobs where stage='Released'"))
            .rows,
        );
        if (action === "refreshInputs") {
          ensure(
            (owner || user.role === "Preparer") &&
              affected.length &&
              field("confirm"),
          );
          for (const { index, changed, updated } of affected) {
            const part = fuels(root)[index];
            if (changed.length) {
              part.files = [];
              delete part.reason;
              delete part.reused;
            }
            if (updated)
              Object.assign(part, {
                factorId: updated.id,
                factor: updated.kg,
                factorName: updated.name,
              });
          }
          for (const key of [
            "run",
            "approved",
            "by",
            "comment",
            "answer",
            "extra",
            "sources",
          ] as const)
            delete root[key];
          root.prepared = actor;
          root.preparedName = user.name;
          await db.query(
            "update fp2.jobs set stage='Draft',data=$1,version=version+1 where id=$2",
            [root, id],
          );
          return base;
        }
        ensure(
          !affected.length,
          "Refresh changed inputs and submit a new calculation for review.",
        );
      }
      if (action === "resend") {
        ensure(owner && stage === "Released" && field("rotate"));
        const token = secret();
        ensure(
          (
            await db.query("select fp2.rotate_report($1,$2) ok", [
              id,
              hash(token),
            ])
          ).rows[0].ok,
          "This link is expired or revoked.",
        );
        await deliver(j.email, {
          org: j.org,
          link: origin + "/?invite=1#" + token,
          message: j.message || "",
          start: j.start,
          end: j.end,
        });
        return base;
      }
      if (action === "renew") {
        ensure(owner && stage === "Released" && field("confirm"));
        const days = Number(field("days") || 30);
        ensure(
          Number.isInteger(days) && days >= 1 && days <= 90,
          "Choose 1 to 90 days.",
        );
        ensure(
          /^https:\/\//.test(origin) ||
            /^http:\/\/127\.0\.0\.1:\d+$/.test(origin),
          "Configure an HTTPS origin for external reports.",
        );
        const token = secret();
        ensure(
          (
            await db.query("select fp2.renew_report($1,$2,$3) ok", [
              id,
              hash(token),
              days,
            ])
          ).rows[0].ok,
          "This report still has a working link, or a newer release replaced it.",
        );
        await deliver(j.email, {
          org: j.org,
          link: origin + "/?invite=1#" + token,
          message: j.message || "",
          start: j.start,
          end: j.end,
        });
        return base;
      }
      if (action === "correct") {
        ensure(
          (owner || user.role === "Preparer") && org.plan !== "pilot",
          "Corrections require an owner or preparer on the subscription.",
        );
        ensure(
          !(
            await db.query(
              "select id from fp2.jobs where data->>'previous'=$1",
              [id],
            )
          ).rowCount,
          "A correction already exists.",
        );
        return "/?id=" + (await correction(db, job, field("reason")));
      }
      if (action === "check") {
        ensure(
          user.role === "Reviewer" &&
            stage === "Review" &&
            root.prepared !== actor &&
            needsCheck(root).some((x) => x.id === field("file")),
        );
        await db.query(
          "insert into fp2.checks(job,run,file) values($1,$2,$3) on conflict do nothing",
          [id, root.run, field("file")],
        );
        return base + "#field-check";
      }
      if (action === "returnField") {
        const check = needsCheck(root).find((x) => x.id === field("file"));
        ensure(
          user.role === "Reviewer" &&
            stage === "Review" &&
            root.prepared !== actor &&
            check &&
            field("suggested") &&
            field("comment"),
          "Select a pending field and explain the correction.",
        );
        root.comment = check.field + ": " + field("comment");
        root.issues ??= [];
        root.issues.push({
          file: check.file,
          field: check.key,
          suggested: field("suggested").slice(0, 140),
          comment: field("comment"),
          run: root.run,
          by: user.name,
          created: now,
        });
        await db.query(
          "update fp2.jobs set data=$1,stage='Returned',version=version+1 where id=$2",
          [root, id],
        );
        return "/?view=decisions";
      }
      if (action === "revoke") {
        ensure(owner && stage === "Released" && field("confirm"));
        ensure(
          (await db.query("select fp2.revoke_access($1) ok", [id])).rows[0].ok,
        );
        return base;
      }
      if (action === "release") {
        // Signed off by the Owner or a director (Approver).
        ensure(
          (owner || user.role === "Approver") &&
            stage === "Approved" &&
            field("confirm"),
        );
        ensure(
          field("title").length <= 60,
          "Enter a job title of up to 60 characters.",
        );
        stage = "Released";
        j.director = {
          name: user.name,
          title:
            field("title") || (user.role === "Approver" ? "Director" : "Owner"),
          created: now,
        };
        j.signoffs = (
          await db.query(
            "select d.figure,m.name,d.created from fp2.decisions d join fp2.members m on m.id=d.reviewer where job=$1 and run=$2 order by figure",
            [id, j.run],
          )
        ).rows.map((d) => ({ ...d, created: d.created.toISOString() }));
        ensure(j.signoffs!.length === j.questions.length);
        j.released = now;
        j.share = !!field("share");
        j.message = field("message");
        next = "released";
      } else if (
        action === "approve" ||
        action === "figure" ||
        action === "return"
      ) {
        ensure(
          user.role === "Reviewer" &&
            stage === "Review" &&
            j.prepared !== actor,
        );
        if (action === "return") {
          ensure(field("comment"), "Tell the preparer what needs fixing.");
          j.comment =
            (field("issue") && j.questions[Number(field("issue"))]
              ? j.questions[Number(field("issue"))] + " · "
              : "") + field("comment");
          j.issues ??= [];
          j.issues.push({
            figure: field("issue") ? Number(field("issue")) : undefined,
            comment: field("comment"),
            run: j.run,
            by: user.name,
            created: now,
          });
          stage = "Returned";
        } else {
          const checks = (
            await db.query(
              "select file from fp2.checks where job=$1 and run=$2",
              [id, root.run],
            )
          ).rows;
          ensure(
            needsCheck(root).every((f) => checks.some((c) => c.file === f.id)),
            "Check all uncertain readings before approval.",
          );
          const selected =
            action === "figure"
              ? [Number(field("figure"))]
              : j.questions.map((_, i) => i);
          ensure(
            selected.every(
              (i) => Number.isInteger(i) && i >= 0 && i < j.questions.length,
            ),
          );
          await db.query(
            "insert into fp2.decisions(job,run,figure,reviewer) select $1,$2,unnest($3::int[]),$4 on conflict do nothing",
            [id, j.run, selected, actor],
          );
          const count = (
            await db.query(
              "select count(*)::int n from fp2.decisions where job=$1 and run=$2",
              [id, j.run],
            )
          ).rows[0].n;
          if (count < j.questions.length) return base + "#decisions";
          stage = "Approved";
          j.approved = now;
          j.by = user.name;
          for (const issue of j.issues || [])
            if (!issue.resolved) issue.resolved = now;
          delete j.comment;
        }
        next = "decisions";
      } else {
        ensure(
          (owner || user.role === "Preparer") &&
            ["Draft", "Returned"].includes(stage),
        );
        root.prepared = actor;
        root.preparedName = user.name;
        if (action === "saveLater") {
          const file = j.files.find((x) => x.id === field("file"));
          ensure(
            file && !file.number,
            "Save for later is available for new files.",
          );
          file.draft = Object.fromEntries(
            ["start", "end", "number", "litres", "counted", "supplier"].map(
              (k) => [k, field(k).slice(0, 140)],
            ),
          );
          next = "vault";
        } else if (action === "distinct" || action === "resolveDuplicate") {
          const a = field("file"),
            b = action === "distinct" ? field("other") : field("keep");
          ensure(
            a !== b &&
              possibleDuplicates(j).some(
                (p) =>
                  [p.a.id, p.b.id].includes(a) && [p.a.id, p.b.id].includes(b),
              ) &&
              field("reason"),
            "Choose a duplicate pair and record the reason.",
          );
          j.reconciliation ??= [];
          j.reconciliation.push({
            files: [a, b],
            decision: action === "distinct" ? "distinct" : "aside",
            reason: field("reason").slice(0, 500),
            actor,
            created: now,
          });
          if (action === "resolveDuplicate")
            j.files = j.files.filter((f) => f.id !== a);
          next = "reconcile";
        } else if (action === "aside") {
          ensure(j.files.some((x) => x.id === field("file")));
          j.files = j.files.filter((x) => x.id !== field("file"));
          next = "vault";
        } else if (action === "reuse" || action === "rejectReuse") {
          const src = (
            await db.query(
              "select * from fp2.jobs where id=$1 and stage='Released'",
              [field("source")],
            )
          ).rows[0];
          ensure(src && src.id !== id);
          ensure(
            !(
              await db.query(
                "select 1 from fp2.jobs where data->>'previous'=$1 and stage='Released'",
                [src.id],
              )
            ).rowCount,
            "Select the latest approved version.",
          );
          if (action === "rejectReuse")
            root.rejected = [...(root.rejected || []), src.id];
          else {
            const match = reuseMatch(src, root, j);
            ensure(
              match &&
                match.score >= 0.5 &&
                field("permission") &&
                !j.files.length &&
                org.plan !== "pilot",
              "This evidence is not eligible for reuse.",
            );
            j.files = structuredClone(match.files);
            j.reason = match.reason;
            j.reused = src.id;
            root.reusePermissions ??= [];
            root.reusePermissions.push({
              source: src.id,
              email: root.email,
              actor,
              created: now,
            });
            await duplicateFiles(db, src.id, id, j.files);
            next =
              pressed === "adjustReuse" || match.recommendation !== "Reuse"
                ? "vault"
                : "coverage";
          }
        } else if (action === "addFuel") {
          const item = await applicable(
            db,
            root.start,
            field("fuel"),
            field("unit"),
          );
          ensure(
            root.factorId &&
              item &&
              !fuels(root).some((x) => x.factorId === item.id),
            "Choose a different supported fuel or activity and unit.",
          );
          root.streams ??= [];
          root.streams.push({
            files: [],
            questions: root.questions,
            buyer: root.buyer,
            email: root.email,
            start: root.start,
            end: root.end,
            due: root.due,
            factor: item.kg,
            fuel: item.fuel,
            unit: item.unit,
            factorId: item.id,
            factorName: item.name,
          });
          next = "upload";
        } else if (action === "sample") {
          ensure(
            !j.factorId &&
              !j.files.length &&
              j.start === "2026-04-01" &&
              j.end === "2027-03-31",
            "Use an empty April 2026 to March 2027 request.",
          );
          ensure(
            !root.site || root.site === "Head office",
            "Sample files are for Head office only.",
          );
          j.files = structuredClone(samples);
          next = "coverage";
        } else if (action === "upload") {
          ensure(
            !root.site || field("site") === root.site,
            "Use the request site.",
          );
          const files = f.getAll("files") as File[];
          ensure(
            field("redacted") &&
              field("site") &&
              field("supplier") &&
              files.length > 0,
            "Confirm masking and enter a supplier and site.",
          );
          for (const file of files) {
            ensure(
              file instanceof File && file.size > 0 && file.size <= 20971520,
              "Each file must be under 20 MB.",
            );
            const bytes = Buffer.from(await file.arrayBuffer());
            const type =
              bytes.subarray(0, 5).toString() === "%PDF-"
                ? "application/pdf"
                : bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
                  ? "image/png"
                  : bytes.subarray(0, 3).toString("hex") === "ffd8ff"
                    ? "image/jpeg"
                    : "";
            const digest = hash(bytes);
            ensure(
              type &&
                !fuels(root).some((part) =>
                  part.files.some((x) => x.hash === digest),
                ),
              "Duplicate or unsupported file. Choose a new PDF, JPG or PNG.",
            );
            let reading: FileRow["reading"];
            const key = randomUUID();
            await db.query(
              "insert into fp2.files(job,id,content) values($1,$2,$3)",
              [
                id,
                key,
                await maskUpload(
                  bytes,
                  type.split("/")[1],
                  (value) => {
                    reading = value;
                  },
                  { supplier: field("supplier"), site: field("site") },
                ),
              ],
            );
            j.files.push({
              sourceTier: ["supplier", "verified", "internal"].includes(
                field("sourceTier"),
              )
                ? (field("sourceTier") as "supplier" | "verified" | "internal")
                : "supplier",
              id: key,
              type: "application/pdf",
              masked: true,
              reading,
              hash: digest,
              supplier: field("supplier"),
              site: field("site"),
            });
          }
          next = "vault";
        } else if (action === "csv") {
          // Typed records in bulk: one row per bill or statement. Each row is
          // kept as its own small CSV file, so it can be traced like an upload.
          const file = f.get("csv");
          ensure(
            file instanceof File && file.size > 0 && file.size <= 1048576,
            "Choose a CSV file up to 1 MB.",
          );
          ensure(
            !root.site || !field("site") || field("site") === root.site,
            "Use the request site.",
          );
          const parsed = parseCsv(
            Buffer.from(await file.arrayBuffer())
              .toString("utf8")
              .replace(/^\uFEFF/, ""),
          );
          const added = csvRecords(parsed, {
            unit: j.unit || "L",
            start: j.start,
            end: j.end,
            site: root.site || field("site"),
            supplier: field("supplier"),
            taken: j.files.flatMap((x) => (x.number ? [x.number] : [])),
          });
          const tier = ["supplier", "verified", "internal"].includes(
            field("sourceTier"),
          )
            ? (field("sourceTier") as "supplier" | "verified" | "internal")
            : "internal";
          for (const record of added) {
            const digest = hash(record.text);
            ensure(
              !fuels(root).some((part) =>
                part.files.some((x) => x.hash === digest),
              ),
              "Row " + record.row + " is already recorded.",
            );
            const key = randomUUID();
            await db.query(
              "insert into fp2.files(job,id,content) values($1,$2,$3)",
              [id, key, Buffer.from(record.text)],
            );
            j.files.push({
              sourceTier: tier,
              id: key,
              type: "text/csv",
              masked: true,
              hash: digest,
              supplier: record.supplier,
              site: record.site,
              number: record.number,
              start: record.start,
              end: record.end,
              litres: record.quantity,
              counted: record.counted,
            });
          }
          // Overlapping or out-of-period dates stop the whole file.
          ledger(j);
          next = j.files.every((x) => x.number) ? "coverage" : "vault";
        } else if (action === "entry") {
          const file = j.files.find((x) => x.id === field("file"));
          const start = field("start"),
            end = field("end"),
            number = field("number");
          const amount = (key: string) => {
            ensure(
              /^\d{1,8}(\.\d{1,3})?$/.test(field(key)),
              "Enter a quantity with up to three decimal places.",
            );
            return Number(field(key));
          };
          const litres = amount("litres"),
            counted =
              start < j.start || end > j.end ? amount("counted") : litres;
          ensure(
            file &&
              number &&
              field("supplier") &&
              day(start) <= day(end) &&
              counted <= litres &&
              litres > 0,
            "Check the statement reference, dates and in-period quantity.",
          );
          ensure(
            !j.files.some(
              (x) =>
                x !== file && x.number?.toLowerCase() === number.toLowerCase(),
            ),
            "This statement number is already recorded.",
          );
          ensure(
            !file.reading?.unit ||
              (j.unit || "L")
                .toLowerCase()
                .startsWith(file.reading.unit.toLowerCase()) ||
              field("verifyUnit"),
            "Check the source unit before confirming.",
          );
          const similar = j.files.find(
            (x) =>
              x !== file &&
              x.number &&
              x.number.replace(/[^a-z0-9]/gi, "").toLowerCase() ===
                number.replace(/[^a-z0-9]/gi, "").toLowerCase(),
          );
          ensure(
            !similar || field("distinction"),
            "Similar reference " +
              similar?.number +
              ". Compare both statements and explain why they differ.",
          );
          file.distinction = similar ? field("distinction") : undefined;
          delete file.draft;
          Object.assign(file, {
            start,
            end,
            number,
            litres,
            counted,
            supplier: field("supplier"),
          });
          ledger(j);
          const pending = j.files.find((x) => !x.number);
          if (field("advance") && pending) next = "entry&file=" + pending.id;
          else next = j.files.every((x) => x.number) ? "coverage" : "vault";
        } else if (action === "estimate") {
          const l = ledger(j);
          ensure(
            l.covered &&
              l.missing &&
              j.files.every((x) => x.number) &&
              field("reason"),
            "Confirm every file and give a reason for the gap.",
          );
          j.reason = field("reason");
          next = "calculate";
        } else if (action === "submit") {
          ensure(
            fuels(root).every((p) => !possibleDuplicates(p).length),
            "Resolve possible duplicates in Fix problems before review.",
          );
          ensure(
            complete(root) && field("answer"),
            "Complete evidence, estimates and every answer first.",
          );
          j.answer = field("answer");
          j.extra = j.questions.slice(5).map((_, i) => field("extra" + i));
          j.sources = j.extra.map((_, i) => field("source" + i));
          j.extra.forEach((v, i) => {
            const kind = j.formats?.[i];
            if (kind === "number")
              ensure(Number.isFinite(Number(v)), "Enter a numeric answer.");
            if (kind === "date") day(v);
            if (kind === "yes/no") ensure(["Yes", "No"].includes(v));
            if (j.sources![i])
              ensure(
                fuels(root).some((p) =>
                  p.files.some((x) => x.id === j.sources![i]),
                ),
              );
          });
          ensure(j.extra.every(Boolean), "Answer every question.");
          for (const issue of j.issues || [])
            if (!issue.resolved) issue.response = field("response") || j.answer;
          stage = "Review";
          j.run = job.version + 1;
        } else ensure(false);
        if (
          [
            "entry",
            "upload",
            "csv",
            "sample",
            "addFuel",
            "aside",
            "reuse",
            "resolveDuplicate",
            "distinct",
          ].includes(action)
        ) {
          if (!["addFuel", "reuse"].includes(action)) delete j.reason;
          delete root.answer;
          delete root.extra;
          delete root.run;
        }
      }
      await db.query(
        "update fp2.jobs set data=$1,stage=$2,version=version+1 where id=$3",
        [root, stage, id],
      );
      if (action === "release") {
        await db.query(
          "insert into fp2.artifacts(job,pdf,csv) values($1,$2,$3)",
          [
            id,
            Buffer.from(await reportPdf(j)),
            reportCsv(j),
          ],
        );
        const link = secret();
        const days = Number(field("days") || 30);
        ensure(
          Number.isInteger(days) && days >= 1 && days <= 90,
          "Choose 1 to 90 days.",
        );
        await db.query(
          "insert into fp2.links(job,token,valid_until) values($1,$2,now()+$3::int*interval '1 day')",
          [id, hash(link), days],
        );
        ensure(
          /^https:\/\//.test(origin) ||
            /^http:\/\/127\.0\.0\.1:\d+$/.test(origin),
          "Configure an HTTPS origin for external reports.",
        );
        await deliver(j.email, {
          org: j.org,
          link: origin + "/?invite=1#" + link,
          message: j.message || "",
          start: j.start,
          end: j.end,
        });
      }
      return next === "decisions"
        ? "/?view=decisions"
        : base +
            "&view=" +
            next +
            "&stream=" +
            (action === "addFuel" ? root.streams!.length : index);
    });

    if (["submit", "return", "approve", "release"].includes(action)) after(dispatchSafely);
    if (action === "upload" && req.headers.get("X-Footprove-Batch") === "1")
      return Response.json({ dest, version: Number(field("version")) + 1 });
    return go(dest);
  } catch (e) {
    if (!(e instanceof RangeError)) console.error("Action failed:", action, e);
    const message =
      e instanceof RangeError ||
      (e instanceof Error &&
        /^(Enter valid dates|These dates|The statement)/.test(e.message))
        ? (e as Error).message
        : "Unable to save. Check the connection and try again.";
    if (action === "upload" && req.headers.get("X-Footprove-Batch") === "1")
      return Response.json({ error: message }, { status: 422 });
    return go(
      back +
        (back.includes("?") ? "&" : "?") +
        "error=" +
        encodeURIComponent(message) +
        (back === "/?invite=1" ? "#" + token : ""),
    );
  }
}

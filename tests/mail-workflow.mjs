import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function checkMailQueue(db, users) {
  await db.query("begin");
  try {
    // Frozen instants verify UK time even when the database host is elsewhere.
    for (const [instant, expected] of [
      ["2026-01-05T08:59:59Z", null], ["2026-01-05T09:00:00Z", "2026-02"],
      ["2026-07-06T07:59:59Z", null], ["2026-07-06T08:00:00Z", "2026-28"],
      ["2026-07-07T08:00:00Z", "2026-28"],
    ]) assert.equal((await db.query("select fp2.summary_week($1) week", [instant])).rows[0].week, expected);
    await db.query("update fp2.notices set mailed=true");
    await db.query("update fp2.profiles set settings='{}'");
    await db.query("select set_config('fp.actor',$1,true),set_config('fp.action','new',true)", [users.dave]);
    const company = (await db.query("select company from fp2.members where id=$1", [users.dave])).rows[0].company;
    const id = randomUUID();
    await db.query("insert into fp2.jobs(id,company,data) values($1,$2,jsonb_build_object('buyer','Queue test','due',(current_date+7)::text,'assignee',$3::text,'reviewer',$4::text))", [id,company,users.priya,users.sam]);
    await db.query("insert into fp2.profiles(member,settings) values($1,'{\"due\":true}') on conflict(member) do update set settings=excluded.settings", [users.priya]);
    const first = (await db.query("select * from fp2.schedule_mail() where job=$1", [id])).rows;
    assert.equal(first.length,1);
    assert.equal(first[0].email,"priya@northbank.example");
    assert.match(first[0].body,/Due within a week/);
    assert.equal((await db.query("select * from fp2.schedule_mail() where job=$1",[id])).rowCount,0,"Claimed mail must not be sent concurrently");
    await db.query("update fp2.notices set retry=now()-interval '1 second' where id=$1",[first[0].id]);
    assert.equal((await db.query("select * from fp2.schedule_mail() where job=$1",[id])).rows[0].id,first[0].id,"Failed delivery is retried");
    await db.query("select fp2.sent($1)",[first[0].id]);
    assert.equal((await db.query("select * from fp2.schedule_mail() where job=$1",[id])).rowCount,0);
    await db.query("update fp2.notices set mailed=false,retry=null where id=$1",[first[0].id]);
    await db.query("update fp2.profiles set settings='{}' where member=$1",[users.priya]);
    assert.equal((await db.query("select * from fp2.schedule_mail() where job=$1",[id])).rowCount,0,"Opt-out suppresses pending mail");
    await db.query("update fp2.profiles set settings='{\"due\":true}' where member=$1",[users.priya]);
    // A suspension is blocked while the member holds active work or is the company's
    // last Preparer, so give the job a spare Preparer first, as the real app would.
    const spare = randomUUID();
    await db.query("insert into fp2.members values($1,$2,$3,$4)", [spare, company, "Spare Preparer", "Preparer"]);
    await db.query("select set_config('fp.actor',$1,true),set_config('fp.action','assign',true)", [users.dave]);
    await db.query("update fp2.jobs set data=jsonb_set(data,'{assignee}',to_jsonb($2::text)),version=version+1 where id=$1", [id, spare]);
    await db.query("update fp2.members set suspended=true where id=$1",[users.priya]);
    assert.equal((await db.query("select * from fp2.schedule_mail() where job=$1",[id])).rowCount,0,"Suspended users receive no mail");

    // A submission notice must reach only the assigned reviewer, never every
    // member the broad stage-change insert notified.
    const review = randomUUID();
    await db.query(
      "insert into fp2.jobs(id,company,stage,data) values($1,$2,'Review',jsonb_build_object('buyer','Review test','assignee',$3::text,'reviewer',$4::text))",
      [review, company, spare, users.sam],
    );
    await db.query("select fp2.notice($1,'Review test · Review','stage-1','all')", [review]);
    const toReview = (await db.query("select * from fp2.schedule_mail() where job=$1", [review])).rows;
    assert.equal(toReview.length, 1, "Only one recipient is notified of a submission");
    assert.equal(toReview[0].email, "sam@northbank.example", "The assigned reviewer is notified, not the preparer or owner");
    assert.equal((await db.query("select * from fp2.schedule_mail() where job=$1", [review])).rowCount, 0, "Claimed mail must not be sent concurrently");
    console.log("PASS: a submission notice reaches only the assigned reviewer");
    console.log("PASS: UK Monday summaries, recipient preferences, queue claims, retries and suspension");
  } finally { await db.query("rollback"); }
}

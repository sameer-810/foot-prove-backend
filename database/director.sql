begin;
-- Approver (director): signs reports off for release. Keeps the Owner's right
-- to release, so a company without a director works as before.
alter table fp2.members drop constraint if exists members_role_check;
alter table fp2.members add constraint members_role_check check(role in ('Owner','Preparer','Reviewer','Approver'));
alter table fp2.account_links drop constraint if exists account_links_purpose_check;
alter table fp2.account_links add constraint account_links_purpose_check check(purpose in ('Preparer','Reviewer','Approver','reset'));

create or replace function fp2.log_change() returns trigger language plpgsql security definer set search_path='' as $$
declare k text:=fp2.kind();
begin
 if tg_op='UPDATE' then
  if new.version<>old.version+1 or (
   (current_setting('fp.action',true)='assign' and k='Owner' and old.stage in ('Draft','Returned','Review') and new.stage=old.stage and new.data-'assignee'-'reviewer'=old.data-'assignee'-'reviewer')
   or (current_setting('fp.action',true)='refreshInputs' and k in ('Owner','Preparer') and old.stage<>'Released' and new.stage='Draft' and new.data->>'prepared'=fp2.actor()::text and new.data->'questions'=old.data->'questions' and new.data->'email'=old.data->'email')
   or (k in ('Preparer','Owner') and old.stage in ('Draft','Returned') and new.stage in ('Draft','Returned','Review') and
    new.data->>'prepared'=fp2.actor()::text and new.data->'factor'=old.data->'factor' and
    new.data->'questions'=old.data->'questions' and new.data->'email'=old.data->'email')
   or (k='Reviewer' and old.stage='Review' and old.data->>'prepared'<>fp2.actor()::text and new.stage in ('Returned','Approved')
    and new.data-'issues'-'comment'-'approved'-'by'=old.data-'issues'-'comment'-'approved'-'by')
   or (k in ('Owner','Approver') and old.stage='Approved' and new.stage='Released'
    and new.data-'signoffs'-'released'-'share'-'message'-'director'=old.data)
  ) is not true then raise exception 'Invalid transition';end if;
 end if;
 insert into fp2.audit values(new.id,new.company,fp2.actor(),new.version,current_setting('fp.action',true),new.stage,new.data,now());
 return new;
end$$;

drop policy if exists freeze_report on fp2.artifacts;
create policy freeze_report on fp2.artifacts for insert to fp2_app with check(fp2.kind() in ('Owner','Approver') and exists(select from fp2.jobs j where j.id=job and stage='Released'));
drop policy if exists new_link on fp2.links;
create policy new_link on fp2.links for insert with check(fp2.kind() in ('Owner','Approver') and exists(select from fp2.jobs where id=job and stage='Released'));

-- Only preparers and reviewers must always have someone left.
create or replace function fp2.change_role(who uuid,r text) returns void language plpgsql security definer set search_path='' as $$
declare oldrole text;
begin
perform 1 from fp2.companies where id=fp2.org() for update;
select role into oldrole from fp2.members where id=who and company=fp2.org();
if fp2.kind()<>'Owner' or oldrole is null or oldrole='Owner' or r not in ('Reviewer','Preparer','Approver')
 or (oldrole in ('Preparer','Reviewer') and (select count(*) from fp2.members where company=fp2.org() and role=oldrole)<2) then raise exception 'Keep at least one preparer and reviewer';end if;
update fp2.members set role=r where id=who;
delete from fp2.sessions where member=who;
insert into fp2.account_events(company,actor,action) values(fp2.org(),fp2.actor(),'Changed role '||who||' to '||r);
end$$;
create or replace function fp2.guard_access() returns trigger language plpgsql as $$
begin
if (new.suspended or new.role<>old.role) and (exists(select from fp2.jobs where company=old.company and stage in ('Draft','Returned','Review') and old.id::text in (data->>'assignee',data->>'reviewer'))
 or (old.role in ('Preparer','Reviewer') and not exists(select from fp2.members where company=old.company and id<>old.id and role=old.role and not suspended))) then raise exception 'Reassign active work first';end if;
return new;end$$;
create or replace function fp2.set_access(who uuid,blocked boolean) returns void language plpgsql security definer set search_path='' as $$
declare r text;
begin
perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(fp2.org()::text));
select role into r from fp2.members where id=who and company=fp2.org() for update;
if fp2.kind()<>'Owner' or r is null or r='Owner' then raise exception 'Owner required';end if;
if blocked and r in ('Preparer','Reviewer') and (select count(*) from fp2.members where company=fp2.org() and role=r and not suspended and id<>who)=0 then raise exception 'Keep an active member';end if;
update fp2.members set suspended=blocked where id=who;
delete from fp2.sessions where member=who;
insert into fp2.account_events(company,actor,action) values(fp2.org(),fp2.actor(),(case when blocked then 'Suspended ' else 'Restored ' end)||who);
end$$;

-- Who caused each notification, so the list can say so.
alter table fp2.notices add column if not exists actor uuid default fp2.actor();

-- Emails: directors hear when a report is ready for sign-off, and anyone can
-- ask for one weekly summary per open request.
-- UK Monday at 09:00, with catch-up after downtime and a stable weekly key.
create or replace function fp2.summary_week(at_time timestamptz) returns text language sql immutable set search_path='' as $$
select case when at_time at time zone 'Europe/London' >= date_trunc('week',at_time at time zone 'Europe/London')+interval '9 hours'
then to_char(at_time at time zone 'Europe/London','IYYY-IW') end
$$;
revoke all on function fp2.summary_week(timestamptz) from public;
grant execute on function fp2.summary_week(timestamptz) to fp2_server;
create or replace function fp2.schedule_mail() returns table(id uuid,email text,body text,job uuid) language plpgsql security definer set search_path='' as $$
begin
insert into fp2.notices(member,job,body,kind) select m.id,j.id,(j.data->>'buyer')||' · Due within a week','due' from fp2.members m join fp2.jobs j on j.company=m.company where j.stage<>'Released' and (j.data->>'due')::date between current_date and current_date+7 and not m.suspended on conflict do nothing;
insert into fp2.notices(member,job,body,kind) select m.id,j.id,(j.data->>'buyer')||' · Weekly summary: '||j.stage||'. Due '||(j.data->>'due'),'weekly-'||fp2.summary_week(now()) from fp2.members m join fp2.jobs j on j.company=m.company join fp2.profiles p on p.member=m.id
 where j.stage<>'Released' and p.settings->>'weekly'='true' and not m.suspended and fp2.summary_week(now()) is not null
 and (m.role in ('Owner','Approver') or coalesce(nullif(j.data->>(case when m.role='Reviewer' then 'reviewer' else 'assignee' end),''),m.id::text)=m.id::text) on conflict do nothing;
return query
with queue as (
select n.id,a.email,n.body,n.job from fp2.notices n join fp2.members m on m.id=n.member join fp2.companies c on m.company=c.id join fp2.accounts a on a.member=m.id join fp2.jobs j on j.id=n.job left join fp2.profiles p on m.id=p.member
where not m.suspended and not c.closed and not n.mailed and n.created>now()-interval '7 days' and coalesce(n.retry,now())<=now() and n.attempts<8 and
(m.role in ('Owner','Approver') or coalesce(nullif(j.data->>(case when m.role='Reviewer' then 'reviewer' else 'assignee' end),''),m.id::text)=m.id::text)
and ((n.kind='due' and j.stage<>'Released' and p.settings->>'due'='true') or (n.body like '%Returned' and j.stage='Returned' and p.settings->>'returned'='true') or (n.body like '%Released' and (p.settings->>'released'='true' or (m.role='Owner' and c.settings->>'releaseEmail'='true'))) or (n.body like '%Review' and j.stage='Review' and m.id::text=j.data->>'reviewer') or (n.kind like 'remind%' and j.stage<>'Released')
 or (n.kind='weekly-'||fp2.summary_week(now()) and j.stage<>'Released' and p.settings->>'weekly'='true')
 or (n.body like '%Approved' and j.stage='Approved' and m.role in ('Owner','Approver') and p.settings->>'approved'='true'))
order by n.created limit 10 for update of n skip locked)
update fp2.notices n set attempts=n.attempts+1,retry=now()+interval '10 minutes' from queue q where q.id=n.id returning n.id,q.email,n.body,n.job;
end$$;
revoke all on function fp2.schedule_mail() from public,fp2_app;
grant execute on function fp2.schedule_mail() to fp2_server;

-- Carbon Reduction Plans (PPN 006). Each plan is a frozen record with its PDF;
-- a change is a new plan, so earlier versions stay as published.
create table if not exists fp2.plans(
 id uuid primary key default gen_random_uuid(),
 company uuid not null default fp2.org(),
 actor uuid not null default fp2.actor() references fp2.members,
 created timestamptz not null default now(),
 data jsonb not null,
 pdf bytea not null check(octet_length(pdf) between 1 and 20971520)
);
alter table fp2.plans enable row level security;
drop policy if exists plan_read on fp2.plans;
create policy plan_read on fp2.plans for select to fp2_app using(company=fp2.org());
drop policy if exists plan_write on fp2.plans;
create policy plan_write on fp2.plans for insert to fp2_app with check(company=fp2.org() and actor=fp2.actor() and fp2.kind() in ('Owner','Approver'));
revoke all on fp2.plans from public;
grant select,insert on fp2.plans to fp2_app;
commit;

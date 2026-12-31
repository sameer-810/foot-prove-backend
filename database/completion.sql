begin;
alter table fp2.members add column if not exists suspended boolean not null default false;
create or replace function fp2.rotate_report(target uuid,newhash text) returns boolean language plpgsql security definer set search_path='' as $$
begin
update fp2.links l set token=newhash,code=null,tries=0,expires=null,session_hash=null,until_at=null from fp2.jobs j where j.id=target and l.job=j.id and j.company=fp2.org() and fp2.kind()='Owner' and l.revoked_at is null and l.valid_until>now();
if not found then return false;end if;
insert into fp2.events(job,event,actor) values(target,'Replaced report link',fp2.actor());return true;
end$$;
revoke all on function fp2.rotate_report(uuid,text) from public;
grant execute on function fp2.rotate_report(uuid,text) to fp2_app;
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
   or (k='Owner' and old.stage='Approved' and new.stage='Released'
    and new.data-'signoffs'-'released'-'share'-'message'=old.data)
  ) is not true then raise exception 'Invalid transition';end if;
 end if;
 insert into fp2.audit values(new.id,new.company,fp2.actor(),new.version,current_setting('fp.action',true),new.stage,new.data,now());
 return new;
end$$;
create or replace function fp2.active(who uuid) returns boolean language sql security definer set search_path='' as $$
select not c.closed and not m.suspended from fp2.members m join fp2.companies c on c.id=m.company where m.id=who
$$;
create or replace function fp2.set_access(who uuid,blocked boolean) returns void language plpgsql security definer set search_path='' as $$
declare r text;
begin
perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(fp2.org()::text));
select role into r from fp2.members where id=who and company=fp2.org() for update;
if fp2.kind()<>'Owner' or r is null or r='Owner' then raise exception 'Owner required';end if;
if blocked and (select count(*) from fp2.members where company=fp2.org() and role=r and not suspended and id<>who)=0 then raise exception 'Keep an active member';end if;
update fp2.members set suspended=blocked where id=who;
delete from fp2.sessions where member=who;
insert into fp2.account_events(company,actor,action) values(fp2.org(),fp2.actor(),(case when blocked then 'Suspended ' else 'Restored ' end)||who);
end$$;
create or replace function fp2.guard_access() returns trigger language plpgsql as $$
begin
if (new.suspended or new.role<>old.role) and (exists(select from fp2.jobs where company=old.company and stage in ('Draft','Returned','Review') and old.id::text in (data->>'assignee',data->>'reviewer')) or not exists(select from fp2.members where company=old.company and id<>old.id and role=old.role and not suspended)) then raise exception 'Reassign active work first';end if;
return new;end$$;
drop trigger if exists staff_access on fp2.members;
create trigger staff_access before update of role,suspended on fp2.members for each row execute function fp2.guard_access();
revoke all on function fp2.set_access(uuid,boolean) from public;
grant execute on function fp2.set_access(uuid,boolean) to fp2_app;
create or replace view fp2.month_usage as
select company,date_trunc('month',created at time zone 'UTC')::date as month,sum((select count(*) from jsonb_array_elements(jsonb_build_array(record)||coalesce(record->'streams','[]')) p cross join jsonb_array_elements(p->'files') f where not exists(select from fp2.audit prior cross join jsonb_array_elements(jsonb_build_array(prior.record)||coalesce(prior.record->'streams','[]')) oldpart cross join jsonb_array_elements(oldpart->'files') oldfile where prior.job=a.job and prior.version=a.version-1 and oldfile->>'id'=f->>'id'))) as files from fp2.audit a where action='upload' group by 1,2;
grant select on fp2.month_usage to fp2_ops;
create or replace function fp2.invoice_log() returns trigger language plpgsql security definer set search_path='' as $$
begin
if new.paid is not null or new.due is not null then insert into fp2.platform_log(who,action,company) values('System',(case when new.paid is null then 'Invoice issued ' else 'Payment recorded ' end)||new.id,new.company);end if;return new;end$$;
drop trigger if exists invoice_events on fp2.orders;
create trigger invoice_events after insert or update of paid on fp2.orders for each row execute function fp2.invoice_log();
alter table fp2.library add column if not exists ends date;
alter table fp2.library add column if not exists geography text default 'UK';

create or replace view fp2.rate_periods as select id::text id,ends,geography from fp2.library where published is not null;
grant select on fp2.rate_periods to fp2_app;
create table if not exists fp2.payment_events(event text primary key,kind text,received timestamptz default now(),order_id uuid references fp2.orders,occurred bigint);
revoke all on fp2.payment_events from public;
grant select,insert on fp2.payment_events to fp2_server;
alter table fp2.companies add column if not exists billing_state text;
create or replace function fp2.billing_event(oid uuid,kind text,expiry timestamptz) returns void language plpgsql security definer set search_path='' as $$
declare cid uuid;
begin
select company into cid from fp2.orders where id=oid and provider='Stripe test' and plan='subscription' and paid is not null;
if not found then raise exception 'Awaiting checkout';end if;
if kind not in ('invoice.paid','invoice.payment_failed','customer.subscription.deleted') then raise exception 'Unknown event';end if;
if not exists(select from fp2.orders a join fp2.orders b on a.company=b.company where b.id=oid and a.paid>b.paid) then
update fp2.companies set billing_state=kind,until_at=case when kind='invoice.paid' then greatest(until_at,expiry) when kind='customer.subscription.deleted' then least(until_at,coalesce(expiry,now())) else until_at end where id=cid;
end if;
insert into fp2.platform_log(who,action,company) values('Stripe test',kind,cid);
end$$;
revoke all on function fp2.billing_event(uuid,text,timestamptz) from public;
grant execute on function fp2.billing_event(uuid,text,timestamptz) to fp2_server;
alter table fp2.notices add column if not exists attempts int default 0;
alter table fp2.notices add column if not exists retry timestamptz;
create or replace function fp2.schedule_mail() returns table(id uuid,email text,body text,job uuid) language plpgsql security definer set search_path='' as $$
begin
insert into fp2.notices(member,job,body,kind) select m.id,j.id,(j.data->>'buyer')||' · Due within a week','due' from fp2.members m join fp2.jobs j on j.company=m.company where j.stage<>'Released' and (j.data->>'due')::date between current_date and current_date+7 and not m.suspended on conflict do nothing;
return query
with queue as (
select n.id,a.email,n.body,n.job from fp2.notices n join fp2.members m on m.id=n.member join fp2.companies c on m.company=c.id join fp2.accounts a on a.member=m.id join fp2.jobs j on j.id=n.job left join fp2.profiles p on m.id=p.member
where not m.suspended and not c.closed and not n.mailed and n.created>now()-interval '7 days' and coalesce(n.retry,now())<=now() and n.attempts<8 and
(m.role='Owner' or coalesce(nullif(j.data->>(case when m.role='Reviewer' then 'reviewer' else 'assignee' end),''),m.id::text)=m.id::text)
and ((n.kind='due' and j.stage<>'Released' and p.settings->>'due'='true') or (n.body like '%Returned' and j.stage='Returned' and p.settings->>'returned'='true') or (n.body like '%Released' and (p.settings->>'released'='true' or (m.role='Owner' and c.settings->>'releaseEmail'='true'))) or (n.body like '%Review' and j.stage='Review' and m.id::text=j.data->>'reviewer') or (n.kind like 'remind%' and j.stage<>'Released'))
order by n.created limit 10 for update of n skip locked)
update fp2.notices n set attempts=n.attempts+1,retry=now()+interval '10 minutes' from queue q where q.id=n.id returning n.id,q.email,n.body,n.job;
end$$;
create or replace function fp2.sent(nid uuid) returns void language sql security definer set search_path='' as $$update fp2.notices set mailed=true where id=nid$$;
revoke all on function fp2.schedule_mail(),fp2.sent(uuid),fp2.outbox() from public,fp2_app;
grant execute on function fp2.schedule_mail(),fp2.sent(uuid) to fp2_server;
create table if not exists fp2.artifacts(job uuid primary key references fp2.jobs,pdf bytea not null,csv text not null);
alter table fp2.artifacts enable row level security;
drop policy if exists freeze_report on fp2.artifacts;
create policy freeze_report on fp2.artifacts for insert to fp2_app with check(fp2.kind()='Owner' and exists(select from fp2.jobs j where j.id=job and stage='Released'));
drop policy if exists frozen_read on fp2.artifacts;
create policy frozen_read on fp2.artifacts for select to fp2_server using(exists(select from fp2.jobs j where j.id=job and stage='Released'));
grant insert on fp2.artifacts to fp2_app;
grant select on fp2.artifacts to fp2_server;
create or replace function fp2.mark_password() returns trigger language plpgsql security definer set search_path='' as $$
begin insert into fp2.profiles(member,settings) values(new.member,jsonb_build_object('passwordChanged',now())) on conflict(member) do update set settings=fp2.profiles.settings||excluded.settings;return new;end$$;
drop trigger if exists changed_password on fp2.accounts;
create trigger changed_password after update of digest on fp2.accounts for each row execute function fp2.mark_password();
commit;
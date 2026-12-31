begin;
do $$begin if not exists(select from pg_roles where rolname='fp2_ops') then create role fp2_ops nologin;end if;end$$;
grant fp2_ops to fp2_server;
grant usage on schema fp2 to fp2_ops;
alter table fp2.companies add column if not exists seats int not null default 5 check(seats between 1 and 10000);
alter table fp2.companies add column if not exists since timestamptz default now();
alter table fp2.companies add column if not exists analyst text;
alter table fp2.orders add column if not exists due date;
create table if not exists fp2.staff(email text primary key,salt text not null,digest bytea not null);
create table if not exists fp2.staff_sessions(token text primary key,staff text references fp2.staff,expires timestamptz not null);
grant select on fp2.staff,fp2.staff_sessions to fp2_server;
grant insert,delete on fp2.staff_sessions to fp2_server;
create table if not exists fp2.platform_log(seq bigint generated always as identity primary key,at timestamptz default clock_timestamp(),who text not null,action text not null,company uuid);
create table if not exists fp2.support(id uuid default gen_random_uuid() primary key,company uuid references fp2.companies not null,staff text references fp2.staff not null,reason text not null,requested timestamptz default clock_timestamp(),approved timestamptz,until_at timestamptz,ended timestamptz,opened timestamptz);
create unique index if not exists support_one on fp2.support(company) where ended is null;
create table if not exists fp2.library(id uuid primary key default gen_random_uuid(),name text unique not null,source text not null,starts date not null,rates jsonb not null check(jsonb_typeof(rates)='array' and jsonb_array_length(rates)>0),published timestamptz);
create or replace function fp2.fixed() returns trigger language plpgsql as $$
begin raise exception 'Immutable record';end$$;
drop trigger if exists permanent on fp2.platform_log;
create trigger permanent before update or delete on fp2.platform_log for each row execute function fp2.fixed();
drop trigger if exists published on fp2.library;
create trigger published before update or delete on fp2.library for each row when(old.published is not null) execute function fp2.fixed();
create or replace view fp2.effective_rates as
 select l.id::text||':'||r.n as id,l.starts,l.name,l.published,r.rate->>'fuel' fuel,r.rate->>'unit' unit,(r.rate->>'kg')::float8 kg
 from fp2.library l cross join lateral jsonb_array_elements(l.rates) with ordinality r(rate,n) where published is not null;
grant select on fp2.effective_rates to fp2_app,fp2_server;
create or replace view fp2.customers as
 select c.id,c.name,c.plan,c.until_at,c.closed,c.since,c.seats,c.analyst,
 (select count(*) from fp2.members where company=c.id) used,
 (select count(*) from fp2.account_links where company=c.id and purpose<>'reset' and expires>now()) pending,
 (select m.name from fp2.members m where m.company=c.id and m.role='Owner' limit 1) owner,
 (select a.email from fp2.members m join fp2.accounts a on m.id=a.member where m.company=c.id and m.role='Owner' limit 1) email,
 (select string_agg(m.name,', ') from fp2.members m where m.company=c.id and m.role='Reviewer') reviewers,
 (select count(*) from fp2.jobs j where j.company=c.id and not(j.data?'previous')) requests,
 (select count(*) from fp2.jobs j where j.company=c.id and j.stage='Released') releases,
 (select count(*) from fp2.files f join fp2.jobs j on f.job=j.id where j.company=c.id) files
 from fp2.companies c;
create or replace view fp2.usage_invoices as
 select id,company,plan,amount,created,paid,due,provider from fp2.orders where paid is not null or due is not null;
create or replace view fp2.factor_runs as
 select coalesce(part->>'factorId','demo') factor,count(distinct(a.job,a.version)) runs
 from fp2.audit a cross join lateral jsonb_array_elements(jsonb_build_array(a.record)||coalesce(a.record->'streams','[]')) part
 where a.stage='Review' and a.action='submit' group by 1;
create or replace view fp2.quality as
 with records as (
 select distinct on (f->>'hash') f from fp2.audit a cross join lateral jsonb_array_elements(jsonb_build_array(a.record)||coalesce(a.record->'streams','[]')) part cross join lateral jsonb_array_elements(part->'files') f
 where a.action='entry' and f?'number' and f?'reading' order by f->>'hash',a.created
 ), vals as (
 select k,f->>k confirmed,f->'reading'->>k detected,coalesce((f->'reading'->'scores'->>k)::numeric,(f->'reading'->>'score')::numeric,0) score from records cross join unnest(array['litres','start','end','supplier','number']) k
 )
 select k,count(*)::int total,count(detected)::int detected,count(*) filter(where detected=confirmed)::int correct,
 count(*) filter(where detected is not null and score>=0.95)::int automatic,
 count(*) filter(where detected is not null and score>=0.8 and score<0.95)::int review
 from vals group by k;
grant select on fp2.customers,fp2.usage_invoices,fp2.quality,fp2.factor_runs,fp2.platform_log,fp2.library,fp2.support to fp2_ops;
grant insert,update on fp2.library to fp2_ops;
grant insert on fp2.platform_log to fp2_ops;
grant insert,update(ended,opened) on fp2.support to fp2_ops;
grant insert on fp2.orders to fp2_ops;
grant update(paid) on fp2.orders to fp2_ops;
grant select(id,company,paid,due) on fp2.orders to fp2_ops;
grant update(seats,plan,until_at,analyst) on fp2.companies to fp2_ops;
grant select(id) on fp2.companies to fp2_ops;
drop policy if exists ops_select on fp2.companies;
create policy ops_select on fp2.companies for select to fp2_ops using(true);
drop policy if exists ops_manage on fp2.companies;
create policy ops_manage on fp2.companies for update to fp2_ops using(not closed);
create or replace function fp2.create_customer(cid uuid,title text,person text,mail text,choice text,capacity int,term date,s text,d bytea,key_hash text)
returns void language plpgsql security definer set search_path='' as $$
declare who uuid:=gen_random_uuid();
begin
 insert into fp2.companies(id,name,plan,seats,until_at) values(cid,title,choice,capacity,term);
 insert into fp2.members values(who,cid,person,'Owner');
 insert into fp2.accounts values(who,mail,s,d);
 insert into fp2.account_links(token,email,company,creator,purpose,expires) values(key_hash,mail,cid,who,'reset',now()+interval '30 minutes');
end$$;
create or replace function fp2.owner_support() returns setof fp2.support language sql security definer set search_path='' as $$
 select * from fp2.support where fp2.kind()='Owner' and company=fp2.org() and ended is null and (until_at>now() or (approved is null and requested>now()-interval '48 hours'))
$$;
create or replace function fp2.support_decision(ticket uuid,hours int) returns void language plpgsql security definer set search_path='' as $$
declare caption text;
begin
 if fp2.kind()<>'Owner' or hours not in (0,1,4,24) then raise exception 'Invalid grant';end if;
 update fp2.support set approved=case when hours>0 then now() else approved end,
 until_at=case when hours>0 then now()+hours*interval '1 hour' else until_at end,ended=case when hours=0 then now() end
 where company=fp2.org() and id=ticket and ended is null and (hours=0 or (approved is null and requested>now()-interval '48 hours'));
 if not found then raise exception 'Invalid request';end if;
 caption:=case when hours>0 then 'Approved support for '||hours||' hours' else 'Closed support request' end;
 insert into fp2.platform_log(who,action,company) values(fp2.my_mail(),caption,fp2.org());
 perform fp2.log_setting(caption);
end$$;
create or replace function fp2.support_files(ticket uuid,key_hash text,chosen uuid) returns table(file_id uuid,bytes bytea) language plpgsql security definer set search_path='' as $$
declare grant_row fp2.support;
begin
 select s.* into grant_row from fp2.support s join fp2.staff_sessions t on t.staff=s.staff join fp2.companies c on c.id=s.company
 where s.id=ticket and t.token=key_hash and t.expires>clock_timestamp() and not c.closed and s.ended is null and s.until_at>clock_timestamp() for update of s;
 if not found then raise exception 'Support closed';end if;
 update fp2.support set opened=clock_timestamp() where id=ticket;
 insert into fp2.platform_log(who,action,company) values(grant_row.staff,case when chosen is null then 'Opened support session' else 'Viewed masked statement '||chosen end,grant_row.company);
 insert into fp2.account_events(company,actor,action) select grant_row.company,m.id,'Support access by '||grant_row.staff from fp2.members m where m.company=grant_row.company and m.role='Owner' limit 1;
 return query select f.id,case when chosen is not null then f.content end from fp2.files f join fp2.jobs j on f.job=j.id
 where j.company=grant_row.company and (chosen is null or chosen=f.id) and exists(
 select from jsonb_array_elements(jsonb_build_array(j.data)||coalesce(j.data->'streams','[]')) part cross join lateral jsonb_array_elements(part->'files') entry where entry->>'id'=f.id::text and entry->>'masked'='true'
 );
end$$;
create or replace function fp2.system_audit() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into fp2.platform_log(who,action,company) values('System','Created workspace',new.id);return new;
end$$;
drop trigger if exists new_workspace on fp2.companies;
create trigger new_workspace after insert on fp2.companies for each row execute function fp2.system_audit();
revoke all on function fp2.create_customer(uuid,text,text,text,text,int,date,text,bytea,text),fp2.support_files(uuid,text,uuid),fp2.owner_support(),fp2.support_decision(uuid,int) from public;
grant execute on function fp2.create_customer(uuid,text,text,text,text,int,date,text,bytea,text),fp2.support_files(uuid,text,uuid) to fp2_ops;
grant execute on function fp2.owner_support(),fp2.support_decision(uuid,int) to fp2_app;
commit;

begin;
create table if not exists fp2.companies(id uuid primary key, name text not null, plan text default 'existing',until_at timestamptz, settings jsonb default '{}',closed boolean default false);
insert into fp2.companies(id,name) select distinct company,'Northbank Security' from fp2.members on conflict do nothing;
create table if not exists fp2.sites(company uuid default fp2.org(),name text,address text,tracks text,primary key(company,name));
create table if not exists fp2.profiles(member uuid primary key references fp2.members,settings jsonb default '{}',seen timestamptz);
create table if not exists fp2.orders(id uuid primary key default gen_random_uuid(),company uuid not null,plan text not null,amount int not null,details jsonb not null,created timestamptz default now(),paid timestamptz,provider text,reference text unique);
create table if not exists fp2.checks(job uuid references fp2.jobs,run int,file text,actor uuid default fp2.actor(),checked timestamptz default now(),primary key(job,run,file));
create table if not exists fp2.notices(id uuid primary key default gen_random_uuid(),member uuid references fp2.members, job uuid references fp2.jobs,body text, created timestamptz default now(), mailed boolean default false,kind text, unique(member,job,kind));
create unique index if not exists one_correction on fp2.jobs((data->>'previous')) where data ? 'previous';
grant select,insert,update on fp2.orders to fp2_server;
grant select on fp2.companies to fp2_server;
alter table fp2.companies enable row level security;
alter table fp2.sites enable row level security;
alter table fp2.profiles enable row level security;
alter table fp2.checks enable row level security;
alter table fp2.notices enable row level security;
do $$begin
if not exists(select from pg_policies where schemaname='fp2' and policyname='org_read') then
 create policy org_read on fp2.companies for select to fp2_app using(id=fp2.org());
 create policy org_server on fp2.companies for select to fp2_server using(true);
 create policy org_write on fp2.companies for update to fp2_app using(id=fp2.org() and fp2.kind()='Owner');
 create policy site_read on fp2.sites for select using(company=fp2.org());
 create policy site_write on fp2.sites for all using(company=fp2.org() and fp2.kind()='Owner');
 create policy my_profile on fp2.profiles for all using(member=fp2.actor());
 create policy notices_read on fp2.notices for select using(member=fp2.actor());
 create policy checks_read on fp2.checks for select using(exists(select from fp2.jobs j where j.id=job));
 create policy checks_write on fp2.checks for insert with check(fp2.kind()='Reviewer' and actor=fp2.actor() and exists(select from fp2.jobs j where j.id=job and stage='Review' and (data->>'run')::int=run and data->>'prepared'<>fp2.actor()::text));
 create policy member_update on fp2.members for update using(company=fp2.org() and (id=fp2.actor() or fp2.kind()='Owner'));
end if;end$$;
grant select,update(name,settings,closed) on fp2.companies to fp2_app;
grant select,insert,update on fp2.sites,fp2.profiles to fp2_app;
grant select,insert on fp2.checks to fp2_app;
grant select on fp2.notices to fp2_app;
grant update(name) on fp2.members to fp2_app;
create or replace function fp2.activate(oid uuid,via text,ref text,session_key text) returns uuid language plpgsql security definer set search_path='' as $$
declare o fp2.orders; m uuid:=gen_random_uuid(); until_date timestamptz;
begin

 select * into o from fp2.orders where id=oid and paid is null and created>now()-interval '24 hours' for update;
 if not found then raise exception 'Invalid checkout';end if;
 until_date:=now()+case when o.plan='pilot' then interval '2 months' else interval '1 year' end;
 if o.details ? 'salt' then
 insert into fp2.companies(id,name,plan,until_at) values(o.company,o.details->>'company',o.plan,until_date);
 insert into fp2.members values(m,o.company,o.details->>'name','Owner');
 insert into fp2.accounts values(m,o.details->>'email',o.details->>'salt',decode(o.details->>'digest','hex'));
 if session_key is not null then insert into fp2.sessions values(session_key,m,now()+interval '8 hours');end if;
 else
 update fp2.companies set plan=o.plan,until_at=until_date where id=o.company and not closed;
 select id into m from fp2.members where company=o.company and role='Owner';
 end if;
 -- Retain only the return-path identity; discard password-derived signup data.
 update fp2.orders set paid=now(),provider=via,reference=ref,details=jsonb_build_object('activatedMember',m,'signup',o.details ? 'salt') where id=oid;
 insert into fp2.account_events(company,actor,action) values(o.company,m,'Activated '||o.plan||' via '||via);
 return m;
end$$;
create or replace function fp2.active(who uuid) returns boolean language sql security definer set search_path='' as $$
 select not c.closed from fp2.members m join fp2.companies c on c.id=m.company where m.id=who
$$;
create or replace function fp2.change_role(who uuid,r text) returns void language plpgsql security definer set search_path='' as $$
declare oldrole text;
begin
perform 1 from fp2.companies where id=fp2.org() for update;
select role into oldrole from fp2.members where id=who and company=fp2.org();
if fp2.kind()<>'Owner' or oldrole is null or oldrole='Owner' or r not in ('Reviewer','Preparer') or (select count(*) from fp2.members where company=fp2.org() and role=oldrole)<2 then raise exception 'Keep at least one preparer and reviewer';end if;
update fp2.members set role=r where id=who;
delete from fp2.sessions where member=who;
insert into fp2.account_events(company,actor,action) values(fp2.org(),fp2.actor(),'Changed role '||who||' to '||r);
end$$;
create or replace function fp2.notice(jid uuid,msg text,category text,target text) returns void language sql security definer set search_path='' as $$
 insert into fp2.notices(member,job,body,kind) select m.id,j.id,msg,category from fp2.jobs j join fp2.members m on m.company=j.company where j.id=jid and j.company=fp2.org() and (m.role=target or target='all') on conflict do nothing
$$;
create or replace function fp2.notify_job() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' or old.stage<>new.stage then
 perform fp2.notice(new.id,(new.data->>'buyer')||' · '||new.stage,'stage-'||new.version,'all');
 end if;
 return new;
end$$;
drop trigger if exists notice_job on fp2.jobs;
create trigger notice_job after insert or update on fp2.jobs for each row execute function fp2.notify_job();
create or replace function fp2.activity() returns table(action text,created timestamptz,name text) language sql security definer set search_path='' as $$
select e.action,e.occurred,m.name from fp2.account_events e join fp2.members m on e.actor=m.id where e.company=fp2.org() and fp2.kind()='Owner'
$$;
create or replace function fp2.log_setting(msg text) returns void language sql security definer set search_path='' as $$
 insert into fp2.account_events(company,actor,action) values(fp2.org(),fp2.actor(),msg)
$$;
create or replace function fp2.my_mail() returns text language sql security definer set search_path='' as $$select email from fp2.accounts where member=fp2.actor()$$;
revoke all on function fp2.activate(uuid,text,text,text),fp2.active(uuid),fp2.change_role(uuid,text),fp2.notice(uuid,text,text,text),fp2.activity(),fp2.log_setting(text),fp2.my_mail() from public;
grant execute on function fp2.activate(uuid,text,text,text),fp2.active(uuid) to fp2_server;
grant execute on function fp2.change_role(uuid,text),fp2.notice(uuid,text,text,text),fp2.activity(),fp2.log_setting(text),fp2.my_mail() to fp2_app;
create or replace function fp2.outbox() returns table(id uuid,email text,body text,job uuid) language sql security definer set search_path='' as $$
 update fp2.notices n set mailed=true from fp2.members m join fp2.accounts a on a.member=m.id left join fp2.profiles p on m.id=p.member
 where n.member=m.id and m.company=fp2.org() and not n.mailed and n.created>now()-interval '1 day' and
 ((n.kind='due' and p.settings->>'due'='true') or (n.body like '%Returned' and p.settings->>'returned'='true') or (n.body like '%Released' and (p.settings->>'released'='true' or (m.role='Owner' and exists(select 1 from fp2.companies c where c.id=m.company and c.settings->>'releaseEmail'='true')))) or n.kind like 'remind%')
 returning n.id,a.email,n.body,n.job
$$;
create or replace function fp2.password_change(s text,d bytea) returns void language plpgsql security definer set search_path='' as $$
begin
update fp2.accounts set salt=s,digest=d where member=fp2.actor();
delete from fp2.sessions where member=fp2.actor();
delete from fp2.account_links where creator=fp2.actor() and purpose='reset';
end$$;
revoke all on function fp2.password_change(text,bytea),fp2.outbox() from public;
grant execute on function fp2.password_change(text,bytea),fp2.outbox() to fp2_app;
drop policy if exists correction_job on fp2.jobs;
create policy correction_job on fp2.jobs for insert with check(company=fp2.org() and fp2.kind()='Preparer' and stage='Draft' and version=1 and data ? 'previous');
commit;

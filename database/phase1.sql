begin;
create schema fp2;
revoke all on schema fp2 from public;
create role fp2_app nologin;
grant fp2_app to current_user;
grant usage on schema fp2 to fp2_app;
create table fp2.members(id uuid primary key, company uuid not null, name text not null, role text check(role in ('Owner','Preparer','Reviewer')) not null);
create table fp2.factors(name text primary key,kg numeric not null check(kg>0));
insert into fp2.factors values ('Factor set 2026 · Diesel · Demo',2.5);
create table fp2.jobs(id uuid primary key default gen_random_uuid(), company uuid not null, version int not null default 1,stage text not null default 'Draft',data jsonb not null);
create table fp2.audit(job uuid references fp2.jobs,company uuid,actor uuid,version int,action text,stage text,record jsonb,created timestamptz default now(),primary key(job,version));
create table fp2.links(job uuid primary key references fp2.jobs,token text unique not null,code text,expires timestamptz,tries int default 0,session_hash text,until_at timestamptz);
create function fp2.actor() returns uuid language sql stable as $$select nullif(current_setting('fp.actor',true),'')::uuid$$;
create function fp2.org() returns uuid language sql stable security definer set search_path='' as $$select company from fp2.members where id=fp2.actor()$$;
create function fp2.kind() returns text language sql stable security definer set search_path='' as $$select role from fp2.members where id=fp2.actor()$$;
alter table fp2.jobs enable row level security;
alter table fp2.members enable row level security;
alter table fp2.audit enable row level security;
create policy team on fp2.members for select using(company=fp2.org());
create policy history on fp2.audit for select using(company=fp2.org());
create policy own on fp2.jobs for select using(company=fp2.org());
create policy new_job on fp2.jobs for insert with check(company=fp2.org() and fp2.kind()='Owner' and stage='Draft' and version=1);
create policy changes on fp2.jobs for update using(company=fp2.org() and stage<>'Released') with check(company=fp2.org());
grant select on fp2.members,fp2.factors,fp2.jobs,fp2.audit to fp2_app;
grant insert,update(stage,data,version) on fp2.jobs to fp2_app;
grant insert on fp2.links to fp2_app;
alter table fp2.links enable row level security;
create policy new_link on fp2.links for insert with check(fp2.kind()='Owner' and exists(select from fp2.jobs where id=job and stage='Released'));
create function fp2.log_change() returns trigger language plpgsql security definer set search_path='' as $$
declare k text:=fp2.kind();
begin
 if tg_op='UPDATE' then
  if new.version<>old.version+1 or (
   (k in ('Preparer','Owner') and old.stage in ('Draft','Returned') and new.stage in ('Draft','Returned','Review') and
    new.data->>'prepared'=fp2.actor()::text and new.data->'factor'=old.data->'factor' and
    new.data->'questions'=old.data->'questions' and new.data->'email'=old.data->'email')
   or (k='Reviewer' and old.stage='Review' and old.data->>'prepared'<>fp2.actor()::text and new.stage in ('Returned','Approved')
    and new.data-'comment'-'approved'-'by'=old.data-'comment'-'approved'-'by')
   or (k='Owner' and old.stage='Approved' and new.stage='Released'
    and new.data-'released'-'share'-'message'=old.data)
  ) is not true then raise exception 'Invalid transition';end if;
 end if;
 insert into fp2.audit values(new.id,new.company,fp2.actor(),new.version,current_setting('fp.action',true),new.stage,new.data,now());
 return new;
end$$;
create trigger history after insert or update on fp2.jobs for each row execute function fp2.log_change();
create role fp2_server login noinherit;
grant fp2_app to fp2_server;
grant usage on schema fp2 to fp2_server;
create table fp2.accounts(member uuid primary key references fp2.members,email text unique not null,salt text not null,digest bytea not null);
create table fp2.sessions(token text primary key,member uuid references fp2.members,expires timestamptz not null);
create table fp2.files(job uuid references fp2.jobs,id uuid primary key,content bytea not null check(octet_length(content) between 1 and 20971520));
alter table fp2.files enable row level security;
create policy add_file on fp2.files for insert to fp2_app with check(fp2.kind() in ('Owner','Preparer') and exists(select 1 from fp2.jobs j where j.id=job and j.stage in ('Draft','Returned')));
create policy staff_file on fp2.files for select to fp2_app using(exists(select 1 from fp2.jobs j where j.id=job));
create policy released_job on fp2.jobs for select to fp2_server using(stage='Released');
create policy shared_file on fp2.files for select to fp2_server using(exists(select 1 from fp2.jobs j where j.id=job and j.stage='Released' and j.data->>'share'='true'));
create policy recipient on fp2.links for all to fp2_server using(true) with check(true);
grant select,insert on fp2.files to fp2_app;
grant select on fp2.jobs,fp2.files,fp2.accounts to fp2_server;
grant select,insert,delete on fp2.sessions to fp2_server;
grant select,update on fp2.links to fp2_server;
commit;


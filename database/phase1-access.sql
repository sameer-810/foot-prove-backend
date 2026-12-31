begin;
alter table fp2.links add column if not exists valid_until timestamptz not null default (now()+interval '30 days');
alter table fp2.links add column if not exists revoked_at timestamptz;
create table if not exists fp2.events(
 job uuid references fp2.jobs not null, occurred timestamptz default clock_timestamp(),
 event text not null, actor uuid references fp2.members
);
create index if not exists access_history on fp2.events(job,occurred);
alter table fp2.events enable row level security;
drop policy if exists events_read on fp2.events;
create policy events_read on fp2.events for select to fp2_app using(fp2.kind()='Owner' and exists(select 1 from fp2.jobs j where j.id=job));
drop policy if exists events_insert on fp2.events;
create policy events_insert on fp2.events for insert to fp2_server with check(actor is null);
grant select on fp2.events to fp2_app;
grant insert on fp2.events to fp2_server;
create or replace function fp2.access_status(target uuid) returns table(valid_until timestamptz,revoked_at timestamptz) language sql security definer set search_path='' as $$
 select l.valid_until,l.revoked_at from fp2.links l join fp2.jobs j on j.id=l.job where j.id=target and j.company=fp2.org() and fp2.kind()='Owner'
$$;
create or replace function fp2.revoke_access(target uuid) returns boolean language plpgsql security definer set search_path='' as $$
begin
 update fp2.links l set revoked_at=now(),code=null,session_hash=null,until_at=null from fp2.jobs j
 where j.id=target and j.id=l.job and j.company=fp2.org() and fp2.kind()='Owner' and l.revoked_at is null;
 if not found then return false;end if;
 insert into fp2.events(job,event,actor) values(target,'Access revoked',fp2.actor());return true;
end$$;
create table if not exists fp2.decisions(job uuid references fp2.jobs,run int,figure int,reviewer uuid references fp2.members,created timestamptz default now(),primary key(job,run,figure));
alter table fp2.decisions enable row level security;
drop policy if exists decision_read on fp2.decisions;
create policy decision_read on fp2.decisions for select to fp2_app using(exists(select 1 from fp2.jobs j where j.id=job));
drop policy if exists decision_write on fp2.decisions;
create policy decision_write on fp2.decisions for insert to fp2_app with check(fp2.kind()='Reviewer' and reviewer=fp2.actor() and exists(select 1 from fp2.jobs j where j.id=job and j.stage='Review' and j.data->>'prepared'<>reviewer::text and (j.data->>'run')::int=run and figure>=0 and figure<jsonb_array_length(j.data->'questions')));
grant select,insert on fp2.decisions to fp2_app;
create or replace function fp2.require_decisions() returns trigger language plpgsql set search_path='' as $$
begin
 if new.stage='Approved' and (select count(*) from fp2.decisions d where d.job=new.id and d.run=(new.data->>'run')::int)<>jsonb_array_length(new.data->'questions') then raise exception 'Review each answer before approval';end if;
 return new;
end$$;
drop trigger if exists check_decisions on fp2.jobs;
create trigger check_decisions before update on fp2.jobs for each row execute function fp2.require_decisions();
commit;

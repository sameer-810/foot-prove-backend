begin;
-- Failed sign-ins. Keys are hashes of "user:<email>", "staff:<email>" or "ip:<address>",
-- so no email address or network address is stored.
create table if not exists fp2.login_failures(key text not null, at timestamptz not null default now());
create index if not exists login_failures_recent on fp2.login_failures(key, at);
revoke all on fp2.login_failures from public;
grant select,insert,delete on fp2.login_failures to fp2_server;

-- A new private link for a released report whose link expired or was stopped.
-- Only the owner can do it, only for the newest release, and it is logged.
create or replace function fp2.renew_report(target uuid,newhash text,days int) returns boolean language plpgsql security definer set search_path='' as $$
begin
if days is null or days not between 1 and 90 then return false;end if;
update fp2.links l set token=newhash,code=null,tries=0,expires=null,session_hash=null,until_at=null,revoked_at=null,valid_until=now()+days*interval '1 day'
 from fp2.jobs j
 where j.id=target and l.job=j.id and j.company=fp2.org() and fp2.kind()='Owner' and j.stage='Released'
 and (l.revoked_at is not null or l.valid_until<=now())
 and not exists(select from fp2.jobs n where n.company=j.company and n.data->>'previous'=j.id::text and n.stage='Released');
if not found then return false;end if;
insert into fp2.events(job,event,actor) values(target,'New report link for '||days||' days',fp2.actor());return true;
end$$;
revoke all on function fp2.renew_report(uuid,text,int) from public;
grant execute on function fp2.renew_report(uuid,text,int) to fp2_app;
commit;

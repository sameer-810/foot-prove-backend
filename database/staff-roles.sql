begin;
-- Platform staff can see each customer's team and change anyone's role,
-- including making someone Owner. Every change is checked against the staff
-- session, keeps at least one active Owner, and is written to both audit logs.

create or replace function fp2.staff_mail(key_hash text) returns text language sql stable security definer set search_path='' as $$
 select staff from fp2.staff_sessions where token=key_hash and expires>clock_timestamp()
$$;

create or replace function fp2.staff_team(key_hash text,cid uuid)
returns table(id uuid,name text,role text,email text,suspended boolean)
language plpgsql stable security definer set search_path='' as $$
begin
 if fp2.staff_mail(key_hash) is null then raise exception 'Sign in again';end if;
 return query select m.id,m.name,m.role,a.email,m.suspended
  from fp2.members m left join fp2.accounts a on a.member=m.id
  where m.company=cid
  order by array_position(array['Owner','Approver','Reviewer','Preparer'],m.role),m.name;
end$$;

create or replace function fp2.staff_set_role(key_hash text,cid uuid,who uuid,r text)
returns text language plpgsql security definer set search_path='' as $$
declare me text:=fp2.staff_mail(key_hash);person fp2.members;owner uuid;
begin
 if me is null then raise exception 'Sign in again';end if;
 if r not in ('Owner','Approver','Reviewer','Preparer') then raise exception 'Choose a role';end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(cid::text));
 if exists(select from fp2.companies where id=cid and closed) then raise exception 'Customer unavailable or closed';end if;
 select * into person from fp2.members where id=who and company=cid for update;
 if not found then raise exception 'Member not found';end if;
 if person.role=r then raise exception 'They already have that role';end if;
 if person.role='Owner' and not exists(select from fp2.members where company=cid and role='Owner' and not suspended and id<>who)
  then raise exception 'Make another member Owner first';end if;
 -- guard_access also runs here: active work must be reassigned, and the
 -- company keeps at least one active preparer and reviewer.
 update fp2.members set role=r where id=who;
 select id into owner from fp2.members where company=cid and role='Owner' and not suspended order by (id=who) desc limit 1;
 insert into fp2.account_events(company,actor,action) values(cid,owner,'Platform staff '||me||' changed '||person.name||' from '||person.role||' to '||r);
 insert into fp2.platform_log(who,action,company) values(me,'Changed '||person.name||' from '||person.role||' to '||r,cid);
 return person.name;
end$$;

revoke all on function fp2.staff_mail(text),fp2.staff_team(text,uuid),fp2.staff_set_role(text,uuid,uuid,text) from public;
grant execute on function fp2.staff_team(text,uuid),fp2.staff_set_role(text,uuid,uuid,text) to fp2_ops;
commit;

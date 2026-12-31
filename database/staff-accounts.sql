begin;
-- Platform staff manage their own logins from the dashboard, and can add a
-- person with any role straight into a customer company.
-- New logins never get a password from someone else: each person receives a
-- single-use setup link and chooses their own.

alter table fp2.staff add column if not exists added timestamptz default clock_timestamp();
alter table fp2.staff add column if not exists added_by text;
-- Removed logins are kept (support history refers to them) but cannot sign in.
alter table fp2.staff add column if not exists removed timestamptz;

create table if not exists fp2.staff_links(
 token text primary key, email text not null unique, creator text not null,
 expires timestamptz not null);
revoke all on fp2.staff_links from public;

-- A platform admin can also add a company Owner directly.
alter table fp2.account_links drop constraint if exists account_links_purpose_check;
alter table fp2.account_links add constraint account_links_purpose_check check(purpose in ('Owner','Preparer','Reviewer','Approver','reset'));

create or replace function fp2.staff_logins(key_hash text)
returns table(email text,added timestamptz,added_by text,pending boolean,expires timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
 if fp2.staff_mail(key_hash) is null then raise exception 'Sign in again';end if;
 return query
  select s.email,s.added,s.added_by,false,null::timestamptz from fp2.staff s where s.removed is null
  union all
  select l.email,null,l.creator,true,l.expires from fp2.staff_links l where l.expires>clock_timestamp()
  order by 4,1;
end$$;

create or replace function fp2.staff_add(key_hash text,mail text,link_hash text)
returns void language plpgsql security definer set search_path='' as $$
declare me text:=fp2.staff_mail(key_hash);
begin
 if me is null then raise exception 'Sign in again';end if;
 mail:=lower(trim(mail));
 if mail !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'Enter a valid email';end if;
 if exists(select from fp2.staff where email=mail and removed is null) then raise exception 'Already platform staff';end if;
 delete from fp2.staff_links where email=mail or expires<=clock_timestamp();
 insert into fp2.staff_links values(link_hash,mail,me,clock_timestamp()+interval '48 hours');
 insert into fp2.platform_log(who,action) values(me,'Invited '||mail||' as platform staff');
end$$;

create or replace function fp2.staff_cancel(key_hash text,mail text)
returns void language plpgsql security definer set search_path='' as $$
declare me text:=fp2.staff_mail(key_hash);
begin
 if me is null then raise exception 'Sign in again';end if;
 delete from fp2.staff_links where email=lower(mail);
 if not found then raise exception 'Invitation unavailable';end if;
 insert into fp2.platform_log(who,action) values(me,'Cancelled platform staff invitation for '||lower(mail));
end$$;

create or replace function fp2.staff_remove(key_hash text,mail text)
returns void language plpgsql security definer set search_path='' as $$
declare me text:=fp2.staff_mail(key_hash);
begin
 if me is null then raise exception 'Sign in again';end if;
 mail:=lower(trim(mail));
 if mail=me then raise exception 'You cannot remove yourself';end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('fp2.staff'));
 update fp2.staff set removed=clock_timestamp() where email=mail and removed is null;
 if not found then raise exception 'Staff login not found';end if;
 delete from fp2.staff_sessions where staff=mail;
 update fp2.support set ended=clock_timestamp() where staff=mail and ended is null;
 insert into fp2.platform_log(who,action) values(me,'Removed platform staff '||mail);
end$$;

-- Used by the setup link: sets the password and signs the person in.
create or replace function fp2.staff_finish(link_hash text,new_salt text,new_digest bytea,session_hash text)
returns text language plpgsql security definer set search_path='' as $$
declare item fp2.staff_links;
begin
 delete from fp2.staff_links where token=link_hash and expires>clock_timestamp() returning * into item;
 if not found then return null;end if;
 insert into fp2.staff(email,salt,digest,added,added_by) values(item.email,new_salt,new_digest,clock_timestamp(),item.creator)
  on conflict(email) do update set salt=excluded.salt,digest=excluded.digest,added=excluded.added,added_by=excluded.added_by,removed=null;
 delete from fp2.staff_sessions where staff=item.email;
 insert into fp2.staff_sessions values(session_hash,item.email,clock_timestamp()+interval '4 hours');
 insert into fp2.platform_log(who,action) values(item.email,'Joined platform staff (invited by '||item.creator||')');
 return item.email;
end$$;

-- Platform staff add a person to a customer company with any role. The
-- person chooses their own name and password from the link.
create or replace function fp2.staff_invite(key_hash text,cid uuid,mail text,r text,link_hash text)
returns void language plpgsql security definer set search_path='' as $$
declare me text:=fp2.staff_mail(key_hash);owner uuid;c fp2.companies;
begin
 if me is null then raise exception 'Sign in again';end if;
 if r not in ('Owner','Approver','Reviewer','Preparer') then raise exception 'Choose a role';end if;
 mail:=lower(trim(mail));
 if mail !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'Enter a valid email';end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(cid::text));
 select * into c from fp2.companies where id=cid;
 if not found or c.closed then raise exception 'Customer unavailable or closed';end if;
 select id into owner from fp2.members where company=cid and role='Owner' and not suspended order by name limit 1;
 if owner is null then raise exception 'Make another member Owner first';end if;
 delete from fp2.account_links where company=cid and expires<=clock_timestamp();
 if exists(select from fp2.accounts where email=mail) or exists(select from fp2.account_links where company=cid and email=mail and purpose<>'reset')
  then raise exception 'Email already used';end if;
 if (select count(*) from fp2.members where company=cid)+(select count(*) from fp2.account_links where company=cid and purpose<>'reset')>=c.seats
  then raise exception 'No free seats';end if;
 insert into fp2.account_links(token,company,email,creator,purpose,expires) values(link_hash,cid,mail,owner,r,clock_timestamp()+interval '48 hours');
 insert into fp2.account_events(company,actor,action) values(cid,owner,'Platform staff '||me||' invited '||mail||' as '||r);
 insert into fp2.platform_log(who,action,company) values(me,'Invited '||mail||' as '||r,cid);
end$$;

-- The company's pending invitations, for the staff customer screen.
create or replace function fp2.staff_pending(key_hash text,cid uuid)
returns table(email text,role text,expires timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
 if fp2.staff_mail(key_hash) is null then raise exception 'Sign in again';end if;
 return query select l.email,l.purpose,l.expires from fp2.account_links l
  where l.company=cid and l.purpose<>'reset' and l.expires>clock_timestamp() order by l.email;
end$$;

create or replace function fp2.staff_uninvite(key_hash text,cid uuid,mail text)
returns void language plpgsql security definer set search_path='' as $$
declare me text:=fp2.staff_mail(key_hash);
begin
 if me is null then raise exception 'Sign in again';end if;
 delete from fp2.account_links where company=cid and email=lower(mail) and purpose<>'reset';
 if not found then raise exception 'Invitation unavailable';end if;
 insert into fp2.platform_log(who,action,company) values(me,'Cancelled invitation for '||lower(mail),cid);
end$$;

-- A removed login's open sessions must not count.
create or replace function fp2.staff_mail(key_hash text) returns text language sql stable security definer set search_path='' as $$
 select t.staff from fp2.staff_sessions t join fp2.staff s on s.email=t.staff
 where t.token=key_hash and t.expires>clock_timestamp() and s.removed is null
$$;

revoke all on function fp2.staff_logins(text),fp2.staff_add(text,text,text),fp2.staff_cancel(text,text),fp2.staff_remove(text,text),
 fp2.staff_finish(text,text,bytea,text),fp2.staff_invite(text,uuid,text,text,text),fp2.staff_pending(text,uuid),fp2.staff_uninvite(text,uuid,text) from public;
grant execute on function fp2.staff_logins(text),fp2.staff_add(text,text,text),fp2.staff_cancel(text,text),fp2.staff_remove(text,text),
 fp2.staff_invite(text,uuid,text,text,text),fp2.staff_pending(text,uuid),fp2.staff_uninvite(text,uuid,text) to fp2_ops;
grant execute on function fp2.staff_finish(text,text,bytea,text),fp2.staff_mail(text) to fp2_server;
-- A platform admin changes their own password. Their other sessions end.
create or replace function fp2.staff_password(key_hash text,new_salt text,new_digest bytea)
returns void language plpgsql security definer set search_path='' as $$
declare me text:=fp2.staff_mail(key_hash);
begin
 if me is null then raise exception 'Sign in again';end if;
 update fp2.staff set salt=new_salt,digest=new_digest where email=me;
 delete from fp2.staff_sessions where staff=me and token<>key_hash;
 insert into fp2.platform_log(who,action) values(me,'Changed own password');
end$$;
revoke all on function fp2.staff_password(text,text,bytea) from public;
grant execute on function fp2.staff_password(text,text,bytea) to fp2_ops;
-- The platform admin named in Render (ADMIN_EMAIL, ADMIN_PASSWORD). The
-- password is applied only when the Render value changes, so a password
-- changed on the website survives restarts until Render is changed again.
create table if not exists fp2.env_admin(email text primary key,marker text not null);
revoke all on fp2.env_admin from public;
create or replace function fp2.env_admin_apply(mail text,new_salt text,new_digest bytea,new_marker text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 mail:=lower(trim(mail));
 if mail !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'ADMIN_EMAIL is not a valid email';end if;
 if exists(select from fp2.env_admin where email=mail and marker=new_marker)
  and exists(select from fp2.staff where email=mail and removed is null) then return false;end if;
 insert into fp2.staff(email,salt,digest,added,added_by) values(mail,new_salt,new_digest,clock_timestamp(),'Render settings')
  on conflict(email) do update set salt=excluded.salt,digest=excluded.digest,removed=null;
 delete from fp2.staff_sessions where staff=mail;
 insert into fp2.env_admin values(mail,new_marker) on conflict(email) do update set marker=excluded.marker;
 insert into fp2.platform_log(who,action) values('System','Set the password for '||mail||' from Render settings');
 return true;
end$$;
revoke all on function fp2.env_admin_apply(text,text,bytea,text) from public;
grant execute on function fp2.env_admin_apply(text,text,bytea,text) to fp2_server;

-- Platform staff send a company member a password reset link.
create or replace function fp2.staff_reset(key_hash text,cid uuid,who uuid,link_hash text)
returns text language plpgsql security definer set search_path='' as $$
declare me text:=fp2.staff_mail(key_hash);person record;
begin
 if me is null then raise exception 'Sign in again';end if;
 select m.name,a.email into person from fp2.members m join fp2.accounts a on a.member=m.id where m.id=who and m.company=cid;
 if not found then raise exception 'Member not found';end if;
 delete from fp2.account_links where company=cid and email=person.email and purpose='reset';
 insert into fp2.account_links(token,email,company,creator,purpose,expires) values(link_hash,person.email,cid,who,'reset',clock_timestamp()+interval '30 minutes');
 insert into fp2.account_events(company,actor,action) values(cid,who,'Platform staff '||me||' sent a password reset link');
 insert into fp2.platform_log(who,action,company) values(me,'Sent a password reset link to '||person.name,cid);
 return person.email;
end$$;
revoke all on function fp2.staff_reset(text,uuid,uuid,text) from public;
grant execute on function fp2.staff_reset(text,uuid,uuid,text) to fp2_ops;
alter table fp2.staff_links add column if not exists issued timestamptz default clock_timestamp();

-- A platform admin who forgot their password requests a reset link, with no
-- session needed. Rate-limited like the company "forgot password" flow.
-- Returns true only when a new link was issued (so the caller knows to email
-- it); the page shown to the visitor is the same either way, so a guess
-- cannot tell a real platform admin email from one that is not.
create or replace function fp2.staff_forgot(mail text,link_hash text)
returns boolean language plpgsql security definer set search_path='' as $$
declare recent boolean;
begin
 mail:=lower(trim(mail));
 if not exists(select from fp2.staff where email=mail and removed is null) then return false;end if;
 select exists(select from fp2.staff_links where email=mail and issued>clock_timestamp()-interval '1 minute') into recent;
 if recent then return false;end if;
 delete from fp2.staff_links where email=mail;
 insert into fp2.staff_links(token,email,creator,expires,issued) values(link_hash,mail,'Forgot password',clock_timestamp()+interval '30 minutes',clock_timestamp());
 return true;
end$$;
revoke all on function fp2.staff_forgot(text,text) from public;
grant execute on function fp2.staff_forgot(text,text) to fp2_server;
commit;

begin;
-- A contact detail for a login the Owner created directly (optional, and
-- never used to sign in — only the login column below is).
alter table fp2.accounts add column if not exists contact text;

-- An Owner creates a Preparer, Reviewer or Approver login directly, with a
-- username and password chosen on the spot. No email is required.
create or replace function fp2.member_create(person text,login_name text,contact_mail text,r text,new_salt text,new_digest bytea)
returns uuid language plpgsql security definer set search_path='' as $$
declare cid uuid:=fp2.org();cap int;used int;pending int;who uuid;
begin
 if fp2.kind()<>'Owner' then raise exception 'Only owners can manage invitations';end if;
 if r not in ('Preparer','Reviewer','Approver') then raise exception 'Choose a role';end if;
 if length(trim(person)) not between 1 and 80 then raise exception 'Enter their name';end if;
 login_name:=lower(trim(login_name));
 if length(login_name) not between 3 and 80 then raise exception 'Choose a username between 3 and 80 characters';end if;
 contact_mail:=nullif(trim(contact_mail),'');
 if contact_mail is not null and contact_mail !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'Enter a valid email, or leave it blank';end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(cid::text));
 select seats into cap from fp2.companies where id=cid and not closed;
 if cap is null then raise exception 'Customer unavailable or closed';end if;
 if exists(select from fp2.accounts where email=login_name) or exists(select from fp2.account_links where company=cid and email=login_name and purpose<>'reset')
  then raise exception 'That username is taken';end if;
 select count(*) into used from fp2.members where company=cid;
 delete from fp2.account_links where company=cid and expires<=clock_timestamp();
 select count(*) into pending from fp2.account_links where company=cid and purpose<>'reset';
 if used+pending>=cap then raise exception 'No free seats';end if;
 who:=gen_random_uuid();
 insert into fp2.members values(who,cid,trim(person),r);
 insert into fp2.accounts(member,email,salt,digest,contact) values(who,login_name,new_salt,new_digest,contact_mail);
 insert into fp2.account_events(company,actor,action) values(cid,fp2.actor(),'Created a login for '||trim(person)||' as '||r);
 return who;
end$$;
revoke all on function fp2.member_create(text,text,text,text,text,bytea) from public;
grant execute on function fp2.member_create(text,text,text,text,text,bytea) to fp2_app;

-- An Owner sets a new password for a member directly. No link, no email.
create or replace function fp2.member_password_set(who uuid,new_salt text,new_digest bytea)
returns void language plpgsql security definer set search_path='' as $$
declare cid uuid:=fp2.org();target_name text;
begin
 if fp2.kind()<>'Owner' then raise exception 'Only owners can manage invitations';end if;
 select name into target_name from fp2.members where id=who and company=cid;
 if not found then raise exception 'Member not found';end if;
 update fp2.accounts set salt=new_salt,digest=new_digest where member=who;
 delete from fp2.sessions where member=who;
 insert into fp2.account_events(company,actor,action) values(cid,fp2.actor(),'Set a new password for '||target_name);
end$$;
revoke all on function fp2.member_password_set(uuid,text,bytea) from public;
grant execute on function fp2.member_password_set(uuid,text,bytea) to fp2_app;
commit;

begin;
create table if not exists fp2.account_links(
 token text primary key, email text not null, company uuid not null,
 creator uuid references fp2.members not null,
 purpose text not null check(purpose in ('Preparer','Reviewer','reset')),
 issued timestamptz default now(), expires timestamptz not null,
 unique(company,email,purpose)
);
create unique index if not exists pending_email on fp2.account_links(company,email) where purpose <> 'reset';
create table if not exists fp2.account_events(
 company uuid not null, actor uuid references fp2.members, action text not null, occurred timestamptz default now()
);
grant select,insert,delete on fp2.account_links to fp2_server;
grant insert on fp2.account_events to fp2_server;

create or replace function fp2.roster() returns table(id uuid,name text,role text,email text)
language sql security definer set search_path='' as $$
 select m.id,m.name,m.role,a.email from fp2.members m join fp2.accounts a on m.id=a.member
 where m.company=fp2.org() and fp2.kind()='Owner' order by m.role,m.name
$$;
revoke all on function fp2.roster() from public;
grant execute on function fp2.roster() to fp2_app;

create or replace function fp2.consume_account_link(key_hash text,display_name text,new_salt text,new_digest bytea,session_key text)
returns uuid language plpgsql security definer set search_path='' as $$
declare item fp2.account_links; who uuid;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(company::text)) from fp2.account_links where token=key_hash;
 delete from fp2.account_links where token=key_hash and expires>clock_timestamp() returning * into item;
 if not found then return null; end if;
 if item.purpose='reset' then
   update fp2.accounts set salt=new_salt,digest=new_digest where member=item.creator and email=item.email returning member into strict who;
   delete from fp2.sessions where member=who;
 else
   if length(trim(display_name)) not between 1 and 80 or not exists(select from fp2.members where id=item.creator and company=item.company and role='Owner') then raise exception 'Invalid invitation'; end if;
   who:=gen_random_uuid();
   insert into fp2.members values(who,item.company,trim(display_name),item.purpose);
   insert into fp2.accounts values(who,item.email,new_salt,new_digest);
 end if;
 insert into fp2.sessions values(session_key,who,now()+interval '8 hours');
 insert into fp2.account_events values(item.company,who,case when item.purpose='reset' then 'Password reset' else 'Joined as '||item.purpose end,now());
 return who;
end $$;
revoke all on function fp2.consume_account_link(text,text,text,bytea,text) from public;
grant execute on function fp2.consume_account_link(text,text,text,bytea,text) to fp2_server;
commit;

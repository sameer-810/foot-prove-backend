-- Real Stripe payments and closing a customer from the staff pages.
-- Changes functions only; no customer data is rewritten. Safe to run twice.
begin;
create or replace function fp2.billing_event(oid uuid,kind text,expiry timestamptz) returns void language plpgsql security definer set search_path='' as $$
declare cid uuid;via text;
begin
select company,provider into cid,via from fp2.orders where id=oid and provider in ('Stripe','Stripe test') and plan='subscription' and paid is not null;
if not found then raise exception 'Awaiting checkout';end if;
if kind not in ('invoice.paid','invoice.payment_failed','customer.subscription.deleted') then raise exception 'Unknown event';end if;
if not exists(select from fp2.orders a join fp2.orders b on a.company=b.company where b.id=oid and a.paid>b.paid) then
update fp2.companies set billing_state=kind,until_at=case when kind='invoice.paid' then greatest(until_at,expiry) when kind='customer.subscription.deleted' then least(until_at,coalesce(expiry,now())) else until_at end where id=cid;
end if;
insert into fp2.platform_log(who,action,company) values(via,kind,cid);
end$$;
revoke all on function fp2.billing_event(uuid,text,timestamptz) from public;
grant execute on function fp2.billing_event(uuid,text,timestamptz) to fp2_server;

-- Everyone in the company loses access at once (fp2.active); records are kept.
create or replace function fp2.staff_close_customer(key_hash text,cid uuid) returns void language plpgsql security definer set search_path='' as $$
declare me text:=fp2.staff_mail(key_hash);owner uuid;
begin
 if me is null then raise exception 'Sign in again';end if;
 update fp2.companies set closed=true where id=cid and not closed;
 if not found then raise exception 'Customer unavailable or closed';end if;
 delete from fp2.account_links where company=cid;
 update fp2.support set ended=now() where company=cid and ended is null;
 select id into owner from fp2.members where company=cid and role='Owner' order by suspended limit 1;
 insert into fp2.account_events(company,actor,action) values(cid,owner,'Platform staff '||me||' closed the company account');
 insert into fp2.platform_log(who,action,company) values(me,'Closed customer account',cid);
end$$;
revoke all on function fp2.staff_close_customer(text,uuid) from public;
grant execute on function fp2.staff_close_customer(text,uuid) to fp2_ops;
commit;

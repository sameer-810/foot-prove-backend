-- Targeted upgrade for existing installations. No report or account data is rewritten.
begin;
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

create or replace function fp2.summary_week(at_time timestamptz) returns text language sql immutable set search_path='' as $$
select case when at_time at time zone 'Europe/London' >= date_trunc('week',at_time at time zone 'Europe/London')+interval '9 hours'
then to_char(at_time at time zone 'Europe/London','IYYY-IW') end
$$;
revoke all on function fp2.summary_week(timestamptz) from public;
grant execute on function fp2.summary_week(timestamptz) to fp2_server;
create or replace function fp2.schedule_mail() returns table(id uuid,email text,body text,job uuid) language plpgsql security definer set search_path='' as $$
begin
insert into fp2.notices(member,job,body,kind) select m.id,j.id,(j.data->>'buyer')||' · Due within a week','due' from fp2.members m join fp2.jobs j on j.company=m.company where j.stage<>'Released' and (j.data->>'due')::date between current_date and current_date+7 and not m.suspended on conflict do nothing;
insert into fp2.notices(member,job,body,kind) select m.id,j.id,(j.data->>'buyer')||' · Weekly summary: '||j.stage||'. Due '||(j.data->>'due'),'weekly-'||fp2.summary_week(now()) from fp2.members m join fp2.jobs j on j.company=m.company join fp2.profiles p on p.member=m.id
 where j.stage<>'Released' and p.settings->>'weekly'='true' and not m.suspended and fp2.summary_week(now()) is not null
 and (m.role in ('Owner','Approver') or coalesce(nullif(j.data->>(case when m.role='Reviewer' then 'reviewer' else 'assignee' end),''),m.id::text)=m.id::text) on conflict do nothing;
return query
with queue as (
select n.id,a.email,n.body,n.job from fp2.notices n join fp2.members m on m.id=n.member join fp2.companies c on m.company=c.id join fp2.accounts a on a.member=m.id join fp2.jobs j on j.id=n.job left join fp2.profiles p on m.id=p.member
where not m.suspended and not c.closed and not n.mailed and n.created>now()-interval '7 days' and coalesce(n.retry,now())<=now() and n.attempts<8 and
(m.role in ('Owner','Approver') or coalesce(nullif(j.data->>(case when m.role='Reviewer' then 'reviewer' else 'assignee' end),''),m.id::text)=m.id::text)
and ((n.kind='due' and j.stage<>'Released' and p.settings->>'due'='true') or (n.body like '%Returned' and j.stage='Returned' and p.settings->>'returned'='true') or (n.body like '%Released' and (p.settings->>'released'='true' or (m.role='Owner' and c.settings->>'releaseEmail'='true'))) or (n.body like '%Review' and j.stage='Review' and m.id::text=j.data->>'reviewer') or (n.kind like 'remind%' and j.stage<>'Released')
 or (n.kind='weekly-'||fp2.summary_week(now()) and j.stage<>'Released' and p.settings->>'weekly'='true')
 or (n.body like '%Approved' and j.stage='Approved' and m.role in ('Owner','Approver') and p.settings->>'approved'='true'))
order by n.created limit 10 for update of n skip locked)
update fp2.notices n set attempts=n.attempts+1,retry=now()+interval '10 minutes' from queue q where q.id=n.id returning n.id,q.email,n.body,n.job;
end$$;
revoke all on function fp2.schedule_mail() from public,fp2_app;
grant execute on function fp2.schedule_mail() to fp2_server;


commit;

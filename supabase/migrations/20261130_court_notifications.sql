create table if not exists public.court_notifications (
 id bigint generated always as identity primary key,
 user_id uuid not null references auth.users(id) on delete cascade,
 case_id text not null, case_number text not null, cnr text not null,
 title text not null, message text not null,
 created_at timestamptz not null default now(), read boolean not null default false
);
create index if not exists court_notifications_owner_idx on public.court_notifications(user_id, created_at desc);
alter table public.court_notifications enable row level security;
revoke all on public.court_notifications from anon, authenticated;
grant select, update(read) on public.court_notifications to authenticated;
create policy court_notifications_select on public.court_notifications for select to authenticated using (auth.uid()=user_id);
create policy court_notifications_read on public.court_notifications for update to authenticated using (auth.uid()=user_id) with check (auth.uid()=user_id);
create table if not exists public.court_snapshots (
 user_id uuid not null references auth.users(id) on delete cascade, case_id text not null,
 cnr text not null, snapshot jsonb not null, checked_at timestamptz not null default now(),
 primary key(user_id,case_id,cnr)
);
alter table public.court_snapshots enable row level security;
revoke all on public.court_snapshots from anon, authenticated;
create or replace function public.record_court_snapshot(p_user uuid,p_case text,p_cnr text,p_data jsonb)
returns void language plpgsql set search_path = '' as $$
declare r record; old_data jsonb; merged jsonb; added integer;
begin
 select * into r from public.cases where user_id=p_user and id::text=p_case and substring(coalesce(notes,'') from '(?:^|\n)CNR: ([A-Z0-9]{16})(?:\n|$)')=p_cnr;
 if not found then return; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user::text||':'||p_case||':'||p_cnr,0));
 select snapshot into old_data from public.court_snapshots where user_id=p_user and case_id=p_case and cnr=p_cnr;
 if old_data is null then old_data:=jsonb_build_object('next_hearing',r.next_hearing,'court_case_status',nullif(trim(substring(coalesce(r.notes,'') from '(?:^|\n)Court status: ([^\n]+)')),'')); end if;
 merged:=old_data||p_data;
 if p_data ? 'next_hearing' and old_data->'next_hearing' is distinct from p_data->'next_hearing' then
 insert into public.court_notifications(user_id,case_id,case_number,cnr,title,message) values(p_user,p_case,r.case_number,p_cnr,'Hearing date changed',coalesce(old_data->>'next_hearing','Not set')||' → '||coalesce(p_data->>'next_hearing','Not scheduled')); end if;
 if p_data ? 'court_case_status' and old_data->>'court_case_status' is not null and lower(old_data->>'court_case_status')<>lower(p_data->>'court_case_status') then
 insert into public.court_notifications(user_id,case_id,case_number,cnr,title,message) values(p_user,p_case,r.case_number,p_cnr,'Case status changed',(old_data->>'court_case_status')||' → '||(p_data->>'court_case_status')); end if;
 if p_data ? 'orders' and old_data ? 'orders' then
 select count(*) into added from (select distinct x from jsonb_array_elements(p_data->'orders') x except select x from jsonb_array_elements(old_data->'orders') x) q;
 if added>0 then insert into public.court_notifications(user_id,case_id,case_number,cnr,title,message) values(p_user,p_case,r.case_number,p_cnr,'New court orders',added||' new order(s) detected. Verify on official portal.'); end if;
 select jsonb_agg(distinct x) into merged from jsonb_array_elements(old_data->'orders'||p_data->'orders') x;
 merged:= (old_data||p_data)||jsonb_build_object('orders',coalesce(merged,'[]'::jsonb));
 end if;
 insert into public.court_snapshots values(p_user,p_case,p_cnr,merged,now()) on conflict(user_id,case_id,cnr) do update set snapshot=excluded.snapshot,checked_at=excluded.checked_at;
end $$;
revoke all on function public.record_court_snapshot(uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.record_court_snapshot(uuid,text,text,jsonb) to service_role;
grant select,insert,update,delete on public.court_snapshots to service_role;
grant select,insert,update,delete on public.court_notifications to service_role;
grant usage,select on sequence public.court_notifications_id_seq to service_role;

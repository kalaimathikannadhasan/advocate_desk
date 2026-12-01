begin;
create or replace function public.record_court_snapshot(p_user uuid,p_case text,p_cnr text,p_data jsonb)
returns void language plpgsql set search_path = '' as $$
declare r public.cases%rowtype; old_data jsonb; merged jsonb; added integer; hearing date; candidate public.cases%rowtype; old_stamp timestamptz; new_stamp timestamptz;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user::text||':'||p_case||':'||p_cnr,0));
 select * into r from public.cases where user_id=p_user and id::text=p_case and substring(coalesce(notes,'') from '(?:^|\n)CNR: ([A-Z0-9]{16})(?:\r?\n|$)')=p_cnr for update;
 if not found then return; end if;
 select snapshot into old_data from public.court_snapshots where user_id=p_user and case_id=p_case and cnr=p_cnr;
 begin
   old_stamp := (old_data->>'source_modified_at')::timestamptz;
   new_stamp := (p_data->>'source_modified_at')::timestamptz;
 exception when others then old_stamp:=null; new_stamp:=null; end;
 if old_stamp is not null and new_stamp is not null and new_stamp < old_stamp then return; end if;
 if old_data is null then old_data:=jsonb_build_object('next_hearing',r.next_hearing,'court_case_status',nullif(trim(substring(coalesce(r.notes,'') from '(?:^|\n)Court status: ([^\n]+)')),'')); end if;
 merged:=old_data||p_data;
 -- Compare against the actual saved hearing, not a previous snapshot.
 if jsonb_typeof(p_data->'next_hearing')='string' and (p_data->>'next_hearing') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
   begin hearing := (p_data->>'next_hearing')::date;
   exception when datetime_field_overflow or invalid_datetime_format then hearing := null; end;
 end if;
 if hearing is not null and to_char(hearing,'YYYY-MM-DD') = p_data->>'next_hearing' and hearing >= (now() at time zone 'Asia/Kolkata')::date
    and lower(trim(coalesce(r.status::text,''))) not in ('closed','disposed','won','lost','completed')
    and lower(trim(coalesce(p_data->>'court_case_status',''))) not in ('closed','disposed','won','lost','completed')
    and r.next_hearing::text is distinct from hearing::text then
   candidate := jsonb_populate_record(null::public.cases,jsonb_build_object('next_hearing',hearing));
   update public.cases set next_hearing=candidate.next_hearing where user_id=p_user and id::text=p_case;
   insert into public.court_notifications(user_id,case_id,case_number,cnr,title,message)
   values(p_user,p_case,r.case_number,p_cnr,'Hearing date updated',coalesce(r.next_hearing::text,'Not set')||' → '||hearing::text);
 end if;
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
grant select on public.cases to service_role;
grant update(next_hearing) on public.cases to service_role;
grant select,insert,update,delete on public.court_snapshots to service_role;
grant select,insert,update,delete on public.court_notifications to service_role;
grant usage,select on sequence public.court_notifications_id_seq to service_role;

commit;
NOTIFY pgrst, 'reload schema';

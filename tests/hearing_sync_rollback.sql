-- STAGING ONLY. Use a disposable active tracked case. All changes roll back.
begin;
do $$
declare r public.cases%rowtype; cnr text; d date := (now() at time zone 'Asia/Kolkata')::date + 45; n bigint; n2 bigint; actual text; payload jsonb;
begin
 select * into r from public.cases where status::text='Active' and substring(coalesce(notes,'') from '(?:^|\n)CNR: ([A-Z0-9]{16})(?:\r?\n|$)') is not null limit 1;
 if not found then raise exception 'Create a disposable active tracked case first'; end if;
 cnr:=substring(coalesce(r.notes,'') from '(?:^|\n)CNR: ([A-Z0-9]{16})(?:\r?\n|$)');
 if r.next_hearing::text=d::text then d:=d+1; end if;
 select count(*) into n from public.court_notifications where user_id=r.user_id and case_id=r.id::text and title='Hearing date updated';
 payload:=jsonb_build_object('next_hearing',d::text,'source_modified_at',(now()+interval '1 day')::text);
 perform public.record_court_snapshot(r.user_id,r.id::text,cnr,payload);
 select next_hearing::text into actual from public.cases where id=r.id and user_id=r.user_id;
 if actual is distinct from d::text then raise exception 'Hearing did not update'; end if;
 perform public.record_court_snapshot(r.user_id,r.id::text,cnr,payload);
 select count(*) into n2 from public.court_notifications where user_id=r.user_id and case_id=r.id::text and title='Hearing date updated';
 if n2<>n+1 then raise exception 'Expected one hearing alert, found %',n2-n; end if;
 perform public.record_court_snapshot(r.user_id,r.id::text,cnr,jsonb_build_object('next_hearing','2026-02-30'));
 perform public.record_court_snapshot(r.user_id,r.id::text,cnr,jsonb_build_object('next_hearing',null));
 select next_hearing::text into actual from public.cases where id=r.id and user_id=r.user_id;
 if actual is distinct from d::text then raise exception 'Invalid date overwrote hearing'; end if;
 raise notice 'PASS: update, notification deduplication, invalid and null dates';
end $$;
rollback;

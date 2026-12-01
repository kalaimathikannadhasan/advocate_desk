import { createClient } from 'npm:@supabase/supabase-js@2';
const cors = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Access-Control-Allow-Methods':'POST, OPTIONS'};
const reply = (data: unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...cors,'Content-Type':'application/json'}});
const str=(v:unknown)=>typeof v==='string'?v.trim():'';
const validDate=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
Deno.serve(async req=>{
 if(req.method==='OPTIONS') return new Response(null,{headers:cors});
 if(req.method!=='POST') return reply({error:'POST required'},405);
 try {
 const url=Deno.env.get('SUPABASE_URL')!, service=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
 const db=createClient(url,service,{auth:{persistSession:false}});
 const token=req.headers.get('Authorization')?.replace(/^Bearer /i,'')||'';
 const {data:{user},error:authError}=await db.auth.getUser(token);
 if(authError||!user) return reply({error:'Authentication required'},401);
 const {cnr}=await req.json();
 if(typeof cnr!=='string'||!/^[A-Z0-9]{16}$/.test(cnr)) return reply({error:'Invalid CNR'},400);
 const key=Deno.env.get('ECOURTS_API_KEY');
 if(!key) return reply({error:'Court provider not configured'},503);
 const upstream=await fetch(`https://webapi.ecourtsindia.com/api/partner/case/${cnr}`,{headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(20000)});
 if(!upstream.ok) return reply({error:`Court provider returned ${upstream.status}`},502);
 const raw=await upstream.json(); const root=raw.data??raw; const c=root.courtCaseData;
 if(!c||c.cnr!==cnr) return reply({error:'Unmatched court record'},502);
 const number=str(c.registrationNumber)||str(c.caseNumber)||str(c.filingNumber);
 if(!number) return reply({error:'Case number missing'},502);
 const out:Record<string,unknown>={cnr_number:cnr,case_number:number,case_type:str(c.caseType),court_name:str(c.courtName),petitioner:Array.isArray(c.petitioners)?c.petitioners.filter((x:unknown)=>typeof x==='string').join(', '):'',respondent:Array.isArray(c.respondents)?c.respondents.filter((x:unknown)=>typeof x==='string').join(', '):'',source_modified_at:root.entityInfo?.dateModified??null};
 if(validDate(c.nextHearingDate)) out.next_hearing=c.nextHearingDate;
 if(str(c.caseStatus)&&str(c.caseStatus)!=='UNKNOWN') out.court_case_status=str(c.caseStatus);
 if(Array.isArray(c.interimOrders)&&Array.isArray(c.judgmentOrders)) { const orders=[...c.interimOrders,...c.judgmentOrders]; if(orders.every(o=>str(o?.orderUrl))) out.orders=[...new Set(orders.map(o=>str(o.orderUrl)))].map(id=>({id})); }
 const {data:rows,error}=await db.from('cases').select('id,notes,status').eq('user_id',user.id).like('notes',`%CNR: ${cnr}%`);
 if(error) throw error;
 for(const row of rows??[]) { if(row.notes?.match(/(?:^|\n)CNR: ([A-Z0-9]{16})(?:\r?\n|$)/)?.[1]!==cnr) continue; const {error:e}=await db.rpc('record_court_snapshot',{p_user:user.id,p_case:String(row.id),p_cnr:cnr,p_data:out}); if(e) { console.error('record_court_snapshot failed',e.code); return reply({error:'Court data retrieved, but database synchronisation failed. Check migration and Edge Function logs.'},500); } }
 // Optional paid refresh: only for saved, non-terminal cases. The next poll reads the refreshed copy.
 if(Deno.env.get('ECOURTS_REFRESH_TRACKED')==='true' && (rows??[]).some(r=>r.notes?.match(/(?:^|\n)CNR: ([A-Z0-9]{16})(?:\r?\n|$)/)?.[1]===cnr && !/^(closed|disposed|won|lost|completed)$/i.test(str(r.status))) && !/^(closed|disposed|won|lost|completed)$/i.test(str(c.caseStatus))) {
   try {
     const statusResponse=await fetch('https://webapi.ecourtsindia.com/api/partner/case/bulk-refresh-status',{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({cnrs:[cnr]}),signal:AbortSignal.timeout(10000)});
     if(!statusResponse.ok) throw new Error('Provider refresh status unavailable');
     const statusRaw=await statusResponse.json();
     const last=statusRaw.data?.results?.find((r:Record<string,unknown>)=>r.cnr===cnr);
     if(!last) throw new Error('Provider refresh status missing');
     const age=Date.now()-Date.parse(last.requestedAt||'');
     const eligible=last.status==='NOT_REQUESTED'||((last.status==='COMPLETED'||(last.status==='FAILED'&&['TEMPORARY_ERROR','TIMEOUT'].includes(last.failureReason)))&&Number.isFinite(age)&&age>=86400000);
     if(eligible){
       const queued=await fetch(`https://webapi.ecourtsindia.com/api/partner/case/${cnr}/refresh`,{method:'POST',headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(10000)});
       out.provider_refresh=queued.ok?'QUEUED':'UNAVAILABLE';
     } else out.provider_refresh=last.status;
   }catch(_){out.provider_refresh='UNAVAILABLE';}
 }
 return reply(out);
 }catch(e){console.error('Court lookup failed',e instanceof Error ? e.name : 'database error');return reply({error:'Court lookup or storage failed. Check Edge Function logs and provider configuration.'},500);}
});

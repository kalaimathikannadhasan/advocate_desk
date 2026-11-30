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
 const {data:rows,error}=await db.from('cases').select('id,notes').eq('user_id',user.id).like('notes',`%CNR: ${cnr}%`);
 if(error) throw error;
 for(const row of rows??[]) { if(row.notes?.match(/(?:^|\n)CNR: ([A-Z0-9]{16})(?:\n|$)/)?.[1]!==cnr) continue; const {error:e}=await db.rpc('record_court_snapshot',{p_user:user.id,p_case:String(row.id),p_cnr:cnr,p_data:out}); if(e) throw e; }
 return reply(out);
 }catch(_){return reply({error:'Court lookup or storage failed'},500);}
});

import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@3';
import { authenticateCronRequest } from '../_shared/cron-auth.ts';
import { chiuso, elenco, norm, valutaChiusura } from './eligibility.ts';

const bodySchema = z.object({ scan: z.boolean().default(true), dry_run: z.boolean().default(false), numero_fir: z.string().min(6).max(40).regex(/^[A-Za-z0-9 ]+$/).optional(), automatico: z.boolean().default(false) }).strict();
const MULTY = '77ec9a3d-602e-438f-97bf-1c69abd8f691';
const CF = '12347770013'; const UL = 'OP2501XMQ021914-TO0001';
const risposta = (data: unknown, status=200) => new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, 'Content-Type':'application/json' } });
const plus = (d: string, n: number) => { const x=new Date(d+'T12:00:00Z'); x.setUTCDate(x.getUTCDate()+n); return x.toISOString().slice(0,10); };
// Raised when the central gate did not let a read reach RENTRI: the whole run stops,
// nothing is written from stale or missing answers, and nothing is retried by itself.
class GateFermo extends Error { constructor(public corpo: Record<string, unknown>) { super('RENTRI_GATE_FERMO'); } }
Deno.serve(async(req)=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers:corsHeaders});
 if(req.method!=='POST')return risposta({error:'Metodo non consentito'},405);
 const url=Deno.env.get('SUPABASE_URL')!; const key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const token=req.headers.get('authorization')?.replace(/^Bearer /,'');
 const cronAllowed=authenticateCronRequest(req)===null;
 if(!cronAllowed && token!==key){
  if(!token)return risposta({error:'Accesso richiesto'},401);
  const userClient=createClient(url,Deno.env.get('SUPABASE_ANON_KEY')!,{global:{headers:{Authorization:`Bearer ${token}`}},auth:{persistSession:false}});
  const {data:{user},error}=await userClient.auth.getUser(token);
  if(error||!user)return risposta({error:'Accesso non valido'},401);
  const {data:roles,error:rolesError}=await db.from('user_roles').select('role').eq('user_id',user.id).eq('role','admin');
  const {data:canAccess,error:accessError}=await userClient.rpc('can_access_tenant',{_tenant:MULTY});
  if(rolesError||accessError||!roles?.length||!canAccess)return risposta({error:'Accesso riservato agli amministratori Multy'},403);
 }
 try{
  const parsed=bodySchema.safeParse(await req.json()); if(!parsed.success)return risposta({error:'Richiesta non valida'},400);
  const body=parsed.data; const iniziato=Date.now();
  // Every read goes through rentri-vps-proxy, i.e. through the central database gate
  // (suspension, pace, shared cache). Scheduled and timer-driven runs are low priority.
  const automatica=cronAllowed||body.automatico;
  const read=async(path:string,fresco=false):Promise<{data:any,daCache:boolean}>=>{
   const response=await fetch(`${url}/functions/v1/rentri-vps-proxy`,{method:'POST',headers:{Authorization:`Bearer ${key}`,apikey:key,'Content-Type':'application/json'},body:JSON.stringify({cliente:'multy',tipo_operazione:'CUSTOM',rentri_method:'GET',rentri_path:path,payload:{},...(automatica?{background:true}:{}),...(fresco?{fresco:true}:{})}),signal:AbortSignal.timeout(80000)});
   const data=await response.json().catch(()=>null);
   const fermato=!data||data.sent_to_bridge===false&&data.success!==true||data.status===423||data.status===429||typeof data.origine_blocco==='string'&&data.success!==true;
   if(fermato)throw new GateFermo(data??{success:false,status:503,error:'Risposta del collegamento RENTRI non valida',sent_to_bridge:false});
   if(!response.ok||data?.success===false)throw new Error(data?.error||'Lettura RENTRI non riuscita: nessuna registrazione da questa risposta');
   return {data:data?.data ?? data,daCache:data?.da_cache===true};
  };
  let numeri:string[]=[];let scoperti=0;
  if(body.numero_fir)numeri=[norm(body.numero_fir)];
  else if(body.scan){
   const today=new Date().toISOString().slice(0,10);const finestre:[string,string][]=[];
   for(let da='2026-09-22';da<=today;da=plus(da,7))finestre.push([da,plus(da,6)>today?today:plus(da,6)]);
   const window=async(da:string,a:string):Promise<Record<string,any>[]>=>{
    if(Date.now()-iniziato>70000)throw new Error('Scansione RENTRI interrotta: riproverà al prossimo controllo');
    const list=elenco((await read(`/formulari/v1.0?identificativo_soggetto=${CF}&num_iscr_sito=${UL}&data_emissione_da=${da}&data_emissione_a=${a}`)).data);
    if(list.length>=50){
     if(da===a){if(list.length>=100)throw new Error(`Elenco RENTRI saturo il ${da}: verifica necessaria, nessun elenco parziale registrato`);return list;}
     const giorni=Math.round((new Date(a+'T12:00:00Z').getTime()-new Date(da+'T12:00:00Z').getTime())/86400000);const mid=plus(da,Math.floor(giorni/2));
     return [...await window(da,mid),...await window(plus(mid,1),a)];
    }return list;
   };
   // One window after the other: no parallel reads, the gate paces them.
   const lists:Record<string,any>[][]=[];for(const [da,a] of finestre)lists.push(await window(da,a));
   numeri=[...new Set(lists.flat().filter(r=>chiuso(r.stato ?? r.stato_formulario)).map(r=>norm(r.numero_fir)).filter(Boolean))];scoperti=numeri.length;
  }
  if(!body.dry_run && numeri.length){
   const {error}=await db.from('rentri_fir_auto_sync').upsert(numeri.map(numero_fir=>({numero_fir})),{onConflict:'numero_fir',ignoreDuplicates:true});if(error)throw error;
  }
  if(!body.numero_fir && !body.dry_run){
   const {data,error}=await db.from('rentri_fir_auto_sync').select('numero_fir').in('stato',['attesa','errore']).order('controllato_il',{nullsFirst:true}).order('numero_fir').limit(25);
   if(error)throw error;numeri=(data??[]).map(r=>r.numero_fir);
  }else if(body.dry_run && !body.numero_fir)numeri=numeri.slice(0,25);
  // Details are read one at a time within the time budget; the rest stays queued for the next run.
  const details:{n:string,raw:any,v:Record<string,any>}[]=[];
  for(const n of numeri){
   if(Date.now()-iniziato>100000)break;
   const path=`/formulari/v1.0/${n}?identificativo_soggetto=${CF}&num_iscr_sito=${UL}`;
   try{
    let letto=await read(path);let v=valutaChiusura(letto.data,n) as Record<string,any>;
    // A cached answer is never proof of signature or closure: before registering, read RENTRI again now.
    if(v.stato==='pronto'&&letto.daCache&&!body.dry_run){letto=await read(path,true);v=valutaChiusura(letto.data,n) as Record<string,any>;}
    details.push({n,raw:letto.data,v});
   }catch(e){
    if(e instanceof GateFermo)throw e;
    details.push({n,raw:null,v:{stato:'errore',motivo:e instanceof Error?e.message:'Lettura non riuscita'}});
   }
  }
  // All real carichi precede scarichi, so missing arrivals can repair availability.
  details.sort((a,b)=>Number(Boolean(b.v.carico))-Number(Boolean(a.v.carico))||String(a.v.data??'').localeCompare(String(b.v.data??''))||a.n.localeCompare(b.n));
  const risultati:Record<string,unknown>[]=[];
  for(const d of details){
   let result:Record<string,any>=d.v;
   if(result.stato==='pronto'&&!body.dry_run){
    const {data,error}=await db.rpc('registra_fir_chiuso_automatico',{p_dettaglio:d.raw});
    result=error?{stato:'errore',motivo:error.message}:data;
   }
   if(!body.dry_run){const {error}=await db.from('rentri_fir_auto_sync').update({stato:result.stato,motivo:result.motivo??null,dettaglio:d.raw,controllato_il:new Date().toISOString()}).eq('numero_fir',d.n);if(error)throw error;}
   risultati.push({numero_fir:d.n,...result});
  }
  const {count,error}=await db.from('rentri_fir_auto_sync').select('*',{count:'exact',head:true}).in('stato',['attesa','errore']);if(error)throw error;
  return risposta({success:true,dry_run:body.dry_run,scoperti,risultati,rimanenti:count});
 }catch(e){
  const message=e instanceof Error?e.message:'Controllo automatico non riuscito';
  // Gate stop (suspension, 423, 429, pacing, gate unavailable): operational outcome, HTTP 200, nothing registered.
  if(e instanceof GateFermo){const c=e.corpo;return risposta({success:false,status:c.status??503,error_code:c.error_code??'RENTRI_LOCKED',error:c.error??'Collegamento RENTRI fermo: nessuna registrazione eseguita.',data:c.data??null,origine_blocco:c.origine_blocco??null,retry_after_ms:c.retry_after_ms??null,sent_to_bridge:c.sent_to_bridge===true,registrazioni_eseguite:false},200);}
  console.error('[rentri-fir-auto]',message);return risposta({success:false,error:message},502);
 }
});

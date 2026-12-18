import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@3';
import { authenticateCronRequest } from '../_shared/cron-auth.ts';
import { chiuso, elenco, norm, valutaChiusura } from './eligibility.ts';

const bodySchema = z.object({ scan: z.boolean().default(true), dry_run: z.boolean().default(false), numero_fir: z.string().min(6).max(40).regex(/^[A-Za-z0-9 ]+$/).optional() }).strict();
const MULTY = '77ec9a3d-602e-438f-97bf-1c69abd8f691';
const CF = '12347770013'; const UL = 'OP2501XMQ021914-TO0001';
const risposta = (data: unknown, status=200) => new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, 'Content-Type':'application/json' } });
const plus = (d: string, n: number) => { const x=new Date(d+'T12:00:00Z'); x.setUTCDate(x.getUTCDate()+n); return x.toISOString().slice(0,10); };
async function parallel<T,R>(items:T[], fn:(v:T)=>Promise<R>):Promise<R[]> {
 const out:R[]=new Array(items.length);let next=0;
 await Promise.all(Array.from({length:Math.min(3,items.length)},async()=>{while(next<items.length){const i=next++;out[i]=await fn(items[i]);}}));return out;
}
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
  const read=async(path:string)=>{
   // Anche il controllo orario attraversa il proxy: ISSUER_SOSPESI non è aggirabile.
   const response=await fetch(`${url}/functions/v1/rentri-vps-proxy`,{method:'POST',headers:{Authorization:`Bearer ${key}`,apikey:key,'Content-Type':'application/json'},body:JSON.stringify({cliente:'multy',tipo_operazione:'CUSTOM',rentri_method:'GET',rentri_path:path,payload:{}}),signal:AbortSignal.timeout(45000)});
   const data=await response.json();
   if(data?.data?.sospensione_manuale===true)throw new Error('RENTRI_SOSPESO_MANUALMENTE');
   if(!response.ok||data?.success===false)throw new Error(data?.error||'Lettura RENTRI non riuscita: nessuna registrazione da questa risposta');
   return data?.data ?? data;

  };
  let numeri:string[]=[];let scoperti=0;
  if(body.numero_fir)numeri=[norm(body.numero_fir)];
  else if(body.scan){
   const today=new Date().toISOString().slice(0,10);const finestre:[string,string][]=[];
   for(let da='2026-09-22';da<=today;da=plus(da,7))finestre.push([da,plus(da,6)>today?today:plus(da,6)]);
   const window=async(da:string,a:string):Promise<Record<string,any>[]>=>{
    if(Date.now()-iniziato>85000)throw new Error('Scansione RENTRI interrotta: riproverà al prossimo controllo');
    const list=elenco(await read(`/formulari/v1.0?identificativo_soggetto=${CF}&num_iscr_sito=${UL}&data_emissione_da=${da}&data_emissione_a=${a}`));
    if(list.length>=50){
     if(da===a){if(list.length>=100)throw new Error(`Elenco RENTRI saturo il ${da}: verifica necessaria, nessun elenco parziale registrato`);return list;}
     const giorni=Math.round((new Date(a+'T12:00:00Z').getTime()-new Date(da+'T12:00:00Z').getTime())/86400000);const mid=plus(da,Math.floor(giorni/2));
     return [...await window(da,mid),...await window(plus(mid,1),a)];
    }return list;
   };
   const lists=await parallel(finestre,([da,a])=>window(da,a));
   numeri=[...new Set(lists.flat().filter(r=>chiuso(r.stato ?? r.stato_formulario)).map(r=>norm(r.numero_fir)).filter(Boolean))];scoperti=numeri.length;
  }
  if(!body.dry_run && numeri.length){
   const {error}=await db.from('rentri_fir_auto_sync').upsert(numeri.map(numero_fir=>({numero_fir})),{onConflict:'numero_fir',ignoreDuplicates:true});if(error)throw error;
  }
  if(!body.numero_fir && !body.dry_run){
   const {data,error}=await db.from('rentri_fir_auto_sync').select('numero_fir').in('stato',['attesa','errore']).order('controllato_il',{nullsFirst:true}).order('numero_fir').limit(60);
   if(error)throw error;numeri=(data??[]).map(r=>r.numero_fir);
  }else if(body.dry_run && !body.numero_fir)numeri=numeri.slice(0,60);
  const details=await parallel(numeri,async n=>{
   try{const raw=await read(`/formulari/v1.0/${n}?identificativo_soggetto=${CF}&num_iscr_sito=${UL}`);return {n,raw,v:valutaChiusura(raw,n) as Record<string,any>};}catch(e){return {n,raw:null,v:{stato:'errore',motivo:e instanceof Error?e.message:'Lettura non riuscita'} as Record<string,any>};}
  });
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
  if(message==='RENTRI_SOSPESO_MANUALMENTE')return risposta({success:false,status:423,error_code:'RENTRI_LOCKED',error:'Collegamento RENTRI Multy sospeso su richiesta. Nessun tentativo viene inoltrato; la ripresa richiede autorizzazione esplicita.',data:{rentri_locked:true,sospensione_manuale:true},sent_to_bridge:false},200);
  console.error('[rentri-fir-auto]',message);return risposta({success:false,error:message},502);
 }
});

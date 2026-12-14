import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { valutaChiusura } from "../../../supabase/functions/rentri-fir-auto/eligibility";
const multy="77ec9a3d-602e-438f-97bf-1c69abd8f691";
const luogo={indirizzo:"VIA RIVAROSSA 18/20",citta:{comune_id:"001195"}};
const detail=(carico=true,date="2026-10-01",kg=100):any=>({stato_formulario:"Accettato",dati_partenza:{numero_fir:"FRVKM 009999 AB",data_emissione:date,produttore:{codice_fiscale:carico?"ESTERNO":"12347770013",indirizzo:luogo},destinatario:{codice_fiscale:carico?"12347770013":"ESTERNO",indirizzo:luogo},rifiuto:{codice_eer:"170405"}},dati_accettazione:{data_ora_arrivo:date,quantita_accettata:{valore:kg,unita_misura:"kg"},dati_firma:{data_firma:date,identificativo_firmatario:carico?"12347770013":"ESTERNO"}}});
describe("Chiusura automatica solo con firma ufficiale RENTRI",()=>{
 it("non basta accettazione senza firma del destinatario",()=>{const d=detail();delete d.dati_accettazione.dati_firma;expect(valutaChiusura(d,"FRVKM009999AB").stato).toBe("attesa");});
 it("FirmaDestinatario non è chiusura",()=>{const d=detail();d.stato_formulario="FirmaDestinatario";expect(valutaChiusura(d,"FRVKM009999AB").stato).toBe("attesa");});
 it("firma senza identificativo non è sufficiente",()=>{const d=detail();d.dati_accettazione.dati_firma.identificativo_firmatario="";expect(valutaChiusura(d,"FRVKM009999AB").stato).toBe("attesa");});
 it("firma personale del delegato accettata dal RENTRI vale come chiusura",()=>{const d=detail();d.dati_accettazione.dati_firma.identificativo_firmatario="BTTDBR68P60E515N";expect(valutaChiusura(d,"FRVKM009999AB").stato).toBe("pronto");});
 it("21 settembre compreso escluso",()=>expect(valutaChiusura(detail(true,"2026-09-21"),"FRVKM009999AB").stato).toBe("escluso"));
 it("carico dal 22/09 automatico con kg accettati",()=>expect(valutaChiusura(detail(true,"2026-09-22",150),"FRVKM009999AB")).toMatchObject({stato:"pronto",kg:150,carico:true,incide:true}));
 it("cantiere esterno non incide",()=>{const d=detail(false);d.dati_partenza.produttore.luogo_produzione={indirizzo:"VIA FERMI",citta:{comune_id:"016144"}};expect(valutaChiusura(d,"FRVKM009999AB")).toMatchObject({stato:"pronto",incide:false});});
 it("solo Niyol non incide su Multy",()=>{const d=detail();d.dati_partenza.destinatario.codice_fiscale="09879800010";d.dati_accettazione.dati_firma.identificativo_firmatario="09879800010";expect(valutaChiusura(d,"FRVKM009999AB").stato).toBe("escluso");});
 it("non usa peso di partenza e converte le tonnellate",()=>{const d=detail();d.dati_partenza.rifiuto.quantita={valore:999};d.dati_accettazione.quantita_accettata={valore:1.5,unita_misura:"t"};expect(valutaChiusura(d,"FRVKM009999AB").kg).toBe(1500);});
 it("dettaglio di un FIR diverso rifiutato",()=>expect(()=>valutaChiusura(detail(),"ALTRO123456")).toThrow("non corrispondente"));
});
const db=new PGlite();
beforeAll(async()=>{
 await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;CREATE SCHEMA auth;CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE SQL AS $$SELECT NULL::uuid$$;
 CREATE FUNCTION can_access_tenant(uuid) RETURNS boolean LANGUAGE SQL AS $$SELECT true$$;CREATE FUNCTION has_role(uuid,text) RETURNS boolean LANGUAGE SQL AS $$SELECT true$$;
 CREATE FUNCTION normalize_cer(text) RETURNS text LANGUAGE SQL AS $$SELECT upper(trim($1))$$;
 CREATE TABLE registro_generale(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,registro text,numero_formulario text,data_movimento date,data_emissione_formulario date,cer text,quantita numeric,peso_destino numeric,carico_scarico text,segno text,tipo_operazione text,stato_movimento text,incide_giacenze boolean,created_by_agent boolean,annotazioni text,luogo_produzione text,destinazione text,raw jsonb,al_rentri boolean);
 CREATE TABLE bent_bridge_giacenze_base(cer text,saldo numeric);
 CREATE TABLE dragon_transform_batches(id uuid,company_id uuid,source_item_id uuid,status text,execution_date date,input_quantity numeric);
 CREATE TABLE dragon_items(id uuid,codice_cer text);CREATE TABLE dragon_transform_batch_outputs(batch_id uuid,output_item_id uuid,output_quantity numeric);
 CREATE TABLE privati_conferimenti_attivi(tenant_id uuid,data date,cer text,kg_pesati numeric);
 GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;`);
 await db.exec(readFileSync(`${process.cwd()}/scripts/sql/rentri-fir-auto.sql`,"utf8"));
 await db.exec("GRANT USAGE ON SCHEMA public TO service_role;SET ROLE service_role;");
},30000);
afterAll(()=>db.close());
async function run(d:any){await db.query("INSERT INTO rentri_fir_auto_sync(numero_fir) VALUES ('FRVKM009999AB') ON CONFLICT DO NOTHING");return (await db.query<{r:any}>("SELECT registra_fir_chiuso_automatico($1::jsonb) r",[JSON.stringify(d)])).rows[0].r;}
async function isolated(fn:()=>Promise<void>){await db.exec("BEGIN");try{await fn();}finally{await db.exec("ROLLBACK");}}
it("registrazione atomica senza doppioni, 100 kg una volta sola",()=>isolated(async()=>{expect(await run(detail())).toMatchObject({stato:"registrato",kg:100});expect(await run(detail())).toMatchObject({stato:"registrato",motivo:"Già registrato: nessun doppio conteggio"});expect((await db.query("SELECT count(*)::int n,sum(quantita)::float kg FROM registro_generale")).rows).toEqual([{n:1,kg:100}]);}));
it("SQL protegge emissione del 21/09 senza creare movimenti",()=>isolated(async()=>{expect(await run(detail(true,"2026-09-21"))).toMatchObject({stato:"escluso"});expect((await db.query("SELECT count(*)::int n FROM registro_generale")).rows).toEqual([{n:0}]);}));
it("SQL rifiuta firma assente anche bypassando il controllo applicativo",()=>isolated(async()=>{const d=detail();delete d.dati_accettazione.dati_firma;expect(await run(d)).toMatchObject({stato:"attesa"});}));
it("SQL cantiere esterno resta nel registro ma non cambia giacenze",()=>isolated(async()=>{const d=detail(false);d.dati_partenza.produttore.luogo_produzione={indirizzo:"VIA FERMI",citta:{comune_id:"016144"}};expect(await run(d)).toMatchObject({stato:"registrato",incide_giacenze:false});}));
it("SQL blocca scarico che rende negativo un CER",()=>isolated(async()=>{await db.exec("INSERT INTO bent_bridge_giacenze_base VALUES ('170405',50)");await expect(run(detail(false))).rejects.toThrow("negativo");}));
it("SQL permette un carico che migliora il negativo",()=>isolated(async()=>{await db.exec("INSERT INTO bent_bridge_giacenze_base VALUES ('170405',-500)");expect(await run(detail(true))).toMatchObject({stato:"registrato",incide_giacenze:true});}));
it("SQL non riscrive un movimento storico inviato",()=>isolated(async()=>{await db.query("INSERT INTO registro_generale(tenant_id,registro,numero_formulario,data_movimento,incide_giacenze,al_rentri) VALUES ($1,'MULTY_IMPIANTO','FRVKM 009999 AB','2026-10-01',false,true)",[multy]);await expect(run(detail())).rejects.toThrow("inviata");}));

it("SQL accetta firma personale nel nodo destinatario di FIR chiuso",()=>isolated(async()=>{const d=detail();d.dati_accettazione.dati_firma.identificativo_firmatario="BTTDBR68P60E515N";expect(await run(d)).toMatchObject({stato:"registrato"});}));

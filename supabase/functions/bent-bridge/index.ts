// BENT BRIDGE — il ponte tra Bent Cloud (bent.chat) e DragonRifiuti.
// Bent chiama questa funzione dal suo server con una chiave (header x-bent-key); la chiave è salvata qui solo
// come impronta SHA-256 in bent_bridge_keys e decide il tenant: Bent vede solo i dati dell'azienda collegata.
// Prima ondata: SOLA LETTURA. Nessuna scrittura su registro, giacenze o RENTRI passa da qui.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { BASE_21_09 } from "./base.ts";

const VERSION = "2026-12-10.1";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, x-bent-key, x-bent-operator" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const sha = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), b => b.toString(16).padStart(2, "0")).join("");
const lim = (n: unknown, d = 50, max = 200) => Math.max(1, Math.min(max, Number(n) || d));
const off = (n: unknown) => Math.max(0, Number(n) || 0);
const like = (q: unknown) => `%${String(q ?? "").trim().replace(/[%_,()]/g, " ").slice(0, 80)}%`;
const day = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? "")) ? String(s) : null;
const FINAL = "2026-09-21";
const cerN = (c: unknown) => String(c ?? "").replace(/\D/g, "").slice(0, 6);

const FIR_LIST = "id,numero_fir,status,codice_eer,descrizione_rifiuto,quantita,unita_misura,produttore_denominazione,produttore_comune,destinatario_denominazione,trasportatore_denominazione,trasportatore_targa_automezzo,data_partenza,data_arrivo,created_at,updated_at,submitted_at,completed_at";
const REG_LIST = "id,registro,numero_movimento,data_movimento,carico_scarico,segno,cer,descrizione,quantita,peso_destino,stato_fisico,numero_formulario,data_emissione_formulario,origine_rifiuto,luogo_produzione,comune_cantiere,stato_movimento,incide_giacenze,al_rentri,tipo_operazione,annotazioni";

async function giacenze(tenant: string) {
  const mov: { cer: string; kg: number; data: string }[] = [];
  const reg = (await db.from("registro_generale").select("data_movimento,cer,quantita,segno,carico_scarico").eq("tenant_id", tenant).eq("registro", "MULTY_IMPIANTO").eq("stato_movimento", "effettivo").eq("incide_giacenze", true).gt("data_movimento", FINAL).limit(10000)).data ?? [];
  for (const r of reg) { const c = r.segno === "+" || String(r.carico_scarico ?? "").toLowerCase() === "carico"; mov.push({ cer: cerN(r.cer), kg: (c ? 1 : -1) * Number(r.quantita ?? 0), data: String(r.data_movimento).slice(0, 10) }); }
  const bt = (await db.from("dragon_transform_batches").select("execution_date,input_quantity,source:dragon_items!dragon_transform_batches_source_item_id_fkey(codice_cer),outputs:dragon_transform_batch_outputs(output_quantity,item:dragon_items(codice_cer))").eq("company_id", tenant).eq("status", "CONFERMATA").gt("execution_date", FINAL).limit(5000)).data ?? [];
  for (const b of bt as any[]) { const d = String(b.execution_date).slice(0, 10); if (d <= FINAL) continue; mov.push({ cer: cerN(b.source?.codice_cer), kg: -Number(b.input_quantity ?? 0), data: d }); for (const o of b.outputs ?? []) mov.push({ cer: cerN(o.item?.codice_cer), kg: Number(o.output_quantity ?? 0), data: d }); }
  const cf = (await db.from("privati_conferimenti_attivi").select("data,cer,kg_pesati").eq("tenant_id", tenant).gt("data", `${FINAL}T23:59:59.999`).limit(10000)).data ?? [];
  for (const c of cf as any[]) { const d = String(c.data).slice(0, 10); if (d > FINAL) mov.push({ cer: cerN(c.cer), kg: Number(c.kg_pesati ?? 0), data: d }); }
  const by = new Map<string, { cer: string; descrizione: string; base: number; carichi: number; scarichi: number; saldo: number; ultimo: string | null }>();
  for (const b of BASE_21_09) by.set(b.cer, { cer: b.cer, descrizione: b.descrizione, base: b.saldo, carichi: 0, scarichi: 0, saldo: b.saldo, ultimo: null });
  for (const m of mov) { if (!m.cer) continue; const x = by.get(m.cer) ?? { cer: m.cer, descrizione: "", base: 0, carichi: 0, scarichi: 0, saldo: 0, ultimo: null }; if (m.kg >= 0) x.carichi += m.kg; else x.scarichi -= m.kg; x.saldo += m.kg; if (!x.ultimo || m.data > x.ultimo) x.ultimo = m.data; by.set(m.cer, x); }
  const righe = [...by.values()].map(x => ({ ...x, saldo: Math.round(x.saldo * 1000) / 1000 })).filter(x => x.saldo !== 0 || x.carichi || x.scarichi).sort((a, b) => a.cer.localeCompare(b.cer));
  return { base_al: "21/09/2026", unita: "kg", righe, negative: righe.filter(r => r.saldo < 0).length, totale_kg: Math.round(righe.reduce((s, r) => s + Math.max(0, r.saldo), 0)) };
}

async function act(tenant: string, a: string, p: Record<string, unknown>) {
  switch (a) {
    case "panoramica": {
      const since = new Date(Date.now() - 30 * 864e5).toISOString(); const oggi = new Date().toISOString().slice(0, 10); const mese = `${oggi.slice(0, 7)}-01`;
      const c = async (q: any) => (await q).count ?? 0;
      const [firTot, fir30, bozze, regMese, confOggi, aziende, privati, ultimi, conf30, g] = await Promise.all([
        c(db.from("fir_forms").select("id", { count: "exact", head: true }).eq("tenant_id", tenant)),
        c(db.from("fir_forms").select("id", { count: "exact", head: true }).eq("tenant_id", tenant).gte("created_at", since)),
        c(db.from("fir_forms").select("id", { count: "exact", head: true }).eq("tenant_id", tenant).eq("status", "bozza")),
        c(db.from("registro_generale").select("id", { count: "exact", head: true }).eq("tenant_id", tenant).gte("data_movimento", mese)),
        c(db.from("privati_conferimenti_attivi").select("id", { count: "exact", head: true }).eq("tenant_id", tenant).gte("data", oggi)),
        c(db.from("anagrafica_aziende_mp").select("id", { count: "exact", head: true }).eq("tenant_id", tenant)),
        c(db.from("anagrafica_privati").select("id", { count: "exact", head: true }).eq("tenant_id", tenant)),
        db.from("registro_generale").select(REG_LIST).eq("tenant_id", tenant).order("data_movimento", { ascending: false }).order("numero_movimento", { ascending: false }).limit(8),
        db.from("privati_conferimenti_attivi").select("kg_pesati,importo_pagato").eq("tenant_id", tenant).gte("data", since).limit(5000),
        giacenze(tenant)]);
      const kg30 = (conf30.data ?? []).reduce((s: number, r: any) => s + Number(r.kg_pesati ?? 0), 0); const eur30 = (conf30.data ?? []).reduce((s: number, r: any) => s + Number(r.importo_pagato ?? 0), 0);
      return { fir: { totali: firTot, ultimi_30_giorni: fir30, bozze }, registro: { movimenti_mese: regMese, ultimi: ultimi.data ?? [] }, conferimenti_privati: { oggi: confOggi, kg_30_giorni: Math.round(kg30), incassato_30_giorni: Math.round(eur30 * 100) / 100 }, anagrafiche: { aziende, privati }, giacenze: { cer: g.righe.length, negative: g.negative, totale_kg: g.totale_kg } };
    }
    case "formulari": {
      let q = db.from("fir_forms").select(FIR_LIST, { count: "exact" }).eq("tenant_id", tenant);
      if (p.q) { const l = like(p.q); q = q.or(`numero_fir.ilike.${l},produttore_denominazione.ilike.${l},destinatario_denominazione.ilike.${l},trasportatore_denominazione.ilike.${l},codice_eer.ilike.${l},descrizione_rifiuto.ilike.${l},trasportatore_targa_automezzo.ilike.${l}`); }
      if (p.stato) q = q.eq("status", String(p.stato)); if (day(p.da)) q = q.gte("created_at", `${p.da}T00:00:00`); if (day(p.a)) q = q.lte("created_at", `${p.a}T23:59:59`);
      const r = await q.order("created_at", { ascending: false }).range(off(p.offset), off(p.offset) + lim(p.limit) - 1); if (r.error) throw r.error; return { totale: r.count ?? 0, righe: r.data ?? [] };
    }
    case "formulario": {
      const r = await db.from("fir_forms").select("*").eq("tenant_id", tenant).eq("id", String(p.id ?? "")).maybeSingle(); if (!r.data) throw new Error("Formulario non trovato");
      const reg = await db.from("registro_generale").select(REG_LIST).eq("tenant_id", tenant).eq("numero_formulario", String(r.data.numero_fir ?? "-")).limit(20);
      const { qr_token: _q, ...fir } = r.data as Record<string, unknown>; return { formulario: fir, movimenti_registro: reg.data ?? [] };
    }
    case "registro": {
      let q = db.from("registro_generale").select(REG_LIST, { count: "exact" }).eq("tenant_id", tenant);
      if (p.registro) q = q.eq("registro", String(p.registro)); if (p.cer) q = q.ilike("cer", `%${cerN(p.cer)}%`);
      if (p.q) { const l = like(p.q); q = q.or(`numero_formulario.ilike.${l},descrizione.ilike.${l},origine_rifiuto.ilike.${l},luogo_produzione.ilike.${l},comune_cantiere.ilike.${l},annotazioni.ilike.${l}`); }
      if (day(p.da)) q = q.gte("data_movimento", String(p.da)); if (day(p.a)) q = q.lte("data_movimento", `${p.a}T23:59:59`);
      const r = await q.order("data_movimento", { ascending: false }).order("numero_movimento", { ascending: false }).range(off(p.offset), off(p.offset) + lim(p.limit) - 1); if (r.error) throw r.error; return { totale: r.count ?? 0, righe: r.data ?? [] };
    }
    case "giacenze": return await giacenze(tenant);
    case "anagrafiche": {
      if (p.tipo === "privati") {
        let q = db.from("anagrafica_privati").select("id,denominazione,nome,cognome,codice_fiscale,partita_iva,comune_residenza,provincia,telefono,cellulare,email,targa_automezzo,tipo_utenza,attivo,updated_at", { count: "exact" }).eq("tenant_id", tenant);
        if (p.q) { const l = like(p.q); q = q.or(`denominazione.ilike.${l},nome.ilike.${l},cognome.ilike.${l},codice_fiscale.ilike.${l},partita_iva.ilike.${l},targa_automezzo.ilike.${l},comune_residenza.ilike.${l}`); }
        const r = await q.order("cognome").range(off(p.offset), off(p.offset) + lim(p.limit) - 1); if (r.error) throw r.error; return { totale: r.count ?? 0, righe: r.data ?? [] };
      }
      let q = db.from("anagrafica_aziende_mp").select("id,ragione_sociale,partita_iva,codice_fiscale,indirizzo,citta,provincia,cap,telefono,cellulare,email,pec,cliente,fornitore,trasportatore,destinatario,intermediario,attivo,updated_at", { count: "exact" }).eq("tenant_id", tenant);
      if (p.q) { const l = like(p.q); q = q.or(`ragione_sociale.ilike.${l},partita_iva.ilike.${l},codice_fiscale.ilike.${l},citta.ilike.${l},email.ilike.${l},alias.ilike.${l}`); }
      const r = await q.order("ragione_sociale").range(off(p.offset), off(p.offset) + lim(p.limit) - 1); if (r.error) throw r.error; return { totale: r.count ?? 0, righe: r.data ?? [] };
    }
    case "azienda": {
      const r = await db.from("anagrafica_aziende_mp").select("*").eq("tenant_id", tenant).eq("id", String(p.id ?? "")).maybeSingle(); if (!r.data) throw new Error("Azienda non trovata");
      const [cant, aut, fir] = await Promise.all([db.from("cliente_cantieri").select("*").eq("tenant_id", tenant).eq("cliente_id", r.data.id).limit(100), db.from("cliente_autorizzazioni").select("*").eq("tenant_id", tenant).eq("cliente_id", r.data.id).limit(100), db.from("fir_forms").select(FIR_LIST).eq("tenant_id", tenant).or(`produttore_codice_fiscale.eq.${r.data.codice_fiscale || r.data.partita_iva || "-"},destinatario_codice_fiscale.eq.${r.data.codice_fiscale || r.data.partita_iva || "-"}`).order("created_at", { ascending: false }).limit(20)]);
      return { azienda: r.data, cantieri: cant.data ?? [], autorizzazioni: aut.data ?? [], formulari: fir.data ?? [] };
    }
    case "conferimenti": {
      let q = db.from("privati_conferimenti_attivi").select("id,numero_progressivo,data,nome_privato,cf_pi,cer,kg_pesati,prezzo_kg,importo_pagato,metodo_pag,targa_automezzo,tipo_utenza,numero_fir,note", { count: "exact" }).eq("tenant_id", tenant);
      if (p.q) { const l = like(p.q); q = q.or(`nome_privato.ilike.${l},cf_pi.ilike.${l},cer.ilike.${l},targa_automezzo.ilike.${l},numero_fir.ilike.${l}`); }
      if (day(p.da)) q = q.gte("data", String(p.da)); if (day(p.a)) q = q.lte("data", `${p.a}T23:59:59`);
      const r = await q.order("data", { ascending: false }).range(off(p.offset), off(p.offset) + lim(p.limit) - 1); if (r.error) throw r.error; return { totale: r.count ?? 0, righe: r.data ?? [] };
    }
    case "cerca": {
      const l = like(p.q); if (String(p.q ?? "").trim().length < 2) return { formulari: [], aziende: [], privati: [], registro: [] };
      const [f, az, pr, rg] = await Promise.all([
        db.from("fir_forms").select(FIR_LIST).eq("tenant_id", tenant).or(`numero_fir.ilike.${l},produttore_denominazione.ilike.${l},destinatario_denominazione.ilike.${l},trasportatore_targa_automezzo.ilike.${l}`).order("created_at", { ascending: false }).limit(10),
        db.from("anagrafica_aziende_mp").select("id,ragione_sociale,partita_iva,citta,telefono,email").eq("tenant_id", tenant).or(`ragione_sociale.ilike.${l},partita_iva.ilike.${l},codice_fiscale.ilike.${l},alias.ilike.${l}`).limit(10),
        db.from("anagrafica_privati").select("id,denominazione,nome,cognome,codice_fiscale,targa_automezzo,telefono").eq("tenant_id", tenant).or(`denominazione.ilike.${l},cognome.ilike.${l},codice_fiscale.ilike.${l},targa_automezzo.ilike.${l}`).limit(10),
        db.from("registro_generale").select(REG_LIST).eq("tenant_id", tenant).or(`numero_formulario.ilike.${l},descrizione.ilike.${l},luogo_produzione.ilike.${l}`).order("data_movimento", { ascending: false }).limit(10)]);
      return { formulari: f.data ?? [], aziende: az.data ?? [], privati: pr.data ?? [], registro: rg.data ?? [] };
    }
    default: throw new Error(`Azione sconosciuta: ${a}`);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method === "GET") return json({ ok: true, servizio: "bent-bridge", versione: VERSION });
  try {
    const key = req.headers.get("x-bent-key") ?? ""; if (key.length < 32) return json({ errore: "Chiave mancante" }, 401);
    const k = (await db.from("bent_bridge_keys").select("tenant_id,label").eq("key_hash", await sha(key)).eq("active", true).maybeSingle()).data;
    if (!k) return json({ errore: "Chiave non valida" }, 401);
    const body = await req.json().catch(() => ({})) as { azione?: string; parametri?: Record<string, unknown> };
    const azione = String(body.azione ?? ""); const t0 = Date.now();
    const out = await act(String(k.tenant_id), azione, body.parametri ?? {});
    await db.from("bent_bridge_log").insert({ tenant_id: k.tenant_id, azione, operatore: (req.headers.get("x-bent-operator") ?? "").slice(0, 120), ms: Date.now() - t0, ok: true });
    return json({ ok: true, dati: out });
  } catch (e) { return json({ ok: false, errore: (e as Error).message ?? String(e) }, 400); }
});

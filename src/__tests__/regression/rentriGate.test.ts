import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { handleRentriProxy } from "../../../supabase/functions/rentri-vps-proxy/handler";
import {
  canonicalizzaPath, chiaveSemantica, creaGate, finestraDuplicatoMs, retryAfterDaHeader, ttlLetturaMs,
} from "../../../supabase/functions/rentri-vps-proxy/gate";

/**
 * Prove isolate del gate RENTRI: database vero in memoria con lo stesso SQL della migrazione
 * e bridge finto. Nessuna chiamata reale al RENTRI, nessun dato del programma.
 */
const MULTY = "12347770013";
const NIYOL = "09879800010";
const db = new PGlite();
const ARGOMENTI: Record<string, string[]> = {
  rentri_gate_entra: ["p_issuer", "p_metodo", "p_chiave", "p_path", "p_semantica", "p_tipo", "p_priorita", "p_lease_ms", "p_attesa_max_ms", "p_fresco"],
  rentri_gate_esce: ["p_lease", "p_issuer", "p_metodo", "p_chiave", "p_esito", "p_http_status", "p_risposta", "p_ttl_ms", "p_retry_after_ms", "p_motivo"],
};
const CAST: Record<string, string> = { p_lease: "uuid", p_risposta: "jsonb", p_priorita: "int", p_lease_ms: "int", p_attesa_max_ms: "int", p_fresco: "boolean", p_http_status: "int", p_ttl_ms: "int", p_retry_after_ms: "int" };
let dbGuasto = false;
const rpc = async (fn: string, args: Record<string, unknown>) => {
  if (dbGuasto) throw new Error("database non raggiungibile");
  const nomi = ARGOMENTI[fn];
  const sql = `SELECT public.${fn}(${nomi.map((n, i) => `${n} => $${i + 1}::${CAST[n] ?? "text"}`).join(", ")}) AS r`;
  const valori = nomi.map((n) => (n === "p_risposta" && args[n] != null ? JSON.stringify(args[n]) : args[n] ?? null));
  return (await db.query<{ r: unknown }>(sql, valori)).rows[0].r;
};
const attese: number[] = [];
// Con il via libera immediato il clock del DB deve avanzare veramente: un'attesa
// fittizia di 3 ms non prova il distanziamento delle partenze.
const dormi = async (ms: number) => { attese.push(ms); await new Promise((r) => setTimeout(r, ms)); };
const gate = creaGate(rpc, dormi);
const sql = (q: string, p: unknown[] = []) => db.query<any>(q, p).then((r) => r.rows);
const admin = (q: string) => db.exec(q);

interface Bridge { calls: Array<Record<string, any>>; partenze: number[]; impl: typeof fetch }
function bridge(risponde: (body: Record<string, any>, n: number) => Response | Promise<Response>): Bridge {
  const calls: Array<Record<string, any>> = [];
  const partenze: number[] = [];
  const impl = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push(body);
    partenze.push(Date.now());
    return await risponde(body, calls.length);
  }) as unknown as typeof fetch;
  return { calls, partenze, impl };
}
const okJson = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });

async function chiama(b: Bridge, body: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const res = await handleRentriProxy(
    new Request("http://localhost/rentri-vps-proxy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    { fetchImpl: b.impl, bridgeUrl: "https://bridge.test", bridgeKey: "k", gate, dormi, autentica: async () => true, traccia: async () => {}, ...extra },
  );
  return { http: res.status, body: (await res.json()) as Record<string, any> };
}
const GET = (cliente: string, path: string, extra: Record<string, unknown> = {}) =>
  ({ cliente, tipo_operazione: "CUSTOM", rentri_method: "GET", rentri_path: path, payload: null, ...extra });
const POST = (cliente: string, path: string, payload: unknown, extra: Record<string, unknown> = {}) =>
  ({ cliente, tipo_operazione: "CUSTOM", rentri_method: "POST", rentri_path: path, payload, ...extra });

beforeAll(async () => {
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;");
  await db.exec(readFileSync(`${process.cwd()}/scripts/sql/rentri-gate.sql`, "utf8"));
}, 30000);
afterAll(() => db.close());
beforeEach(async () => {
  dbGuasto = false; attese.length = 0;
  await admin(`DELETE FROM rentri_gate_lease; DELETE FROM rentri_gate_cache; DELETE FROM rentri_gate_operazioni; DELETE FROM rentri_gate_eventi;
    UPDATE rentri_gate_issuer SET prossima_partenza = now(), pausa_fino_a = NULL, ultima_scrittura_il = NULL, sonda_path = NULL, sonda_scade_il = NULL, intervallo_ms = CASE WHEN issuer = '*' THEN 1000 ELSE 2000 END;
    UPDATE rentri_gate_issuer SET stato = 'attivo', automatiche_ferme = false, origine_blocco = NULL WHERE issuer NOT IN ('*', '${MULTY}');
    UPDATE rentri_gate_issuer SET stato = 'sospeso', automatiche_ferme = true, origine_blocco = 'rentri_423' WHERE issuer = '${MULTY}';`);
});

describe("stato iniziale e permessi", () => {
  it("la migrazione lascia Multy sospesa, Niyol e Global Reco attive, e rieseguirla non sblocca nulla", async () => {
    await db.exec(readFileSync(`${process.cwd()}/scripts/sql/rentri-gate.sql`, "utf8"));
    const righe = await sql("SELECT issuer, stato FROM rentri_gate_issuer ORDER BY issuer");
    expect(righe).toEqual([
      { issuer: "*", stato: "attivo" }, { issuer: "08934760961", stato: "attivo" },
      { issuer: NIYOL, stato: "attivo" }, { issuer: MULTY, stato: "sospeso" },
    ]);
  });
  it("tabelle e funzioni del gate sono riservate a service_role", async () => {
    for (const ruolo of ["anon", "authenticated"]) {
      const [t] = await sql(`SELECT bool_or(has_table_privilege($1, c.oid, 'SELECT,INSERT,UPDATE,DELETE')) AS x FROM pg_class c WHERE c.relname LIKE 'rentri_gate_%' AND c.relkind = 'r'`, [ruolo]);
      const [f] = await sql(`SELECT bool_or(has_function_privilege($1, p.oid, 'EXECUTE')) AS x FROM pg_proc p WHERE p.proname LIKE 'rentri_gate_%'`, [ruolo]);
      expect([ruolo, t.x, f.x]).toEqual([ruolo, false, false]);
    }
    const [s] = await sql(`SELECT bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')) AS x, count(*)::int n FROM pg_proc p WHERE p.proname LIKE 'rentri_gate_%'`);
    expect(s).toEqual({ x: true, n: 7 });
    const [rls] = await sql(`SELECT bool_and(relrowsecurity) AS x FROM pg_class WHERE relname LIKE 'rentri_gate_%' AND relkind = 'r'`);
    expect(rls.x).toBe(true);
  });
});

describe("sospensione per issuer", () => {
  it("Multy in sospensione: nessun invio, per ogni alias, GET e POST, e nessun bypass dal corpo", async () => {
    const b = bridge(() => okJson({}));
    for (const cliente of ["multy", "multyproget", "MULTY ", "MultyProget"]) {
      for (const richiesta of [
        GET(cliente, "/formulari/v1.0/FRVKM001673CF", { issuerSospesi: [], stato: "attivo", sonda_unica: "x", priorita: 99, fresco: true }),
        POST(cliente, "/formulari/v1.0", { numero_fir: "FRVKM 000001 AA" }),
        { cliente, tipo_operazione: "LISTA_BLOCCHI", payload: {} },
        { cliente, tipo_operazione: "REGISTRO", payload: { movimenti: [{ a: 1 }] } },
      ]) {
        const r = await chiama(b, richiesta);
        expect(r.http).toBe(200);
        expect(r.body).toMatchObject({ success: false, status: 423, error_code: "RENTRI_LOCKED", sent_to_bridge: false, origine_blocco: "sospensione" });
        expect(r.body.data.sospensione_manuale).toBe(true);
      }
    }
    expect(b.calls.length).toBe(0);
    expect((await sql("SELECT count(*)::int n FROM rentri_gate_lease"))[0].n).toBe(0);
  });
  it("Niyol e Global Reco non sono sospese; il dry-run non tocca né bridge né gate", async () => {
    const b = bridge(() => okJson({ ok: true }));
    expect((await chiama(b, GET("niyol", "/formulari/v1.0/BPJMG000001AA"))).body).toMatchObject({ success: true, sent_to_bridge: true });
    expect((await chiama(b, GET("globalreco", "/formulari/v1.0/FMGWB000001AA"))).body).toMatchObject({ success: true, sent_to_bridge: true });
    expect(b.calls.map((c) => c.cliente)).toEqual(["niyol", "globalreco"]);
    const dry = await chiama(b, { cliente: "multy", tipo_operazione: "LISTA_BLOCCHI", dry_run: true });
    expect(dry.body).toMatchObject({ success: true, mode: "dry_run", sent_to_bridge: false });
    expect(b.calls.length).toBe(2);
  });
  it("cliente sconosciuto: mai inoltrato", async () => {
    const b = bridge(() => okJson({}));
    const r = await chiama(b, GET("altra", "/formulari/v1.0/X"));
    expect(r.body).toMatchObject({ success: false, sent_to_bridge: false, origine_blocco: "issuer_sconosciuto" });
    expect(b.calls.length).toBe(0);
  });
  it("chiamante senza accesso valido: 401 senza toccare gate o bridge", async () => {
    const b = bridge(() => okJson({}));
    const r = await chiama(b, GET("niyol", "/formulari/v1.0/X"), { autentica: async () => false });
    expect(r.http).toBe(401);
    expect(b.calls.length).toBe(0);
  });
  it("database del gate guasto: richiesta non inviata (fail closed)", async () => {
    const b = bridge(() => okJson({}));
    dbGuasto = true;
    const r = await chiama(b, GET("niyol", "/formulari/v1.0/X"));
    expect(r.body).toMatchObject({ success: false, status: 503, error_code: "GATE_NON_DISPONIBILE", sent_to_bridge: false });
    expect(b.calls.length).toBe(0);
  });
});

describe("frequenza, concorrenza e letture identiche", () => {
  it("100 GET identiche da più worker: una sola parte, le altre ricevono la stessa lettura", async () => {
    const b = bridge(async () => { await new Promise((r) => setTimeout(r, 40)); return okJson({ stato: "Accettato" }); });
    const path = "/formulari/v1.0?identificativo_soggetto=09879800010&data_emissione_da=2026-12-01&data_emissione_a=2026-12-18";
    const stessa = "/formulari/v1.0?data_emissione_a=2026-12-18&identificativo_soggetto=09879800010&data_emissione_da=2026-12-01";
    const esiti = await Promise.all(Array.from({ length: 100 }, (_, i) => chiama(b, GET("niyol", i % 2 ? path : stessa))));
    expect(b.calls.length).toBe(1);
    expect(esiti.every((e) => e.body.success === true && e.body.data.stato === "Accettato")).toBe(true);
    expect(esiti.filter((e) => e.body.sent_to_bridge === true).length).toBe(1);
    expect(esiti.filter((e) => e.body.da_cache === true).length).toBe(99);
  }, 30000);
  it("100 GET diverse insieme: partenze distanziate di almeno 2 secondi, nessuna raffica, il resto non inviato", async () => {
    const b = bridge(async () => { await new Promise((r) => setTimeout(r, 30)); return okJson({}); });
    const esiti = await Promise.all(Array.from({ length: 100 }, (_, i) => chiama(b, GET("niyol", `/formulari/v1.0/BPJMG${String(i).padStart(6, "0")}AA`))));
    const partite = esiti.filter((e) => e.body.sent_to_bridge === true);
    const ferme = esiti.filter((e) => e.body.sent_to_bridge === false);
    expect(b.calls.length).toBe(partite.length);
    expect(partite.length).toBeLessThanOrEqual(8);
    expect(partite.length + ferme.length).toBe(100);
    expect(ferme.every((e) => e.http === 200 && e.body.status === 429 && e.body.error_code === "GATE_OCCUPATO" && e.body.origine_blocco === "gate_locale")).toBe(true);
    // Verifica le partenze fisiche del bridge finto, non solo il timestamp prenotato.
    expect(b.partenze.length).toBeGreaterThan(0);
    for (let i = 1; i < b.partenze.length; i++) {
      expect(b.partenze[i] - b.partenze[i - 1]).toBeGreaterThanOrEqual(1900);
    }
  }, 30000);
  it("le partenze prenotate per lo stesso issuer distano 2 secondi e mai più di max_in_volo insieme", async () => {
    const slot: Array<{ attendi_ms: number; esito: string }> = [];
    for (let i = 0; i < 6; i++) {
      slot.push(await gate.entra({ issuer: NIYOL, metodo: "GET", chiave: `k${i}`, path: `/p${i}`, priorita: 1, leaseMs: 60000, attesaMaxMs: 60000, fresco: false }) as any);
    }
    expect(slot.map((s) => s.esito)).toEqual(["ok", "ok", "ok", "occupato", "occupato", "occupato"]);
    expect(slot[1].attendi_ms).toBeGreaterThan(1900);
    expect(slot[2].attendi_ms).toBeGreaterThan(3900);
    const parti = await sql("SELECT parte_il FROM rentri_gate_lease ORDER BY parte_il");
    expect(new Date(parti[1].parte_il).getTime() - new Date(parti[0].parte_il).getTime()).toBeGreaterThanOrEqual(2000);
    expect(new Date(parti[2].parte_il).getTime() - new Date(parti[1].parte_il).getTime()).toBeGreaterThanOrEqual(2000);
  });
  it("priorità: con il polling in corso resta sempre posto per la richiesta manuale e per l'invio", async () => {
    const entra = (k: string, metodo: "GET" | "POST", priorita: number) =>
      gate.entra({ issuer: NIYOL, metodo, chiave: k, path: `/${k}`, priorita, leaseMs: 60000, attesaMaxMs: 60000, fresco: false });
    expect((await entra("a", "GET", 0)).esito).toBe("ok");
    expect((await entra("b", "GET", 0)).esito).toBe("ok");
    expect((await entra("c", "GET", 0)).esito).toBe("occupato");
    expect((await entra("d", "GET", 1)).esito).toBe("ok");
    expect((await entra("e", "GET", 1)).esito).toBe("occupato");
    expect((await entra("f", "POST", 2)).esito).toBe("ok");
  });
  it("nessuna lease futura: uno slot occupato non prenota e un 423 durante l'attesa ferma il nuovo tentativo", async () => {
    const entra = (chiave: string) => gate.entra({ issuer: NIYOL, metodo: "GET", chiave, path: `/${chiave}`, priorita: 1, leaseMs: 60000, attesaMaxMs: 0, fresco: false });
    const prima = await entra("prima");
    expect(prima.esito).toBe("ok");
    expect(prima.attendi_ms).toBe(0);
    const attesa = await entra("seconda");
    expect(attesa.esito).toBe("occupato");
    expect((await sql("SELECT count(*)::int n FROM rentri_gate_lease"))[0].n).toBe(1);
    await gate.esce({ lease: prima.lease!, issuer: NIYOL, metodo: "GET", chiave: "prima", esito: "risposta", httpStatus: 423 });
    expect((await entra("seconda")).esito).toBe("sospeso");
    expect((await sql("SELECT count(*)::int n FROM rentri_gate_lease"))[0].n).toBe(0);
  });
  it("una lease scaduta (worker morto) non blocca per sempre", async () => {
    const primo = await gate.entra({ issuer: NIYOL, metodo: "GET", chiave: "morto", path: "/morto", priorita: 1, leaseMs: 60000, attesaMaxMs: 60000, fresco: false });
    expect(primo.esito).toBe("ok");
    expect((await gate.entra({ issuer: NIYOL, metodo: "GET", chiave: "morto", path: "/morto", priorita: 1, leaseMs: 60000, attesaMaxMs: 60000, fresco: false })).esito).toBe("in_corso");
    await admin("UPDATE rentri_gate_lease SET scade_il = now() - interval '1 second'; UPDATE rentri_gate_issuer SET prossima_partenza = now()");
    expect((await gate.entra({ issuer: NIYOL, metodo: "GET", chiave: "morto", path: "/morto", priorita: 1, leaseMs: 60000, attesaMaxMs: 60000, fresco: false })).esito).toBe("ok");
  });
  it("cache condivisa: seconda lettura dalla cache con origine dichiarata; «fresco» rilegge; una scrittura la invalida", async () => {
    const b = bridge((_c, n) => okJson({ lettura: n }, n === 3 ? 201 : 200));
    const path = "/formulari/v1.0/BPJMG000009AA?num_iscr_sito=X&identificativo_soggetto=09879800010";
    const a = await chiama(b, GET("niyol", path));
    await admin("UPDATE rentri_gate_issuer SET prossima_partenza = now()");
    const c = await chiama(b, GET("niyol", path));
    expect(a.body).toMatchObject({ sent_to_bridge: true, da_cache: false });
    expect(c.body).toMatchObject({ success: true, sent_to_bridge: false, da_cache: true, data: { lettura: 1 } });
    expect(typeof c.body.letto_il).toBe("string");
    const fresca = await chiama(b, GET("niyol", path, { fresco: true }));
    expect(fresca.body).toMatchObject({ sent_to_bridge: true, data: { lettura: 2 } });
    await admin("UPDATE rentri_gate_issuer SET prossima_partenza = now()");
    await chiama(b, POST("niyol", "/formulari/v1.0/BPJMG000009AA/trasporto", { targa: "AA000AA" }));
    expect((await sql("SELECT count(*)::int n FROM rentri_gate_cache"))[0].n).toBe(0);
    await admin("UPDATE rentri_gate_issuer SET prossima_partenza = now()");
    const dopo = await chiama(b, GET("niyol", path));
    expect(dopo.body).toMatchObject({ sent_to_bridge: true, da_cache: false, data: { lettura: 4 } });
  });
  it("una lettura partita prima di una scrittura non finisce in cache", async () => {
    const e = await gate.entra({ issuer: NIYOL, metodo: "GET", chiave: "vecchia", path: "/v", priorita: 1, leaseMs: 60000, attesaMaxMs: 60000, fresco: false });
    await admin(`UPDATE rentri_gate_issuer SET ultima_scrittura_il = clock_timestamp() WHERE issuer = '${NIYOL}'`);
    await gate.esce({ lease: e.lease!, issuer: NIYOL, metodo: "GET", chiave: "vecchia", esito: "risposta", httpStatus: 200, risposta: { x: 1 }, ttlMs: 60000 });
    expect((await sql("SELECT count(*)::int n FROM rentri_gate_cache"))[0].n).toBe(0);
  });
  it("gli errori di lettura non vengono messi in cache e la cache scaduta viene ripulita", async () => {
    const b = bridge((_c, n) => (n === 1 ? okJson({ message: "non trovato" }, 404) : okJson({ ok: 1 })));
    expect((await chiama(b, GET("niyol", "/formulari/v1.0/BPJMG000010AA"))).body.success).toBe(false);
    expect((await sql("SELECT count(*)::int n FROM rentri_gate_cache"))[0].n).toBe(0);
    await admin(`INSERT INTO rentri_gate_cache (chiave, issuer, http_status, risposta, scade_il) VALUES ('scaduta', '${NIYOL}', 200, '{}', now() - interval '1 hour'); UPDATE rentri_gate_issuer SET prossima_partenza = now()`);
    await chiama(b, GET("niyol", "/formulari/v1.0/BPJMG000010AA"));
    expect((await sql("SELECT chiave FROM rentri_gate_cache WHERE chiave = 'scaduta'")).length).toBe(0);
  });
});

describe("429 e 423", () => {
  it("429 con Retry-After in secondi: pausa per tutto l'issuer, letture automatiche ferme, Global Reco non coinvolta", async () => {
    const b = bridge((_c, n) => (n === 1 ? okJson({ message: "too many" }, 429, { "Retry-After": "120" }) : okJson({})));
    const primo = await chiama(b, GET("niyol", "/formulari/v1.0/BPJMG000011AA"));
    expect(primo.http).toBe(429);
    expect(primo.body).toMatchObject({ status: 429, error_code: "RATE_LIMITED", origine_blocco: "rentri_429", sent_to_bridge: true, retry_after_ms: 120000 });
    const dopo = await chiama(b, POST("niyol", "/formulari/v1.0", { numero_fir: "BPJMG 000012 AA" }));
    expect(dopo.http).toBe(200);
    expect(dopo.body).toMatchObject({ success: false, status: 429, origine_blocco: "rentri_429", sent_to_bridge: false });
    expect(dopo.body.retry_after_ms).toBeGreaterThan(110000);
    expect(b.calls.length).toBe(1);
    const [r] = await sql(`SELECT automatiche_ferme, stato FROM rentri_gate_issuer WHERE issuer = '${NIYOL}'`);
    expect(r).toEqual({ automatiche_ferme: true, stato: "attivo" });
    await admin(`UPDATE rentri_gate_issuer SET pausa_fino_a = now() - interval '1 second', prossima_partenza = now() WHERE issuer = '${NIYOL}'`);
    const auto = await chiama(b, GET("niyol", "/formulari/v1.0/BPJMG000011AA", { background: true }));
    expect(auto.body).toMatchObject({ success: false, error_code: "AUTOMATICHE_FERME", sent_to_bridge: false });
    const manuale = await chiama(b, GET("niyol", "/formulari/v1.0/BPJMG000011AA"));
    expect(manuale.body).toMatchObject({ success: true, sent_to_bridge: true });
    expect((await chiama(b, GET("global", "/formulari/v1.0/FMGWB000001AA"))).body.success).toBe(true);
  });
  it("Retry-After come data HTTP e senza intestazione", () => {
    const adesso = Date.parse("2026-12-18T10:00:00Z");
    expect(retryAfterDaHeader("Fri, 18 Dec 2026 10:05:00 GMT", adesso)).toBe(300000);
    expect(retryAfterDaHeader("90", adesso)).toBe(90000);
    expect(retryAfterDaHeader(null, adesso)).toBeNull();
    expect(retryAfterDaHeader("non valido", adesso)).toBeNull();
  });
  it("429 senza Retry-After: pausa prudenziale di 15 minuti", async () => {
    const b = bridge(() => okJson({}, 429));
    await chiama(b, GET("niyol", "/formulari/v1.0/BPJMG000013AA"));
    const [r] = await sql(`SELECT extract(epoch FROM (pausa_fino_a - now()))::int s FROM rentri_gate_issuer WHERE issuer = '${NIYOL}'`);
    expect(r.s).toBeGreaterThan(880);
  });
  it("423 sys.issuerIsBanned: issuer sospeso senza scadenza, nessuna ripresa periodica, altri issuer liberi", async () => {
    const b = bridge((c) => (c.cliente === "niyol" ? okJson({ message: "sys.issuerIsBanned" }, 423) : okJson({ ok: 1 })));
    const primo = await chiama(b, GET("niyol", "/formulari/v1.0/BPJMG000014AA"));
    expect(primo.http).toBe(423);
    expect(primo.body).toMatchObject({ status: 423, origine_blocco: "rentri_423", sent_to_bridge: true });
    await admin("UPDATE rentri_gate_issuer SET sospeso_il = now() - interval '30 days', aggiornato_il = now() - interval '30 days'");
    for (let i = 0; i < 5; i++) {
      const r = await chiama(b, GET("niyol", `/formulari/v1.0/BPJMG00001${i}AA`));
      expect(r.body).toMatchObject({ success: false, status: 423, sent_to_bridge: false, origine_blocco: "sospensione" });
      expect(r.body.data.origine_sospensione).toBe("rentri_423");
    }
    expect(b.calls.filter((c) => c.cliente === "niyol").length).toBe(1);
    expect((await chiama(b, GET("global", "/formulari/v1.0/FMGWB000002AA"))).body.success).toBe(true);
  });
  it("blocco dell'issuer incapsulato dal bridge in una risposta 200: vale comunque come 423", async () => {
    const b = bridge(() => okJson({ status: 423, error: "sys.issuerIsBanned" }, 200));
    const r = await chiama(b, GET("niyol", "/formulari/v1.0/BPJMG000015AA"));
    expect(r.body).toMatchObject({ success: false, status: 423 });
    expect((await sql(`SELECT stato FROM rentri_gate_issuer WHERE issuer = '${NIYOL}'`))[0].stato).toBe("sospeso");
  });
});

describe("invii ufficiali (POST)", () => {
  const FIR = { numero_fir: "BPJMG 000020 AA", rifiuto: { codice_eer: "170405" } };
  it("timeout: un solo tentativo fisico, esito incerto, reinvio bloccato anche con payload corretto", async () => {
    const b = bridge((_c, n) => new Promise<Response>((_r, reject) => setTimeout(() => reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError" })), 5)));
    const r = await chiama(b, POST("niyol", "/formulari/v1.0", FIR));
    expect(b.calls.length).toBe(1);
    expect(r.http).toBe(504);
    expect(r.body).toMatchObject({ success: false, status: 504, error_code: "ESITO_INCERTO", esito_incerto: true, sent_to_bridge: true });
    await admin("UPDATE rentri_gate_issuer SET prossima_partenza = now()");
    const reinvio = await chiama(b, POST("niyol", "/formulari/v1.0", FIR));
    const corretto = await chiama(b, POST("niyol", "/formulari/v1.0", { ...FIR, rifiuto: { codice_eer: "170407" } }));
    for (const x of [reinvio, corretto]) {
      expect(x.http).toBe(200);
      expect(x.body).toMatchObject({ success: false, status: 409, error_code: "OPERAZIONE_DA_VERIFICARE", sent_to_bridge: false });
    }
    expect(b.calls.length).toBe(1);
    const altroFir = await chiama(bridge(() => okJson({ ok: 1 }, 201)), POST("niyol", "/formulari/v1.0", { numero_fir: "BPJMG 000021 AA" }));
    expect(altroFir.body.success).toBe(true);
  });
  it("5xx su una POST: mai un secondo invio né un alias alternativo; resta da verificare", async () => {
    const b = bridge(() => okJson({ message: "errore interno" }, 500));
    const r = await chiama(b, { cliente: "global", tipo_operazione: "VIDIMAZIONE", payload: { quantita: 1, codice_blocco: "FMGWB" } });
    expect(b.calls.length).toBe(1);
    expect(r.http).toBe(500);
    expect(r.body).toMatchObject({ success: false, esito_incerto: true, sent_to_bridge: true });
    await admin("UPDATE rentri_gate_issuer SET prossima_partenza = now()");
    const reinvio = await chiama(b, { cliente: "globalreco", tipo_operazione: "VIDIMAZIONE", payload: { quantita: 1, codice_blocco: "FMGWB" } });
    expect(reinvio.body).toMatchObject({ success: false, error_code: "OPERAZIONE_DA_VERIFICARE", sent_to_bridge: false });
    expect(b.calls.length).toBe(1);
  });
  it("sblocco di un esito incerto solo con procedura amministrativa e verifica dichiarata", async () => {
    const b = bridge((_c, n) => (n === 1 ? okJson({}, 502) : okJson({ ok: 1 }, 201)));
    await chiama(b, POST("niyol", "/formulari/v1.0", FIR));
    const [op] = await sql("SELECT fingerprint, stato FROM rentri_gate_operazioni");
    expect(op.stato).toBe("incerta");
    await expect(sql("SELECT rentri_gate_sblocca_operazione($1, 'operatore', '')", [op.fingerprint])).rejects.toThrow(/verifica/);
    await sql("SELECT rentri_gate_sblocca_operazione($1, 'operatore', 'Verificato sul RENTRI: FIR assente')", [op.fingerprint]);
    await admin("UPDATE rentri_gate_issuer SET prossima_partenza = now()");
    expect((await chiama(b, POST("niyol", "/formulari/v1.0", FIR))).body).toMatchObject({ success: true, sent_to_bridge: true });
    expect(b.calls.length).toBe(2);
  });
  it("doppio clic e due PC insieme: una sola POST parte, l'altra non viene inviata", async () => {
    const b = bridge(async () => { await new Promise((r) => setTimeout(r, 60)); return okJson({ transazione_id: "T1" }, 202); });
    const esiti = await Promise.all(Array.from({ length: 20 }, () => chiama(b, POST("niyol", "/formulari/v1.0", FIR))));
    expect(b.calls.length).toBe(1);
    expect(esiti.filter((e) => e.body.sent_to_bridge === true).length).toBe(1);
    const fermi = esiti.filter((e) => e.body.sent_to_bridge === false);
    expect(fermi.length).toBe(19);
    expect(fermi.every((e) => e.http === 200 && (e.body.error_code === "OPERAZIONE_IN_CORSO" || e.body.duplicato === true))).toBe(true);
  });
  it("POST identica già riuscita: ricevuta autentica del primo invio, nessun secondo invio; 202 non diventa mai «confermato»", async () => {
    const tracce: Array<Record<string, unknown>> = [];
    const b = bridge(() => okJson({ transazione_id: "TX-1" }, 202));
    const reg = { cliente: "niyol", tipo_operazione: "REGISTRO", payload: { movimenti: [{ progressivo: 7, kg: 100 }] } };
    const primo = await chiama(b, reg, { traccia: async (r: Record<string, unknown>) => { tracce.push(r); } });
    expect(primo.http).toBe(202);
    expect(primo.body).toMatchObject({ success: true, status: 202, sent_to_bridge: true });
    expect(tracce[0]).toMatchObject({ http_status: 202, esito_finale: "IN_VERIFICA" });
    const doppione = await chiama(b, reg);
    expect(doppione.body).toMatchObject({ success: true, status: 202, sent_to_bridge: false, duplicato: true, data: { transazione_id: "TX-1" } });
    expect(b.calls.length).toBe(1);
    await admin("UPDATE rentri_gate_issuer SET prossima_partenza = now()");
    const altro = await chiama(b, { ...reg, payload: { movimenti: [{ progressivo: 8, kg: 50 }] } });
    expect(altro.body).toMatchObject({ success: true, sent_to_bridge: true });
    expect(b.calls.length).toBe(2);
  });
  it("rifiuto definitivo (4xx): il payload corretto e lo stesso payload si possono reinviare", async () => {
    const b = bridge((_c, n) => (n === 1 ? okJson({ model_state: { campo: ["non valido"] } }, 400) : okJson({ ok: 1 }, 201)));
    expect((await chiama(b, POST("niyol", "/formulari/v1.0", FIR))).body).toMatchObject({ success: false, status: 400 });
    await admin("UPDATE rentri_gate_issuer SET prossima_partenza = now()");
    expect((await chiama(b, POST("niyol", "/formulari/v1.0", { ...FIR, corretto: true }))).body).toMatchObject({ success: true, sent_to_bridge: true });
  });
  it("bridge irraggiungibile con certezza (connessione rifiutata): nulla è partito, si può riprovare", async () => {
    const b = bridge((_c, n) => { if (n === 1) throw new Error("tcp connect error: Connection refused"); return okJson({ ok: 1 }, 201); });
    const r = await chiama(b, POST("niyol", "/formulari/v1.0", FIR));
    expect(r.http).toBe(502);
    expect(r.body).toMatchObject({ success: false, rentri_offline: true, sent_to_bridge: false });
    await admin("UPDATE rentri_gate_issuer SET prossima_partenza = now()");
    expect((await chiama(b, POST("niyol", "/formulari/v1.0", FIR))).body.success).toBe(true);
  });
  it("trasporto, accettazione e registro restano operazioni distinte", () => {
    const k = (p: string, payload: unknown = {}) => chiaveSemantica(NIYOL, p, payload);
    expect(k("/formulari/v1.0/BPJMG000020AA/trasporto")).not.toBe(k("/formulari/v1.0/BPJMG000020AA/accettazione?x=1"));
    expect(k("/formulari/v1.0/BPJMG000020AA/accettazione?x=1")).toBe(k("/formulari/v1.0/BPJMG000020AA/accettazione?x=2"));
    expect(k("/formulari/v1.0", { numero_fir: "BPJMG 000020 AA" })).toBe(k("/formulari/v1.0", { dati_partenza: { numero_fir: "bpjmg000020aa" } }));
    expect(k("/dati-registri/v1.0/operatore/R1/movimenti", [{}])).toBeNull();
    expect(k("/vidimazione-formulari/v1.0/BPJMG", { quantita: 1 })).toBeNull();
    expect(finestraDuplicatoMs("/vidimazione-formulari/v1.0/BPJMG", 200)).toBe(30000);
    expect(finestraDuplicatoMs("/dati-registri/v1.0/operatore/R1/movimenti", 202)).toBe(600000);
    expect(finestraDuplicatoMs("/formulari/v1.0", 201)).toBe(86400000);
  });
});

describe("ripristino controllato", () => {
  const SONDA = "/formulari/v1.0/FRVKM001673CF";
  it("la sonda autorizzata fa partire una sola GET; con 200 riattiva in modo prudente, senza letture automatiche", async () => {
    const b = bridge(() => okJson({ stato: "ok" }));
    expect((await chiama(b, GET("multy", SONDA))).body.sent_to_bridge).toBe(false);
    await sql("SELECT rentri_gate_autorizza_sonda($1, $2, 'titolare', 10)", [MULTY, SONDA]);
    expect((await chiama(b, POST("multy", "/formulari/v1.0", { numero_fir: "FRVKM 000001 AA" }))).body.sent_to_bridge).toBe(false);
    expect((await chiama(b, GET("multy", "/formulari/v1.0/ALTRO"))).body.sent_to_bridge).toBe(false);
    const sonda = await chiama(b, GET("multyproget", SONDA));
    expect(sonda.body).toMatchObject({ success: true, sent_to_bridge: true });
    expect(b.calls.length).toBe(1);
    const [r] = await sql(`SELECT stato, automatiche_ferme, intervallo_ms, sonda_path FROM rentri_gate_issuer WHERE issuer = '${MULTY}'`);
    expect(r).toEqual({ stato: "attivo", automatiche_ferme: true, intervallo_ms: 5000, sonda_path: null });
    expect((await chiama(b, GET("multy", "/formulari/v1.0/X", { background: true }))).body).toMatchObject({ error_code: "AUTOMATICHE_FERME", sent_to_bridge: false });
    expect((await sql("SELECT evento FROM rentri_gate_eventi ORDER BY id")).map((e: any) => e.evento)).toEqual(["sonda_autorizzata", "sonda_partita", "riattivato_da_sonda"]);
  });
  it.each([[423, "sys.issuerIsBanned"], [429, "too many"], [500, "errore"]])("sonda con esito %i: Multy resta ferma e la sonda è consumata", async (status, msg) => {
    const b = bridge(() => okJson({ message: msg }, status));
    await sql("SELECT rentri_gate_autorizza_sonda($1, $2, 'titolare', 10)", [MULTY, SONDA]);
    await chiama(b, GET("multy", SONDA));
    await admin(`UPDATE rentri_gate_issuer SET pausa_fino_a = NULL, prossima_partenza = now() WHERE issuer = '${MULTY}'`);
    const dopo = await chiama(b, GET("multy", SONDA));
    expect(dopo.body).toMatchObject({ success: false, status: 423, sent_to_bridge: false });
    expect(b.calls.length).toBe(1);
    expect((await sql(`SELECT stato FROM rentri_gate_issuer WHERE issuer = '${MULTY}'`))[0].stato).toBe("sospeso");
  });
  it("sonda scaduta o sbagliata non parte; la riattivazione diretta richiede il riferimento della conferma RENTRI", async () => {
    const b = bridge(() => okJson({}));
    await sql("SELECT rentri_gate_autorizza_sonda($1, $2, 'titolare', 10)", [MULTY, SONDA]);
    await admin("UPDATE rentri_gate_issuer SET sonda_scade_il = now() - interval '1 second'");
    expect((await chiama(b, GET("multy", SONDA))).body.sent_to_bridge).toBe(false);
    expect(b.calls.length).toBe(0);
    await expect(sql("SELECT rentri_gate_riattiva($1, 'titolare', '')", [MULTY])).rejects.toThrow(/conferma/);
    await sql("SELECT rentri_gate_riattiva($1, 'titolare', 'Mail assistenza RENTRI del 19/12/2026')", [MULTY]);
    expect((await sql(`SELECT stato, automatiche_ferme FROM rentri_gate_issuer WHERE issuer = '${MULTY}'`))[0]).toEqual({ stato: "attivo", automatiche_ferme: true });
    await sql("SELECT rentri_gate_sospendi($1, 'prova di stop', 'titolare')", [MULTY]);
    expect((await chiama(b, GET("multy", SONDA))).body.sent_to_bridge).toBe(false);
  });
});

describe("regole di chiave e durata", () => {
  it("stessa route con parametri in ordine diverso = stessa chiave; il valore non cambia", () => {
    expect(canonicalizzaPath("/a?b=2&a=1")).toBe(canonicalizzaPath("/a?a=1&b=2"));
    expect(canonicalizzaPath("/a?num=OP25%2DX&x=A B")).toBe("/a?num=OP25-X&x=A%20B");
    expect(canonicalizzaPath("/a?a=1")).not.toBe(canonicalizzaPath("/a?a=2"));
    expect(canonicalizzaPath("/a/B")).not.toBe(canonicalizzaPath("/a/b"));
  });
  it("stato e dettaglio in cache per pochi secondi, storico più a lungo", () => {
    const oggi = new Date("2026-12-18T10:00:00Z");
    expect(ttlLetturaMs("/formulari/v1.0/FRVKM001673CF?x=1", oggi)).toBe(15000);
    expect(ttlLetturaMs("/formulari/v1.0/FRVKM001673CF/azioni", oggi)).toBe(15000);
    expect(ttlLetturaMs("/formulari/v1.0?data_emissione_da=2026-12-12&data_emissione_a=2026-12-18", oggi)).toBe(60000);
    expect(ttlLetturaMs("/formulari/v1.0?data_emissione_da=2026-12-01&data_emissione_a=2026-12-10", oggi)).toBe(1800000);
    expect(ttlLetturaMs("/formulari/v1.0?data_emissione_da=2026-10-01&data_emissione_a=2026-10-07", oggi)).toBe(10800000);
    expect(ttlLetturaMs("/vidimazione-formulari/v1.0?identificativo=1", oggi)).toBe(3000);
  });
});

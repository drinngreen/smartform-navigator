// Run: node --experimental-transform-types --test scripts/test-rentri-firma.mjs
// No network, Supabase database, certificates or real FIRs are used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

globalThis.fetch = () => { throw new Error("Network forbidden in simulated tests"); };
let responses = [];
let calls = [];
let stored = [];
const stub = {
  functions: { invoke: async (_fn, { body }) => {
    calls.push(body);
    const next = responses.shift();
    assert(next, "Unexpected (duplicate?) call: " + body.rentri_path);
    return { data: next, error: null };
  }},
  from: () => ({ insert: async (rows) => { stored.push(...rows); return { error: null }; } }),
};
globalThis.__rentriTestSupabase = stub;
const asData = (s) => "data:text/javascript," + encodeURIComponent(s);
registerHooks({ resolve(specifier, context, next) {
  if (specifier === "@/lib/supabaseClient") return { url: asData("export const supabase = globalThis.__rentriTestSupabase;"), shortCircuit: true };
  if (specifier === "@/lib/rentriValidazione") return { url: asData("const fail = () => {throw Error('emissione estranea al test')}; export {fail as normalizzaPayloadFirRentri, fail as validaPayloadFirRentri, fail as messaggioValidazione};"), shortCircuit: true };
  if (specifier.startsWith("@/")) return { url: pathToFileURL(resolve("src", specifier.slice(2) + ".ts")).href, shortCircuit: true };
  return next(specifier, context);
}});
const { startDepartureXfirFlow, STATO_FIRMABILE, STATO_PARTITO, SIGN_ALGO_ECDSA_SHA256 } = await import("../src/lib/rentriXfirPartenza.ts");
const { azzeraCodaRentri, inviaOperazioneRentriCustom } = await import("../src/lib/rentriVpsApi.ts");
const ok = (data, extra = {}) => ({ success: true, status: 200, sent_to_bridge: true, data, ...extra });
const firmaBase = () => [
  ok({ stato: STATO_FIRMABILE }),
  ok({ credentials_ids: ["TESTDEV01"], credentials_infos: [{ credentials_id: "TESTDEV01", description: "Test" }], only_valid: true }),
  ok({ cert: { status: "Valid", certificates: ["PUBLIC-CERTIFICATE-TEST"], valid_from: new Date(Date.now() - 86400000).toISOString(), valid_to: new Date(Date.now() + 86400000).toISOString() }, key: { status: "Enabled", algo: [SIGN_ALGO_ECDSA_SHA256] }, description: "Test" }),
  ok({ digest_to_sign: "DIGEST-TEST", token: "TOKEN-TEST" }),
  ok({ handle: "HANDLE-TEST", sad: "SAD-TEST", expires_in: 120 }),
];
const completa = () => [
  ok({ handle: "HANDLE-TEST", expires_in: 60, sad: "SAD-TEST" }), ok({ signatures: ["SIGNATURE-TEST"] }),
  ok({ transazione_id: "TEST-TX" }, { status: 202 }),
  ok({ errore: false }), ok({ stato: STATO_PARTITO }),
];
function reset(items = []) { azzeraCodaRentri(); responses = [...items]; calls = []; stored = []; }
const opts = { cliente: "multyproget", numeroFir: "FIR TEST", attendiConfermaMobile: async () => true };
test("partenza completa: una richiesta per passaggio, conferma umana, letture fresche, log senza segreti", async () => {
  reset([...firmaBase(), ...completa()]);
  let conferme = 0;
  const r = await startDepartureXfirFlow({ ...opts, attendiConfermaMobile: async () => {
    conferme++; assert.equal(calls.length, 5); return true;
  }});
  assert.equal(r.ok, true);
  assert.equal(conferme, 1);
  assert.equal(calls.length, 10);
  assert.equal(new Set(calls.map(c => c.rentri_method + c.rentri_path)).size, 9); // detail before AND after confirmed changes
  assert(calls.filter(c => c.rentri_method === "GET").every(c => c.fresco === true));
  assert.equal(responses.length, 0);
  const history = JSON.stringify(stored);
  for (const secret of ["SAD-TEST", "TOKEN-TEST", "HANDLE-TEST", "DIGEST-TEST", "SIGNATURE-TEST"]) assert(!history.includes(secret), secret);
});
for (const state of ["pending", "not_authorized", "unconfirmed", "denied", "expired", "unknown", "confirming"]) {
  test("stato mobile " + state + " non firma e non riprova", async () => {
    reset([...firmaBase(), ok({ status: state, sad: "SAD-TEST" })]);
    const r = await startDepartureXfirFlow(opts);
    assert.equal(r.ok, false);
    assert.equal(calls.length, 6);
    assert(!calls.some(c => c.rentri_path.includes("sign-hash")));
  });
}
test("annullamento dopo notifica: zero richieste ulteriori", async () => {
  reset(firmaBase());
  const r = await startDepartureXfirFlow({ ...opts, attendiConfermaMobile: async () => false });
  assert.equal(r.ok, false); assert.equal(calls.length, 5);
});
test("nessun callback di conferma: zero richieste", async () => {
  reset();
  const r = await startDepartureXfirFlow({ ...opts, attendiConfermaMobile: undefined });
  assert.equal(r.ok, false); assert.equal(calls.length, 0);
});
for (const extra of [{ da_cache: true, sent_to_bridge: false }, { duplicato: true }, { gate_esito_non_registrato: true }, { esito_incerto: true }, { success: false, status: 423 }]) {
  test("prova mobile non valida " + JSON.stringify(extra), async () => {
    reset([...firmaBase(), ok({ status: "confirmed", sad: "SAD-TEST" }, extra)]);
    assert.equal((await startDepartureXfirFlow(opts)).ok, false);
    assert.equal(calls.length, 6);
  });
}
test("credenziale richiesta assente: nessun fallback automatico alla prima", async () => {
  reset(firmaBase().slice(0, 2));
  assert.equal((await startDepartureXfirFlow({ ...opts, credentialsId: "OLD-DEVICE" })).ok, false);
  assert.equal(calls.length, 2);
});
test("più dispositivi: selezione esplicita, nessun invio in caso di annullamento", async () => {
  reset([firmaBase()[0], ok({ credentials_ids: ["TESTDEV01", "TESTDEV02"] })]);
  assert.equal((await startDepartureXfirFlow({ ...opts, scegliCredenziale: async () => null })).ok, false);
  assert.equal(calls.length, 2);
});
test("sessione parallela dallo stesso browser bloccata", async () => {
  reset([...firmaBase(), ...completa()]);
  let resume;
  let pronto;
  const attesa = new Promise(r => { pronto = r; });
  const first = startDepartureXfirFlow({ ...opts, attendiConfermaMobile: () => new Promise(r => { resume = r; pronto(); }) });
  await attesa;
  assert.equal((await startDepartureXfirFlow({ ...opts, cliente: "multy" })).ok, false);
  assert.equal(calls.length, 5);
  resume(true);
  assert.equal((await first).ok, true);
});
test("transazione non conclusa: nessun polling/reinvio", async () => {
  reset([...firmaBase(), ...completa().slice(0, 3), ok({}, { status: 202 })]);
  assert.equal((await startDepartureXfirFlow(opts)).ok, false);
  assert.equal(calls.length, 9);
});
test("stato finale cached: non dichiara il FIR partito", async () => {
  reset([...firmaBase(), ...completa().slice(0, 4), ok({ stato: STATO_PARTITO }, { da_cache: true, sent_to_bridge: false })]);
  assert.equal((await startDepartureXfirFlow(opts)).ok, false);
  assert.equal(calls.length, 10);
});
for (const status of [423, 429, 502, 503, 504]) {
  test("GET custom HTTP " + status + " — una sola invocazione", async () => {
    reset([{ success: false, sent_to_bridge: true, status }]);
    const r = await inviaOperazioneRentriCustom("multyproget", "GET", "/formulari/v1.0/TEST", null);
    assert.equal(r.success, false);
    assert.equal(calls.length, 1);
  });
}
test("FIR già partito: una sola lettura fresca, zero POST", async () => {
  reset([ok({ stato: STATO_PARTITO })]);
  assert.equal((await startDepartureXfirFlow(opts)).ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].rentri_method, "GET");
});

test("authorize-check 202 è pendente anche con SAD: nessun sign-hash", async () => {
  reset([...firmaBase(), ok({ handle: "HANDLE-TEST", sad: "SAD-TEST" }, { status: 202 })]);
  assert.equal((await startDepartureXfirFlow(opts)).ok, false);
  assert.equal(calls.length, 6);
});
for (const check of [{ handle: "HANDLE-DIVERSO", sad: "SAD-TEST" }, { handle: "HANDLE-TEST" }, { sad: "SAD-TEST", expires_in: 0 }]) {
  test("authorize-check 200 con dati incoerenti: " + JSON.stringify(check), async () => {
    reset([...firmaBase(), ok(check)]);
    assert.equal((await startDepartureXfirFlow(opts)).ok, false);
    assert.equal(calls.length, 6);
  });
}
for (const stato of ["Expired", "Revoked", "Suspended"]) {
  test("certificato di firma " + stato + ": stop prima dell'hash", async () => {
    const base = firmaBase().slice(0, 3);
    base[2].data.cert.status = stato;
    reset(base);
    assert.equal((await startDepartureXfirFlow(opts)).ok, false);
    assert.equal(calls.length, 3);
  });
}
test("certificato fuori validità temporale: stop prima dell'hash", async () => {
  const base = firmaBase().slice(0, 3);
  base[2].data.cert.valid_to = new Date(Date.now() - 1000).toISOString();
  reset(base);
  assert.equal((await startDepartureXfirFlow(opts)).ok, false);
  assert.equal(calls.length, 3);
});
test("chiave disabilitata: stop prima dell'hash", async () => {
  const base = firmaBase().slice(0, 3);
  base[2].data.key.status = "Disabled";
  reset(base);
  assert.equal((await startDepartureXfirFlow(opts)).ok, false);
  assert.equal(calls.length, 3);
});

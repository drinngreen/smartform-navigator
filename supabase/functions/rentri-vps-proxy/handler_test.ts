import { assertEquals, assert } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  handleRentriProxy, buildUpstreamBody, resolveRoute, configKey,
  errorCodeForStatus, sanitizeMessage, extractMsg,
} from "./handler.ts";
import { creaGate, type RentriGate } from "./gate.ts";

// Gate di prova sempre aperto: qui si verifica il comportamento del proxy verso il bridge.
// Le regole vere del gate (SQL della migrazione) sono provate in src/__tests__/regression/rentriGate.test.ts.
const GATE_APERTO: RentriGate = {
  entra: () => Promise.resolve({ esito: "ok", lease: "00000000-0000-0000-0000-000000000001", attendi_ms: 0 }),
  esce: () => Promise.resolve(true),
};
const gateCon = (esito: string): RentriGate => ({
  entra: () => Promise.resolve({ esito, origine: "rentri_423" }),
  esce: () => Promise.resolve(true),
});
const OK = () => Promise.resolve(true);

const BRIDGE = "https://bridge.test";
const KEY = "test-bridge-key";

function makeReq(body: unknown) {
  return new Request("http://localhost/rentri-vps-proxy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

interface Captured { url: string; init: RequestInit; body: Record<string, unknown> }

function mockFetch(responder: (c: Captured) => Response | Promise<Response>) {
  const calls: Captured[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    // Internal audit/cooldown traffic is not a bridge call; never use live data in tests.
    if (String(url).includes("/rest/v1/")) return new Response("[]", { status: 200 });
    const captured: Captured = {
      url: String(url),
      init: init ?? {},
      body: JSON.parse(String(init?.body ?? "{}")),
    };
    calls.push(captured);
    return await responder(captured);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const GET_BLOCCHI = {
  cliente: "multyproget",
  rentri_method: "GET",
  rentri_path: "/vidimazione-formulari/v1.0?identificativo=12347770013",
  payload: null,
};

Deno.test("multyproget è alias configurativo di multy ma resta cliente=multyproget nel body", async () => {
  assertEquals(configKey("multyproget"), "multy");

  const { impl, calls } = mockFetch(() =>
    new Response(JSON.stringify({ blocchi: [] }), { status: 200 })
  );

  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY,
  });
  await res.text();

  assertEquals(calls.length, 1);
  const sent = calls[0].body;
  assertEquals(sent.cliente, "multyproget");
  assertEquals(sent.rentri_method, "GET");
  assertEquals(sent.rentri_path, "/vidimazione-formulari/v1.0?identificativo=12347770013");
  // il valore proviene esclusivamente dalla config `multy`
  assertEquals(sent.num_iscr_sito, "OP2501XMQ021914-TO0001");
  assert(sent.num_iscr_sito !== "");

  // registro e blocchi risolti dalla config multy
  assertEquals(
    resolveRoute("REGISTRO", "multyproget", { registro_id: "RQEL39R7NS0" }).path,
    "/dati-registri/v1.0/operatore/RQEL39R7NS0/movimenti",
  );
  assertEquals(
    buildUpstreamBody("multyproget", "VIDIMAZIONE", {}, resolveRoute("VIDIMAZIONE", "multyproget", {}))
      .codice_blocco,
    "ZRZXR",
  );
});

Deno.test("risposta bridge 200 propagata come successo", async () => {
  const { impl } = mockFetch(() =>
    new Response(JSON.stringify({ blocchi: [{ codice_blocco: "ZRZXR" }] }), { status: 200 })
  );
  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY,
  });
  const body = await res.json();
  assertEquals(res.status, 200);
  assertEquals(body.success, true);
  assertEquals(body.status, 200);
});

Deno.test("risposta bridge 500 propagata come HTTP 500 (non 200)", async () => {
  const { impl, calls } = mockFetch(() =>
    new Response(JSON.stringify({ error: "Errore del bridge RENTRI" }), { status: 500 })
  );
  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY,
  });
  const body = await res.json();
  assertEquals(res.status, 500);
  assertEquals(body.success, false);
  assertEquals(body.status, 500);
  assertEquals(calls.length, 1); // nessun retry
});

Deno.test("risposta bridge 4xx propagata con lo stesso status", async () => {
  const { impl } = mockFetch(() =>
    new Response(JSON.stringify({ message: "non autorizzato" }), { status: 401 })
  );
  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY,
  });
  const body = await res.json();
  assertEquals(res.status, 401);
  assertEquals(body.success, false);
  assertEquals(body.error, "non autorizzato");
});

Deno.test("bridge irraggiungibile → HTTP 502 con body strutturato", async () => {
  const { impl, calls } = mockFetch(() => {
    throw new TypeError("tcp connect error: Connection refused");
  });
  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY,
  });
  const body = await res.json();
  assertEquals(res.status, 502);
  assertEquals(body.success, false);
  assertEquals(body.status, 502);
  assert(typeof body.error === "string" && body.error.length > 0);
  assertEquals(calls.length, 1); // nessun retry
});

Deno.test("timeout (abort) → HTTP 502", async () => {
  const { impl } = mockFetch(() => {
    const err = new Error("The signal has been aborted");
    err.name = "AbortError";
    throw err;
  });
  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY, timeoutMs: 5,
  });
  const body = await res.json();
  assertEquals(res.status, 502);
  assertEquals(body.success, false);
});

Deno.test("bridge key assente: nessun header x-bridge-key e nessun segreto nel body", async () => {
  const { impl, calls } = mockFetch(() => new Response("{}", { status: 200 }));
  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: "",
  });
  const raw = await res.text();
  const headers = (calls[0].init.headers ?? {}) as Record<string, string>;
  assertEquals(headers["x-bridge-key"], undefined);
  assertEquals(raw.includes("bridge-key"), false);
});

Deno.test("bridge key presente: inviata come header, mai nella risposta", async () => {
  const { impl, calls } = mockFetch(() => new Response("{}", { status: 500 }));
  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY,
  });
  const raw = await res.text();
  const headers = (calls[0].init.headers ?? {}) as Record<string, string>;
  assertEquals(headers["x-bridge-key"], KEY);
  assertEquals(raw.includes(KEY), false);
  assertEquals(JSON.stringify(calls[0].body).includes(KEY), false);
});

Deno.test("route GET esplicita: nessun retry su altri candidati", async () => {
  const { impl, calls } = mockFetch(() => new Response(JSON.stringify({ error: "boom" }), { status: 500 }));
  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY,
  });
  await res.text();
  assertEquals(calls.length, 1);
  assertEquals(calls[0].body.cliente, "multyproget");
});

/* ── DRY RUN ── */

Deno.test("dry-run: nessuna fetch esterna e nessuna scrittura", async () => {
  const { impl, calls } = mockFetch(() => {
    throw new Error("La fetch non deve mai essere chiamata in dry-run");
  });
  const res = await handleRentriProxy(makeReq({ ...GET_BLOCCHI, dry_run: true }), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY,
  });
  const body = await res.json();
  assertEquals(calls.length, 0);
  assertEquals(res.status, 200);
  assertEquals(body.success, true);
  assertEquals(body.mode, "dry_run");
  assertEquals(body.sent_to_bridge, false);
});

Deno.test("dry-run: anteprima corretta di multyproget con alias configurativo multy", async () => {
  const { impl, calls } = mockFetch(() => new Response("{}", { status: 200 }));
  const res = await handleRentriProxy(makeReq({ ...GET_BLOCCHI, dry_run: true }), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY,
  });
  const body = await res.json();
  assertEquals(calls.length, 0);
  assertEquals(body.preview.cliente, "multyproget");
  assertEquals(body.preview.config_key, "multy");
  assertEquals(body.preview.rentri_method, "GET");
  assertEquals(body.preview.rentri_path, "/vidimazione-formulari/v1.0?identificativo=12347770013");
  assertEquals(body.preview.has_num_iscr_sito, true);
  assertEquals(body.preview.has_registry_id, true);
  assertEquals(body.preview.blocchi_configurati, 2);
  assertEquals(body.validation.cliente_riconosciuto, true);
  // nessun valore sensibile nell'anteprima
  assertEquals("num_iscr_sito" in body.preview, false);
  assertEquals("payload" in body.preview, false);
});

Deno.test("dry-run: dati obbligatori mancanti → 400 con validazione", async () => {
  const { impl, calls } = mockFetch(() => new Response("{}", { status: 200 }));
  const res = await handleRentriProxy(makeReq({ dry_run: true, payload: null }), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY,
  });
  const body = await res.json();
  assertEquals(calls.length, 0);
  assertEquals(res.status, 400);
  assertEquals(body.success, false);
  assertEquals(body.error_code, "BAD_REQUEST");
  assertEquals(body.validation.cliente_presente, false);
});

Deno.test("dry-run: cliente sconosciuto → 422 con errori di validazione", async () => {
  const { impl, calls } = mockFetch(() => new Response("{}", { status: 200 }));
  const res = await handleRentriProxy(
    makeReq({ cliente: "sconosciuto", tipo_operazione: "LISTA_BLOCCHI", dry_run: true }),
    { fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY },
  );
  const body = await res.json();
  assertEquals(calls.length, 0);
  assertEquals(res.status, 422);
  assertEquals(body.error_code, "INVALID_DATA");
  assertEquals(body.validation.cliente_riconosciuto, false);
});

Deno.test("dry-run: nessun segreto nell'anteprima né nei log", async () => {
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...a: unknown[]) => { logs.push(a.join(" ")); };
  try {
    const { impl } = mockFetch(() => new Response("{}", { status: 200 }));
    const res = await handleRentriProxy(makeReq({ ...GET_BLOCCHI, dry_run: true }), {
      fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY,
    });
    const raw = await res.text();
    assertEquals(raw.includes(KEY), false);
    assertEquals(logs.join("\n").includes(KEY), false);
    assert(logs.join("\n").includes("bridge_key=present"));
  } finally {
    console.log = origLog;
  }
});

Deno.test("errori sanitizzati: segreti e header rimossi dai messaggi", async () => {
  assertEquals(sanitizeMessage(`fallito con x-bridge-key: ${KEY}`, KEY).includes(KEY), false);
  assertEquals(sanitizeMessage("Authorization: Bearer abc123"), "Authorization: ***");
  assertEquals(sanitizeMessage("boom\n  at file.ts:1:1"), "boom");
  assertEquals(errorCodeForStatus(429), "RATE_LIMITED");
  assertEquals(errorCodeForStatus(503), "BRIDGE_UNAVAILABLE");
});

Deno.test("il motivo di rifiuto include tutti i campi model_state RENTRI", () => {
  assertEquals(
    extractMsg({ model_state: {
      "dati_partenza.destinatario.autorizzazione.tipo": ["sys.required"],
      "dati_partenza.rifiuto.codice_eer": ["sys.invalid"],
    } }),
    "dati_partenza.destinatario.autorizzazione.tipo: sys.required; dati_partenza.rifiuto.codice_eer: sys.invalid",
  );
});

Deno.test("errore reale del bridge: messaggio sanitizzato, nessuna chiave esposta", async () => {
  const { impl } = mockFetch(() =>
    new Response(JSON.stringify({ error: `firma fallita con x-bridge-key: ${KEY}` }), { status: 500 })
  );
  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, gate: GATE_APERTO, autentica: OK, bridgeKey: KEY,
  });
  const body = await res.json();
  assertEquals(res.status, 500);
  assertEquals(body.error_code, "BRIDGE_ERROR");
  assertEquals(String(body.error).includes(KEY), false);
});


// Le quattro prove precedenti (pausa di 15 minuti e ISSUER_SOSPESI nel codice) descrivevano il
// meccanismo sostituito dal gate nel database: la pausa a tempo non esiste più, il 423 sospende
// l'issuer finché un operatore autorizzato non lo sblocca. Le stesse garanzie sono ora provate qui
// sotto per il proxy e, contro l'SQL reale, in src/__tests__/regression/rentriGate.test.ts.

Deno.test("issuer sospeso dal gate: nessun inoltro, trasporto 200 con stato 423, nessun bypass dal corpo", async () => {
  const { impl, calls } = mockFetch(() => { throw new Error("Non deve chiamare il bridge"); });
  for (const cliente of ["multy", "multyproget"]) {
    const res = await handleRentriProxy(makeReq({ ...GET_BLOCCHI, cliente, issuerSospesi: [], stato: "attivo" }),
      { fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate: gateCon("sospeso"), autentica: OK });
    const corpo = await res.json();
    assertEquals(res.status, 200);
    assertEquals(corpo.status, 423);
    assertEquals(corpo.sent_to_bridge, false);
    assertEquals(corpo.data.sospensione_manuale, true);
    assertEquals(corpo.retry_after_ms, undefined);
  }
  assertEquals(calls.length, 0);
});

Deno.test("senza gate configurato o con gate in errore la richiesta non parte (fail closed)", async () => {
  const { impl, calls } = mockFetch(() => new Response("{}", { status: 200 }));
  // Nessuna variabile d'ambiente del database: il gate predefinito rifiuta.
  const senza = await handleRentriProxy(makeReq({ ...GET_BLOCCHI, cliente: "niyol" }),
    { fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, autentica: OK });
  const corpo = await senza.json();
  assertEquals(corpo.error_code, "GATE_NON_DISPONIBILE");
  assertEquals(corpo.sent_to_bridge, false);
  for (const esito of ["errore_gate", "occupato", "pausa", "da_verificare", "duplicato_in_corso", "sconosciuto"]) {
    const res = await handleRentriProxy(makeReq({ ...GET_BLOCCHI, cliente: "niyol" }),
      { fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate: gateCon(esito), autentica: OK });
    const c = await res.json();
    assertEquals(res.status, 200);
    assertEquals(c.success, false);
    assertEquals(c.sent_to_bridge, false);
  }
  assertEquals(calls.length, 0);
});

Deno.test("chiamante senza sessione valida: 401, nessun inoltro", async () => {
  const { impl, calls } = mockFetch(() => new Response("{}", { status: 200 }));
  const res = await handleRentriProxy(makeReq({ ...GET_BLOCCHI, cliente: "niyol" }),
    { fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate: GATE_APERTO });
  assertEquals(res.status, 401);
  await res.text();
  assertEquals(calls.length, 0);
});

Deno.test("una POST non viene mai ripetuta dopo un timeout", async () => {
  let chiamate = 0;
  const impl = ((_u: unknown, init?: RequestInit) => {
    if (String(_u).includes("/rest/v1/")) return Promise.resolve(new Response("[]", { status: 200 }));
    chiamate++;
    return new Promise<Response>((_r, reject) => {
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    });
  }) as unknown as typeof fetch;
  const res = await handleRentriProxy(makeReq({ cliente: "niyol", tipo_operazione: "FIR_EMISSIONE", payload: { numero_fir: "BPJMG 000001 AA" } }),
    { fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate: GATE_APERTO, autentica: OK, timeoutMs: 5 });
  const corpo = await res.json();
  assertEquals(res.status, 504);
  assertEquals(corpo.error_code, "ESITO_INCERTO");
  assertEquals(chiamate, 1);
});

Deno.test("attesa di uno slot: 423 o 429 sopravvenuto ferma GET e POST prima del bridge", async () => {
  for (const esito of ["sospeso", "pausa"]) {
    for (const richiesta of [GET_BLOCCHI, { cliente: "multy", tipo_operazione: "FIR_EMISSIONE", payload: { numero_fir: "BPJMG 000001 AA" } }]) {
      const { impl, calls } = mockFetch(() => new Response("{}"));
      let entrate = 0, attese = 0;
      const gate: RentriGate = {
        entra: async (p) => {
          assertEquals(p.attesaMaxMs, 0);
          entrate++;
          return entrate === 1 ? { esito: "occupato", riprova_tra_ms: 100 } : { esito, origine: "rentri_423" };
        },
        esce: async () => { throw new Error("nessuna lease acquisita"); },
      };
      const res = await handleRentriProxy(makeReq(richiesta), {
        fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate, autentica: OK,
        dormi: async () => { attese++; },
      });
      const corpo = await res.json();
      assertEquals(corpo.status, esito === "sospeso" ? 423 : 429);
      assertEquals(corpo.sent_to_bridge, false);
      assertEquals(entrate, 2);
      assertEquals(attese, 1);
      assertEquals(calls.length, 0);
    }
  }
});

Deno.test("attesa locale senza blocco: nuovo via libera immediato, un solo invio", async () => {
  const { impl, calls } = mockFetch(() => new Response('{"ok":true}', { status: 200 }));
  let entrate = 0;
  const gate: RentriGate = {
    entra: async (p) => {
      assertEquals(p.attesaMaxMs, 0);
      return ++entrate === 1 ? { esito: "occupato", riprova_tra_ms: 100 }
        : { esito: "ok", lease: "immediata", attendi_ms: 0 };
    },
    esce: async (p) => { assertEquals(p.esito, "risposta"); return true; },
  };
  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate, autentica: OK, dormi: async () => {},
  });
  assertEquals((await res.json()).success, true);
  assertEquals(entrate, 2);
  assertEquals(calls.length, 1);
});

Deno.test("una lease futura restituita per errore non autorizza mai una partenza", async () => {
  const { impl, calls } = mockFetch(() => new Response("{}"));
  let rilasci = 0;
  const gate: RentriGate = {
    entra: async () => ({ esito: "ok", lease: "futura", attendi_ms: 2000 }),
    esce: async (p) => { assertEquals(p.esito, "non_inviata"); rilasci++; return true; },
  };
  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate, autentica: OK,
    dormi: async () => { throw new Error("vietata attesa dopo la lease"); },
  });
  assertEquals((await res.json()).sent_to_bridge, false);
  assertEquals(rilasci, 1);
  assertEquals(calls.length, 0);
});

Deno.test("follower di una GET fallita: nessun secondo invio, neppure con lettura fresca", async () => {
  for (const fresco of [false, true]) {
    const { impl, calls } = mockFetch(() => new Response("{}"));
    let entrate = 0, rilasci = 0;
    const gate: RentriGate = {
      entra: async () => ++entrate === 1 ? { esito: "in_corso", riprova_tra_ms: 100 }
        : { esito: "ok", lease: "senza-cache", attendi_ms: 0 },
      esce: async (p) => { assertEquals(p.esito, "non_inviata"); rilasci++; return true; },
    };
    const res = await handleRentriProxy(makeReq({ ...GET_BLOCCHI, fresco }), {
      fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate, autentica: OK, dormi: async () => {},
    });
    assertEquals((await res.json()).sent_to_bridge, false);
    assertEquals(calls.length, 0);
    assertEquals(entrate, fresco ? 1 : 2);
    assertEquals(rilasci, fresco ? 0 : 1);
  }
});

Deno.test("429 incapsulato in HTTP 200: pausa registrata, nessuna risposta in cache", async () => {
  const { impl, calls } = mockFetch(() => new Response('{"status":429,"error":"Too many requests"}', { status: 200 }));
  const gate: RentriGate = {
    entra: GATE_APERTO.entra,
    esce: async (p) => { assertEquals(p.httpStatus, 429); assertEquals(p.ttlMs, 0); return true; },
  };
  const res = await handleRentriProxy(makeReq(GET_BLOCCHI), {
    fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate, autentica: OK,
  });
  const corpo = await res.json();
  assertEquals(res.status, 429);
  assertEquals(corpo.success, false);
  assertEquals(calls.length, 1);
});

Deno.test("LOTTO fallito: non ripetere una GET con alias dello stesso issuer", async () => {
  const { impl, calls } = mockFetch(() => new Response('{"error":"bridge"}', { status: 500 }));
  const res = await handleRentriProxy(makeReq({ cliente: "multyproget", tipo_operazione: "LOTTO", payload: { progressivo: 1 } }), {
    fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate: GATE_APERTO, autentica: OK,
  });
  assertEquals(res.status, 500);
  await res.text();
  assertEquals(calls.length, 1);
});

Deno.test("uscita del gate: una risposta RPC non confermata non viene considerata riuscita", async () => {
  let tentativi = 0;
  const gate = creaGate(async () => { tentativi++; return { esito: "sconosciuto" }; }, async () => {});
  assertEquals(await gate.esce({
    lease: "x", issuer: "test", metodo: "GET", chiave: "k", esito: "risposta", httpStatus: 423,
  }), false);
  assertEquals(tentativi, 3);
});

Deno.test("uscita del gate non confermata: niente fallback e ricevuta 202 non persa", async () => {
  const gate: RentriGate = { entra: GATE_APERTO.entra, esce: async () => false };
  const lettura = mockFetch(() => new Response('{"error":"non trovato"}', { status: 404 }));
  const r = await handleRentriProxy(makeReq({ cliente: "niyol", tipo_operazione: "TRANSAZIONE_FIR", payload: { transazione_id: "TX" } }), {
    fetchImpl: lettura.impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate, autentica: OK,
  });
  assertEquals(r.status, 404);
  await r.text();
  assertEquals(lettura.calls.length, 1);
  const scrittura = mockFetch(() => new Response('{"transazione_id":"TX"}', { status: 202 }));
  const res = await handleRentriProxy(makeReq({ cliente: "niyol", tipo_operazione: "FIR_EMISSIONE", payload: { numero_fir: "BPJMG 000001 AA" } }), {
    fetchImpl: scrittura.impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate, autentica: OK,
  });
  const corpo = await res.json();
  assertEquals(res.status, 202);
  assertEquals(corpo.success, true);
  assertEquals(corpo.data.transazione_id, "TX");
  assertEquals(corpo.gate_esito_non_registrato, true);
  assertEquals(scrittura.calls.length, 1);
});

Deno.test("100 chiamate concorrenti: dopo il primo 423 nessuna richiesta accodata raggiunge il bridge", async () => {
  let stato = "libero";
  let sbloccaAttesa!: () => void;
  const stop = new Promise<void>((resolve) => { sbloccaAttesa = resolve; });
  const { impl, calls } = mockFetch(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    return new Response('{"error":"sys.issuerIsBanned"}', { status: 423 });
  });
  const gate: RentriGate = {
    entra: async (p) => {
      assertEquals(p.attesaMaxMs, 0);
      if (stato === "sospeso") return { esito: "sospeso", origine: "rentri_423" };
      if (stato === "in_volo") return { esito: "occupato", riprova_tra_ms: 100 };
      stato = "in_volo";
      return { esito: "ok", lease: "unica", attendi_ms: 0 };
    },
    esce: async (p) => {
      assertEquals(p.httpStatus, 423);
      stato = "sospeso";
      sbloccaAttesa();
      return true;
    },
  };
  const esiti = await Promise.all(Array.from({ length: 100 }, (_, i) =>
    handleRentriProxy(makeReq({ ...GET_BLOCCHI, rentri_path: `/formulari/v1.0/TEST${i}` }), {
      fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate, autentica: OK, dormi: async () => { await stop; },
    }).then((res) => res.json())));
  assertEquals(calls.length, 1);
  assertEquals(esiti.filter((r) => r.sent_to_bridge === true).length, 1);
  assertEquals(esiti.filter((r) => r.status === 423 && r.sent_to_bridge === false).length, 99);
});


Deno.test("firma remota: SAD e handle mai nelle tracce, cache o ricevute gate", async () => {
  const segreto = "SAD-DI-TEST-NON-REALE";
  const handle = "HANDLE-DI-TEST";
  const { impl, calls } = mockFetch(() => new Response(JSON.stringify({ sad: segreto, status: "confirmed" }), { status: 200 }));
  const tracce: unknown[] = [];
  const gate: RentriGate = {
    entra: async (p) => {
      assertEquals(p.fresco, true);
      assert(!p.path.includes(handle));
      return { esito: "ok", lease: "firma", attendi_ms: 0 };
    },
    esce: async (p) => {
      assertEquals(p.risposta, null);
      assertEquals(p.ttlMs, 0);
      assert(!JSON.stringify(p).includes(segreto));
      return true;
    },
  };
  const res = await handleRentriProxy(makeReq({ ...GET_BLOCCHI,
    rentri_path: "/ca-rentri/v1.0/credentials/authorize-check/" + handle,
  }), { fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate, autentica: OK, traccia: async (r) => { tracce.push(r); } });
  assertEquals(calls.length, 1);
  assertEquals((await res.json()).data.sad, segreto);
  assertEquals(tracce.length, 1);
  assert(!JSON.stringify(tracce).includes(segreto));
  assert(!JSON.stringify(tracce).includes(handle));
});

Deno.test("firma remota POST: nessuna ricevuta duplicata con vecchio SAD", async () => {
  const { impl, calls } = mockFetch(() => new Response("{}", { status: 200 }));
  const gate: RentriGate = {
    entra: async () => ({ esito: "duplicato_riuscito", risposta: { sad: "SAD-VECCHIO" }, http_status: 200 }),
    esce: async () => true,
  };
  const res = await handleRentriProxy(makeReq({ ...GET_BLOCCHI, rentri_method: "POST",
    rentri_path: "/ca-rentri/v1.0/credentials/authorize", payload: { hashes: ["test"] },
  }), { fetchImpl: impl, bridgeUrl: BRIDGE, bridgeKey: KEY, gate, autentica: OK });
  const result = await res.json();
  assertEquals(calls.length, 0);
  assertEquals(result.duplicato, true);
  assertEquals(result.data, null);
});

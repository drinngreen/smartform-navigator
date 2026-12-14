/** Pure checks: only official detail with destination signature is a stock event. */
export const norm = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const chiuso = (v: unknown) => /^(Accettato|AccettatoParzialmente|ParzialmenteAccettato|Chiuso|Concluso|Completato)$/i.test(String(v ?? ''));
export function valutaChiusura(raw: Record<string, any>, numero: string) {
 const p = raw?.dati_partenza; const a = raw?.dati_accettazione;
 if (!p || norm(p.numero_fir ?? raw.numero_fir) !== norm(numero)) throw new Error('Dettaglio RENTRI non corrispondente al formulario');
 const dest = p.destinatario; const prod = p.produttore;
 if (!chiuso(raw.stato_formulario) || !a?.dati_firma?.data_firma || !norm(a.dati_firma.identificativo_firmatario))
  return { stato: 'attesa', motivo: 'In attesa della chiusura firmata dal destinatario sul RENTRI' };
 const carico = norm(dest?.codice_fiscale) === '12347770013';
 if (!carico && norm(prod?.codice_fiscale) !== '12347770013') return { stato: 'escluso', motivo: 'Multy non è produttore né destinatario' };
 const em = String(p.data_emissione ?? '').slice(0,10); const ar = String(a.data_ora_arrivo ?? '').slice(0,10);
 if (!em || !ar || em <= '2026-09-21' || ar <= '2026-09-21') return { stato: 'escluso', motivo: 'Date protette: fino al 21/09/2026 compreso' };
 const q = a.quantita_accettata; const um = String(q?.unita_misura ?? '').toLowerCase();
 if (!['kg','t','ton','tonnellate'].includes(um) || !Number.isFinite(Number(q?.valore)) || !(Number(q?.valore)>0)) throw new Error('Kg accettati non validi');
 if (ar < em || !/^\d{6}$/.test(String(p.rifiuto?.codice_eer ?? '').replace(/\D/g,''))) throw new Error('Date o CER RENTRI contraddittori');
 const luogo = carico ? dest?.indirizzo : prod?.luogo_produzione ?? prod?.indirizzo;
 if (!luogo || !luogo.citta?.comune_id || !luogo.indirizzo) throw new Error('Luogo effettivo non verificabile');
 const piscina = luogo.citta.comune_id === '001195' && /rivarossa/i.test(luogo.indirizzo);
 if (carico && (!piscina || (dest.num_iscr_sito && dest.num_iscr_sito !== 'OP2501XMQ021914-TO0001'))) return { stato: 'escluso', motivo: 'Destinazione Multy diversa dall’impianto di Piscina' };
 return { stato: 'pronto', carico, data: ar, incide: piscina, kg: Number(q.valore)*(um==='kg'?1:1000) };
}
export function elenco(data: unknown): Record<string, any>[] {
 if (Array.isArray(data)) return data;
 if (data && typeof data === 'object') for (const k of ['formulari','items','elenco','content','risultati','data','value']) {
  const found = elenco((data as any)[k]); if (found.length) return found;
 }
 return [];
}

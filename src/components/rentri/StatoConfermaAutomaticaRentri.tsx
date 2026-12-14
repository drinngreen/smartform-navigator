import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Button } from "@/components/ui/button";

/** Read-only monitoring; only the explicit refresh invokes the signed-closure reconciler. */
export function StatoConfermaAutomaticaRentri() {
 const qc = useQueryClient();
 const {data,error} = useQuery({queryKey:["rentri-conferma-automatica-esiti"],refetchInterval:60_000,queryFn:async()=>{
  const conteggio=async(stato:string)=>{const {count,error}=await supabase.from("rentri_fir_auto_sync").select("numero_fir",{count:"exact",head:true}).eq("stato",stato);if(error)throw error;return count??0;};
  const [registrati,attesa,errori]=await Promise.all([conteggio("registrato"),conteggio("attesa"),conteggio("errore")]);
  const {data:problemi,error}=await supabase.from("rentri_fir_auto_sync").select("numero_fir,motivo").eq("stato","errore").order("controllato_il",{ascending:false}).order("numero_fir").limit(5);if(error)throw error;
  return {registrati,attesa,errori,problemi};
 }});
 const aggiorna=useMutation({mutationFn:async()=>{const {data,error}=await supabase.functions.invoke("rentri-fir-auto",{body:{scan:true}});if(error||!data?.success)throw new Error(data?.error||"Lettura RENTRI non riuscita");return data;},onSuccess:async()=>{await qc.invalidateQueries({queryKey:["rentri-conferma-automatica-esiti"]});await Promise.all(["giacenze-movimenti-live","vista-veloce-pesi-registro","dev-registro-generale"].map(key=>qc.invalidateQueries({queryKey:[key]})));}});
 return <section aria-label="Conferma automatica formulari RENTRI" className="mb-4 rounded-lg border bg-card p-4 space-y-2">
  <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Conferma automatica formulari RENTRI</h2><Button variant="outline" size="sm" disabled={aggiorna.isPending} onClick={()=>aggiorna.mutate()}>{aggiorna.isPending?"Controllo in corso…":"Controlla ora RENTRI"}</Button></div>
  <p className="text-sm">I formulari chiusi e firmati dal destinatario si confermano senza il vostro intervento. Controllo ogni ora, anche con l’app chiusa. Il 21 settembre compreso resta protetto.</p>
  {data&&<p className="text-sm" role="status">{data.registrati} verificati nel registro · {data.attesa} in attesa · {data.errori} da verificare</p>}
  {(error||aggiorna.error)&&<p role="alert">{aggiorna.error?.message||"Esiti automatici non disponibili"}</p>}
  {(data?.problemi??[]).map(r=><p key={r.numero_fir} className="text-sm text-destructive"><strong>{r.numero_fir}</strong>: {r.motivo}</p>)}
 </section>;
}

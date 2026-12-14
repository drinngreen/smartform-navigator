import {expect,it,vi} from 'vitest';
import {leggiPagineComplete} from './leggiPagineComplete';
it('non tronca le giacenze quando la pagina è più corta del limite richiesto',async()=>{
 const read=vi.fn().mockResolvedValueOnce({data:[1,2],error:null}).mockResolvedValueOnce({data:[3],error:null}).mockResolvedValueOnce({data:[],error:null});
 expect(await leggiPagineComplete(read)).toEqual([1,2,3]);expect(read.mock.calls).toEqual([[0,499],[2,501],[3,502]]);
});
it('non restituisce giacenze parziali in caso di errore',async()=>{
 const read=vi.fn().mockResolvedValueOnce({data:[1],error:null}).mockResolvedValueOnce({data:null,error:new Error('Lettura fallita')});
 await expect(leggiPagineComplete(read)).rejects.toThrow('Lettura fallita');
});

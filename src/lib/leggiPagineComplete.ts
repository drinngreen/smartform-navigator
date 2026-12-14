/** Short pages are not EOF: the platform cap can be lower than the requested page size. */
export async function leggiPagineComplete<T>(leggi: (da: number, a: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
 const out:T[]=[];
 for(let offset=0;;){const {data,error}=await leggi(offset,offset+499);if(error)throw error;if(!data?.length)return out;out.push(...data);offset+=data.length;}
}

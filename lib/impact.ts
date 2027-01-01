import {fuels,unitRatio,type Row} from "./ledger";
import {applicable} from "./rates";
import type {PoolClient} from "pg";
export function changedSources(part:Row["data"], jobs:Row[]){
 const seen=new Set<string>(),changed=new Set<string>();
 function visit(id?:string){
 if(!id||seen.has(id))return;
 seen.add(id);
 const source=jobs.find(r=>r.id===id);
 if(!source||jobs.some(r=>r.data.previous===id&&r.stage==="Released"))changed.add(id);
 if(source)for(const s of fuels(source.data))if(s.fuel===part.fuel&&unitRatio(s.unit,part.unit)!==undefined)visit(s.reused);
 }
 visit(part.reused);return [...changed];
}
export async function impacts(db:PoolClient,row:Row,jobs:Row[]){
 if(row.stage==="Released")return [];
 const result=[];
 for(const [index,p] of fuels(row.data).entries()){
 const changed=changedSources(p,jobs);
 const rate=p.factorId?await applicable(db,p.start,p.fuel!,p.unit!):undefined;
 const updated=rate&&(rate.id!==p.factorId||Number(rate.kg)!==Number(p.factor))?rate:undefined;
 if(changed.length||updated)result.push({index,changed,updated,description:(p.fuel||"Diesel")+" · "+[changed.length?"Reused evidence was superseded. Replace this stream’s statements.":"",updated?"Factor changed from "+p.factor+" to "+updated.kg+" kg CO₂e per "+p.unit:""].filter(Boolean).join(" ")});
 }
 return result;
}

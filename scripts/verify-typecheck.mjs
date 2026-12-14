import { readFileSync, statSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
let log='';try{log=readFileSync('/tmp/observability/build-errors.log','utf8');}catch{}
const entries=[...log.matchAll(/=== build ([^\n]+) ===\n([\s\S]*?)(?=\n=== build |$)/g)];
const latest=entries.at(-1);
let newest=0;
const changed=[...execFileSync('git',['diff','HEAD','--name-only'],{encoding:'utf8'}).trim().split('\n'),...execFileSync('git',['ls-files','--others','--exclude-standard'],{encoding:'utf8'}).trim().split('\n')].filter(f=>/^(src\/|.*tsconfig|vite.config)/.test(f));
for(const f of changed){try{newest=Math.max(newest,statSync(f).mtimeMs);}catch{}}
if(latest&&Date.parse(latest[1])>=newest&&!/timed out|timeout|unchecked/i.test(latest[2])){
 console.log(latest[0].trim());process.exit(/build OK/.test(latest[2])?0:1);
}
const r=spawnSync('oj',['typecheck','-b','--noEmit'],{stdio:'inherit'});process.exit(r.status??1);

import {existsSync} from 'node:fs';
import {modelConfig} from '../src/model-client.mjs';
import {LOG_ROOT} from '../src/power.mjs';
import {BNET,HDT_UPDATE} from '../src/reconnect.mjs';
const c=modelConfig();
const checks=[{name:'Node.js >= 22',ok:Number(process.versions.node.split('.')[0])>=22},
  {name:'Model backend',ok:!!c.model&&!!c.baseURL,provider:c.provider,model:c.model},
  {name:'Hearthstone logs',ok:existsSync(LOG_ROOT),path:LOG_ROOT},
  {name:'Battle.net',ok:existsSync(BNET),path:BNET},
  {name:'HDT',ok:existsSync(HDT_UPDATE),path:HDT_UPDATE}];
console.log(JSON.stringify({checks,readyForGame:checks.every(c=>c.ok),note:'Read-only checks; no game launched and no mouse input sent.'},null,2));
if(checks.some(c=>!c.ok))process.exitCode=1;

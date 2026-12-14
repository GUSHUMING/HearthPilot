import {modelConfig} from '../src/model-client.mjs';
import {networkModels,automaticModels,candidateModels,networkPath,pendingNetworkRequest} from '../vm/batch-driver.mjs';
import {access} from 'node:fs/promises';
const exchange=process.env.LUSHI_EXCHANGE;
const pending=exchange&&await pendingNetworkRequest(exchange);
const strategy=pending||['auto','selfplay','candidate'].includes(process.env.LUSHI_BATCH_DRIVER);
if(strategy){
  const driver=process.env.LUSHI_BATCH_DRIVER;
  const models=driver==='candidate'?candidateModels:driver==='auto'?automaticModels:networkModels;
  const weights=await Promise.all(Object.values(models).map(model=>access(networkPath(model)).then(()=>true,()=>false)));
  if(weights.some(Boolean)){
    console.log('策略网络已就绪，DeepSeek 按需调用。');
    process.exit(0);
  }
}
const c=modelConfig();
if(c.provider==='ollama'){
  // Cold loading is outside the per-move deadline. No game or mouse is involved.
  console.log('正在加载本地模型，随后测试决策耗时。');
  const url=new URL(c.baseURL);url.pathname='/api/generate';
  const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({model:c.model,stream:false,keep_alive:'30m'}),signal:AbortSignal.timeout(120000)});
  if(!response.ok)throw Error(`本地模型加载失败（HTTP ${response.status}）`);
  await response.json();
}
await import('../src/smoke.mjs');

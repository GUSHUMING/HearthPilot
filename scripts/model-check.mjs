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
    console.log('策略网络已就绪，外部 API 按需调用。');
    process.exit(0);
  }
}
modelConfig();
await import('../src/smoke.mjs');

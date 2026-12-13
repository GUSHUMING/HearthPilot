import {rename,rm,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {installedOllamaPort,modelSettingsReader,pendingModelFile} from '../launcher/model-settings.mjs';
import {forwardModelRequest} from '../vm/model-relay.mjs';
import {askChat,deepSeekRelayTimeout,DEEPSEEK_RELAY_LIMIT_MS,isDeepSeek,LOCAL_MODEL,modelConfig} from '../src/model-client.mjs';

export async function verifyPendingModel(pending,fetchImpl=fetch){
  const selected=await modelSettingsReader(pending,{allowDefault:false})();
  if(selected.provider==='ollama')selected.ollamaPort=await installedOllamaPort(selected.model,fetchImpl);
  const remainingMs=isDeepSeek(selected.provider,selected.model)?deepSeekRelayTimeout(null,DEEPSEEK_RELAY_LIMIT_MS):undefined;
  const call=async(path,body,signal=new AbortController().signal)=>{
    const {status,data}=await forwardModelRequest({path,body,remainingMs},fetchImpl,signal,()=>selected);
    if(status===404)throw Error('服务找不到所选模型或接口（HTTP 404），请核对模型 ID 和 API 地址。');
    if(status===504)throw Error('模型请求超时（HTTP 504），请检查服务响应速度。');
    if(status!==200)throw Error(data.error+' (HTTP '+status+')');
    return data;
  };
  if(selected.provider==='ollama'){
    await call('/api/generate',{model:LOCAL_MODEL,stream:false,keep_alive:'2m'});
  }
  const config=modelConfig({LLM_PROVIDER:'ollama',LLM_MAX_OUTPUT_TOKENS:'64'});
  await askChat({}, {check:{type:'choice',instructions:'Choose A. Return JSON only.',criteria:{A:'Preferred.',B:'Alternative.'}}},
    config,{...(remainingMs?{decisionBudget:()=>({think:false,timeoutMs:remainingMs})}:{}),
      fetchImpl:async(url,opts)=>Response.json(await call(url.pathname,JSON.parse(opts.body),opts.signal))});
  if(selected.provider==='ollama'){
    const tmp=pending+'.tmp';
    try{
      await writeFile(tmp,JSON.stringify({provider:'ollama',model:selected.model,ollamaPort:selected.ollamaPort}));
      await rename(tmp,pending);
    }finally{await rm(tmp,{force:true})}
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    await verifyPendingModel(pendingModelFile(process.argv[2]));
    console.log('模型已通过沙盒决策格式测试。');
  }catch(e){console.error('模型连接测试失败。'+e.message);process.exitCode=1}
}

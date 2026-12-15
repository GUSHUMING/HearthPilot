import {pathToFileURL} from 'node:url';
import {activateModel,modelSettingsReader,pendingModelFile} from '../launcher/model-settings.mjs';
import {askChat,modelConfig} from '../src/model-client.mjs';

export async function verifyPendingModel(pending,fetchImpl=fetch){
  const selected=await modelSettingsReader(pending,{allowDefault:false})();
  const config=modelConfig({LLM_PROVIDER:'openai',LLM_MODEL:selected.model,LLM_API_KEY:selected.apiKey,
    LLM_BASE_URL:selected.url.slice(0,-'/chat/completions'.length),LLM_TIMEOUT_MS:'12000',LLM_JSON_MODE:'none'});
  await askChat({}, {check:{type:'choice',instructions:'Choose A. Return JSON only.',criteria:{A:'Preferred.',B:'Alternative.'}}},
    config,{fetchImpl:(url,opts)=>fetchImpl(url.href,opts)});
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    await verifyPendingModel(pendingModelFile(process.argv[2]));
    if(process.argv.includes('--activate'))await activateModel(process.argv[2]);
    console.log('外部 API 已通过决策格式测试。');
  }catch(e){console.error('模型连接测试失败。'+e.message);process.exitCode=1}
}

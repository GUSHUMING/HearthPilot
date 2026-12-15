import {candidateModels,networkModels,decisionDriver} from '../vm/batch-driver.mjs';
import {modelSettingsReader} from '../launcher/model-settings.mjs';

// The launcher runs on the same desktop as the client. Never inherit a VM
// exchange, a previous deck binding, or an implicit language fallback.
export async function configureForeground(env,readSettings=modelSettingsReader()){
  const driver=decisionDriver(env.LUSHI_BATCH_DRIVER),profile=env.JEV_DECK;
  if(!driver||!Object.hasOwn(candidateModels,profile))throw Error('请选择支持的套牌与策略。');
  if(driver==='selfplay'&&!Object.hasOwn(networkModels,profile))throw Error('该套牌暂无正式网络，请选候选网络。');
  if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(env.LUSHI_FOREGROUND_ID))throw Error('前台批次编号无效。');
  for(const key of Object.keys(env)){
    if(/^LLM_/i.test(key)||/^(LUSHI_(EXCHANGE|GAME_DECK|GUEST_KIND|MODEL_RELAY)|JEV_NET_MODEL)$/i.test(key))delete env[key];
  }
  const offline=driver==='selfplay'||driver==='candidate';
  Object.assign(env,{JEV_OFFLINE:offline?'1':'0',JEV_CAPTURE_ROUTINE:'0',JEV_ENABLE_UPSTREAM_VPN:'0',JEV_FOLLOW_NET:'0',JEV_NET_ADVICE:'0'});
  if(!offline){
    const selected=await readSettings();
    if(selected?.provider!=='openai')throw Error('请先验证外部 API，或选择纯策略网络。');
    // Pass no key through the environment inherited by input workers.
    Object.assign(env,{LLM_PROVIDER:'openai',LLM_MODEL:selected.model,LLM_BASE_URL:selected.url.slice(0,-'/chat/completions'.length),LLM_JSON_MODE:'none',LLM_TIMEOUT_MS:/deepseek/i.test(selected.model)?'30000':'12000'});
  }
  return 'runtime/stop-'+env.LUSHI_FOREGROUND_ID;
}

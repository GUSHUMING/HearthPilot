import {askChat,chatEndpoint,modelConfig,singleChoiceAnswer} from './model-client.mjs';
import {deckFor} from './deck.mjs';
let readForeground;
export const MODEL=process.env.LLM_MODEL;
export async function ask(state, questions, options={}) {
  const single=singleChoiceAnswer(questions);
  if(single)return single;
  // Resolve at request time: bridge.mjs loads .env.local after its static imports.
  const config=modelConfig(process.env,options);
  if(process.env.LUSHI_FOREGROUND==='1'){
    const {modelSettingsReader}=await import('../launcher/model-settings.mjs');
    const selected=await (readForeground??=modelSettingsReader())();
    if(!selected||chatEndpoint(config.baseURL).href!==selected.url||config.model!==selected.model)throw Error('外部 API 设置已变更，请重开批次。');
    config.apiKey=selected.apiKey;
  }
  const deck=state?.strategy&&state.board?deckFor(state.board):null;
  const systemStrategy=['priest-shadow','warrior-control','warrior-pirate','warrior-pirate-rage'].includes(deck?.name)?deck.strategy:undefined;
  return askChat(state,questions,config,{systemStrategy});
}

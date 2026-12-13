// An idle-only rehearsal uses the runner's deck picker. There is no Play action.
import {unlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {acquireRunnerLock} from '../src/runner-lock.mjs';
import {createDeckCatalog} from '../src/game-decks.mjs';
import {selectedDeckMatches,selectGameDeck} from '../src/select-game-deck.mjs';
import {sceneMode,matchRejected} from '../src/reconnect.mjs';
import {ensureRankedWorkarea} from '../src/ranked-workarea.mjs';
import * as win from '../src/win.mjs';
import {checkRandomTrial,trialDecks} from './batch-driver.mjs';

export async function rehearse(catalog,{read,tap,valid,delay=wait,priestId}){
  const decks=trialDecks(catalog,priestId);
  const checked=[];
  for(const profile of priestId?['priest-shadow']:['warrior-control','priest-shadow']){
    const deck=decks.find(d=>d.profile===profile);
    const stopping=async()=>!await valid();
    await selectGameDeck(deck,{read,click:tap,stopping,wait:delay});
    await delay(350);
    if(await stopping()||!selectedDeckMatches(await read(),deck.binding))
      throw Error('选牌复核不通过 '+profile);
    checked.push(deck.id);
  }
  return checked;
}

async function main(){
  if(process.env.LUSHI_GUEST_KIND!=='vmware'||!process.env.LUSHI_EXCHANGE)throw Error('VMware only');
  const lock='runtime/runner.lock';
  await acquireRunnerLock(lock,{archive:lock+'.prior-deck-check'});
  try{
    const priestId=process.argv[2];
    if(priestId!==undefined&&!/^\d+$/.test(priestId))throw Error('invalid deck ID');
    await checkRandomTrial(priestId);
    const logs=process.env.HEARTHSTONE_LOG_ROOT??'C:/Games/Hearthstone/Logs';
    const catalog=createDeckCatalog(logs,join(process.env.LUSHI_EXCHANGE,'ranked-deck-bindings.json'));
    const valid=async()=>await sceneMode(logs)==='TOURNAMENT'&&!await matchRejected(logs);
    if(!await valid()||!(await win.rankedMenu()).ready)throw Error('ranked_workarea_unconfirmed_idle');
    const {moved,before,after,handSlots,checked}=await ensureRankedWorkarea(win,{allowMove:true});
    const ids=await rehearse(await catalog(),{read:win.deckGrid,valid,priestId,tap:async(x,y)=>{
      if(x>526||y>339||!await valid())throw Error('invalid menu action');
      await win.focus();
      const frame=await win.geometry();
      await win.click(x*frame.width/900,y*frame.height/506);
    }});
    await ensureRankedWorkarea(win);
    console.log(JSON.stringify({decks:ids,moved,handSlots,checked,originBefore:before.originY,
      originAfter:after.originY,workBottom:after.work.bottom}));
  }finally{win.stop();await unlink(lock)}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{await main()}catch(e){
    console.log(/^ranked_workarea_[a-z0-9_]+$/.test(e.message)?e.message:'guest_preflight');
    process.exitCode=1;
  }
}

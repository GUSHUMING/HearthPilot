import {winner} from './selfplay.mjs';
import {tacticalOutcome} from './selfplay-tactics.mjs';
import {survivalEvent} from './reward-survival.mjs';
import {tempoEvent} from './reward-tempo.mjs';
import {resourceEvent,coinWitness} from './reward-resources.mjs';
import {deckEvent as aggro} from './reward-aggro.mjs';
import {deckEvent as control} from './reward-control.mjs';
import {deckEvent as combo} from './reward-combo.mjs';

const specialists=new Map([['warrior-control',control],['warlock-boar',combo],
  ['warrior-pirate',aggro],['warrior-pirate-rage',aggro],['priest-shadow',aggro]]);

// Settle only at turn boundaries. An apparent error can still end in lethal.
// Prefer one high-priority witness over multiple descriptions of the same play.
const priority=['exposed','stabilized','fatigueWaste','comboOnline','coinWaste','freeHitMiss',
  'clearGain','comboProgress','cleanTrade','burnGain','armorMiss','setupGain'];
export function turnOutcome(before,legal,chosen,result,memo,profile){
  const hard=tacticalOutcome(before,legal,chosen,result,memo);
  const next=result.s,w=winner(next),end=chosen.kind==='end';
  const turn=memo.turn??={step:0,best:null,coin:null};
  const step=turn.step++;
  if(w==null){
    const signals=[survivalEvent(before,legal,chosen,result),tempoEvent(before,legal,chosen,result),
      resourceEvent(before,legal,chosen,result,turn.coin),
      specialists.get(profile)?.(before,legal,chosen,result,(memo.deck??={}),profile)];
    turn.coin=coinWitness(before,legal,chosen,result);
    for(const kind of signals){
      if(!kind)continue;
      const rank=priority.indexOf(kind);
      if(rank<0)throw Error('Unknown process reward '+kind);
      if(!turn.best||rank<turn.best.rank)turn.best={kind,rank,at:kind==='coinWaste'?step-1:step};
    }
    if(!end&&next.seat===before.seat)return;
  }
  memo.turn=null;
  if(hard){
    // Same-turn wins after a gamble count for the win rate, but only a visible
    // finishing action with a genuine choice gets the small conversion bonus.
    if(hard.lethal&&!hard.missed&&!end&&legal.length>1&&result.exact&&
      before.seed===next.seed&&before.deck===next.deck&&before.them.deck===next.them.deck)
      return {...hard,details:[{kind:'converted',ago:0}]};
    return hard;
  }
  if(turn.best&&w==null){
    const {kind,at}=turn.best;
    return {lethal:false,missed:false,selfLoss:false,details:[{kind,ago:step-at}]};
  }
}

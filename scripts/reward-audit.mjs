// Greedy policy evaluation with identical game seeds and both starting seats.
// This measures events before training caps. No reward changes the decisions.
import {pathToFileURL} from 'node:url';
import {match} from '../src/selfplay-match.mjs';
import {loadNet} from '../src/selfplay-net.mjs';
import {loadList} from '../src/selfplay.mjs';
import {simVersion} from '../src/sim-version.mjs';
import {turnOutcome} from '../src/reward-turn.mjs';

export function audit(nets,games=50,seed=1){
  if(!Number.isSafeInteger(games)||games<1||!Number.isSafeInteger(seed))throw Error('invalid games or seed');
  const lists=nets.map(n=>loadList(n.decks[0]));
  const orders=[0,1].map(seat=>{
    let last,memo,decisions=0,turns=0;
    const counts={lethal:0,missed:0,selfLoss:0};
    const onStep=(game,s,legal,move,result)=>{
      if(s.seat!==seat)return;
      if(game!==last){last=game;memo={}}
      if(!memo.turn)turns++;
      decisions++;
      const signal=turnOutcome(s,legal,move,result,memo,nets[0].decks[0]);
      if(!signal)return;
      for(const key of ['lethal','missed','selfLoss'])counts[key]+=Number(signal[key]);
      for(const {kind} of signal.details??[])counts[kind]=(counts[kind]??0)+1;
    };
    const order=pair=>seat?[pair[1],pair[0]]:pair;
    const {tally,cut}=match(order(nets),order(lists),{games,seed,onStep});
    return {first:seat===0,games,wins:tally[2*seat],draws:tally[1],cut,decisions,turns,counts};
  });
  return {decks:nets.map(n=>n.decks[0]),sim:simVersion(),seed,orders};
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  const [learner,opponent,n='50',seed='1']=process.argv.slice(2);
  if(!learner||!opponent)throw Error('node scripts/reward-audit.mjs learner.json opponent.json [games per seat] [seed]');
  console.log(JSON.stringify({learner,opponent,...audit([loadNet(learner),loadNet(opponent)],Number(n),Number(seed))}));
}

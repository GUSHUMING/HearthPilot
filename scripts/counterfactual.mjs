// Offline paired counterfactuals for PPO --teacher. Never step the source arena.
// Each branch faces the same resampled deals and both sides have their own policy.
import {mkdirSync,appendFileSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {apply,moves} from '../src/sim.mjs';
import {loadList,newGame,winner} from '../src/selfplay.mjs';
import {redeal} from '../src/selfplay-search.mjs';
import {encode} from '../src/selfplay-encode.mjs';
import {loadNet} from '../src/selfplay-net.mjs';
import {simVersion} from '../src/sim-version.mjs';
import {provenLethal} from '../src/selfplay-tactics.mjs';

// Two-sided exact sign test on non-ties. Adjust over all action pairs in this
// decision, including the choice of winner. Not a global model promotion test.
export function paired(a,b){
  if(!a.length||a.length!==b.length)throw Error('unpaired outcomes');
  let ahead=0,behind=0,sum=0;
  for(let i=0;i<a.length;i++){
    const d=a[i]-b[i];
    ahead+=Number(d>0);behind+=Number(d<0);sum+=d;
  }
  const n=ahead+behind;
  let term=2**-n,tail=term;
  for(let j=1;j<=Math.min(ahead,behind);j++){term*=(n-j+1)/j;tail+=term}
  return {ahead,behind,delta:sum/a.length,p:Math.min(1,2*tail)};
}

export function compare(outcomes){
  if(outcomes.length<2||!outcomes[0].length||outcomes.some(a=>a.length!==outcomes[0].length||
    a.some(v=>![0,0.5,1].includes(v))))throw Error('invalid paired rollouts');
  const scores=outcomes.map(a=>a.reduce((n,x)=>n+x,0)/a.length);
  const best=scores.indexOf(Math.max(...scores));
  const evidence=outcomes.map((a,i)=>i===best?null:paired(outcomes[best],a));
  const pairs=scores.length*(scores.length-1)/2;
  const accepted=evidence.every(e=>!e||e.delta>=0.10&&e.ahead>e.behind&&e.p*pairs<=0.05);
  return {scores,best,loss:scores[best]-scores[0],evidence,accepted};
}

function playBranch(s,m,nets,maxSteps){
  const seat=s.seat;
  for(let i=0;i<maxSteps;i++){
    const r=apply(s,m);
    if(!r.exact)return null;
    s=r.s;
    const w=winner(s);
    if(w!=null)return w==='draw'?0.5:Number(w===seat);
    const legal=moves(s);
    if(!legal.length)return null;
    m=legal.length===1?legal[0]:nets[s.seat].rank(s,legal).steps[0].move;
  }
  return null;
}

export function evaluate(s,legal,indices,nets,{seed,games,maxSteps=1500}){
  if(!Number.isSafeInteger(games)||games<1||games>512||!Number.isSafeInteger(seed)||
      indices.length<2||new Set(indices).size!==indices.length||indices.some(i=>!Number.isInteger(i)||!legal[i]))
    throw Error('invalid branches or sample size');
  const outcomes=indices.map(()=>[]);
  let skipped=0;
  for(let g=0;g<games;g++){
    const deal=redeal(s,seed+g);
    const row=indices.map(i=>playBranch(deal,legal[i],nets,maxSteps));
    if(row.includes(null)){skipped++;continue}
    row.forEach((score,i)=>outcomes[i].push(score));
  }
  if(skipped)return {accepted:false,skipped,outcomes};
  return {...compare(outcomes),skipped,outcomes};
}

// One decision per game, alternating tactical and ordinary positions. Compare
// different targets of the same card or attacker before mere ordering changes.
export function sample(nets,game,k=2){
  const seat=game&1,pair=seat?[nets[1],nets[0]]:nets;
  let s=newGame({lists:pair.map(n=>loadList(n.decks[0])),seed:game});
  const start=3+2*((game>>>2)%4),tactical=(game&2)!==0;
  for(let n=0;n<1500;n++){
    const legal=moves(s);
    if(!legal.length)return null;
    const ranked=pair[s.seat].rank(s,legal).steps;
    if(s.seat===seat&&s.turn>=start&&legal.length>=2&&!s.choice&&(!tactical||provenLethal(s,legal))){
      const {obs,acts}=encode(s,legal,nets[0].vocab);
      const keys=acts.map(a=>JSON.stringify(a)),seen=new Set(),indices=[];
      const chosen=ranked[0].move;
      const sameSource=m=>chosen.targetId!=null&&m.kind===chosen.kind&&m.id===chosen.id&&m.targetId!=null;
      // On a public lethal witness explicitly test the cost of passing. For
      // ordinary positions compare target choices before different sources.
      const priority=m=>tactical&&m.kind==='end'?2:Number(sameSource(m));
      const alternatives=ranked.slice(1).sort((a,b)=>priority(b.move)-priority(a.move));
      for(const {move} of [ranked[0],...alternatives]){
        const i=legal.indexOf(move);
        if(seen.has(keys[i]))continue;
        seen.add(keys[i]);indices.push(i);
        if(indices.length===k)break;
      }
      if(indices.length>=2)return {s,legal,indices,pair,obs,acts,n,keys};
    }
    const r=apply(s,ranked[0].move);
    if(!r.exact)return null;
    s=r.s;
  }
  return null;
}

export function generate(paths,out,count,games,seed,k){
  if(![count,games,seed,k].every(Number.isSafeInteger)||count<1||games<8||games>512||k<2||k>6||
    seed<1||seed+count>=2**31)throw Error('invalid count, games (8..512), seed or k (2..6)');
  const nets=paths.map(p=>loadNet(p)),net=nets[0],sim=simVersion();
  const hashes=paths.map(p=>createHash('sha256').update(readFileSync(p)).digest('hex'));
  const meta={sim,paths,hashes,decks:nets.map(n=>n.decks[0]),count,games,seed,k};
  mkdirSync(out);
  writeFileSync(join(out,'run.json'),JSON.stringify(meta,null,2));
  const labels=join(out,'teacher.jsonl'),audit=join(out,'audit.jsonl');
  writeFileSync(labels,'');writeFileSync(audit,'');
  let sampled=0,accepted=0,changed=0;
  for(let game=seed;game<seed+count;game++){
    const pos=sample(nets,game,k);
    if(!pos)continue;
    const {s,legal,indices,pair,obs,acts,n,keys}=pos;
    const branchSeed=Math.imul(game,0x9e3779b1)>>>0;
    const result=evaluate(s,legal,indices,pair,{seed:branchSeed,games});
    const row={game,n,turn:s.turn,seat:s.seat,tactical:!!(game&2),branchSeed,indices,
      actions:indices.map(i=>legal[i]),...result};
    appendFileSync(audit,JSON.stringify(row)+'\n');
    sampled++;
    if(!result.accepted)continue;
    const pick=indices[result.best],v5pick=indices[0],sig=pick!==v5pick;
    // Same encoded moves share one probability mass in the teacher loss.
    const names=keys.map(key=>String(keys.indexOf(key)));
    appendFileSync(labels,JSON.stringify({kind:'counterfactual',sim,profile:net.decks[0],names:net.vocab.names,
      game,n,obs,acts,legal:names,pick,v5pick,sig,loss:result.loss})+'\n');
    accepted++;changed+=Number(sig);
  }
  return {sampled,accepted,changed};
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  const [a,b,out,n='24',games='12',seed='17100001',k='2']=process.argv.slice(2);
  if(!out)throw Error('node scripts/counterfactual.mjs learner.json rival.json new-directory [positions games seed k]');
  console.log(generate([a,b],out,+n,+games,+seed,+k));
}

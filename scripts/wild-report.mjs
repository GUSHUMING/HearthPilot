import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {compare,readRun} from '../src/selfplay-compare.mjs';
import {name,schedule,holdout} from './wild-matrix.mjs';

const pct=x=>(100*x).toFixed(2)+'%';
const fmt=s=>s.wins+'/'+s.games+' ('+pct(s.share)+')';
const ci=s=>s.interval.map(pct).join('–');
const root=process.argv[2]??'runtime/wild-upgrade';
const md=['# 狂野候选对照结果','', 'A 为线上基准 0.2.0，B 为镜像续训，C 为混合续训。胜率按获胜局数除以全部对局计算，平局保留在分母。区间为单侧模型各自的 Wilson 95% 区间，不能解释为差值区间。',''];
for(const [dir,plan,label] of [['matrix',schedule(),'原模拟器对照'],['holdout',holdout(),'未参加训练的海盗战变体']]){
  const rows=plan.map(t=>({...t,run:readRun(join(root,dir,name(t)+'.json'))}));
  const sims=new Set(rows.map(t=>t.run.sim));
  if(sims.size!==1)throw Error('mixed sims in '+dir);
  md.push('## '+label+' · '+[...sims][0],'','| 我方 | 对手 | 基准 | 胜场 | 候选 | 胜场 | 变化（百分点） | 候选区间 | 候选先手 / 后手 |','|---|---|---|---|---|---|---:|---|---|');
  for(const role of ['priest','warrior']){
    const targets=new Set(rows.filter(t=>t.role===role).map(t=>t.target));
    for(const target of targets){
      const subset=rows.filter(t=>t.role===role&&t.target===target);
      const runs=arm=>subset.filter(t=>t.arm===arm).map(t=>t.run);
      if(new Set(subset.map(t=>t.run.hash[1])).size!==1)throw Error('different rivals');
      const pairs=role===target?[['B','C']]:[['A','B'],['A','C'],['B','C']];
      for(const [a,b] of pairs){
        const base=runs(a),cand=runs(b),r=compare(base,cand);
        if(!r.comparable)throw Error(r.problems.join('\n'));
        for(const set of [base,cand])if(new Set(set.map(m=>m.hash[0])).size!==1||set.some(m=>m.orders.some(o=>o.cut||o.a+o.b+o.drawn!==o.games)))throw Error('invalid games');
        const seat=i=>pct(cand.reduce((s,m)=>s+m.orders[i].a,0)/cand.reduce((s,m)=>s+m.orders[i].games,0));
        md.push('| '+[role,target,a,fmt(r.base),b,fmt(r.cand),(-r.drop).toFixed(2),ci(r.cand),seat(0)+' / '+seat(1)].join(' | ')+' |');
        if(role===target)md.push('| '+[role,target,'—','—',a,fmt(r.base),'—',ci(r.base),[0,1].map(i=>pct(base.reduce((s,m)=>s+m.orders[i].a,0)/base.reduce((s,m)=>s+m.orders[i].games,0))).join(' / ')].join(' | ')+' |');
      }
    }
  }
  md.push('');
}
console.log(md.join('\n'));

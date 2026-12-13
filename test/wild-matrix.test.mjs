import test from 'node:test';
import assert from 'node:assert/strict';
import {schedule,parameters,name,holdout} from '../scripts/wild-matrix.mjs';
import {report,checkDeck} from '../scripts/wild-coverage.mjs';
import {compare} from '../src/selfplay-compare.mjs';
import {modelOf,handCard} from '../src/sim.mjs';
import {cardDb,rawCard} from '../src/selfplay.mjs';

test('wild coverage resolves sideboard modules in both local highlander lists',()=>{
  for(const profile of ['warrior-highlander','warlock-highlander']){
    const result=checkDeck(profile,0);
    assert.equal(result.copies,40);
    assert.ok(!result.missing.some(c=>c.id==='TOY_330'));
  }
});

test('same text with distinct card IDs cannot reuse a card-specific model',()=>{
  const s={game:{},full:true,additive:true};
  const raw=rawCard(cardDb().CAP_102,2);
  const read=id=>modelOf(s,handCard({...raw,cardId:id},true));
  assert.equal(read('CAP_102').id,'CAP_102');
  assert.notEqual(read('CAP_105'),read('CAP_102'));
  assert.equal(read('CAP_105').id,'CAP_105');
});

test('wild matrix has matched controls and non-overlapping seed blocks for both seats',()=>{
  const all=schedule();
  assert.equal(new Set(all.map(name)).size,all.length);
  for(const role of ['priest','warrior'])for(const mirror of [true,false]){
    const runs=arm=>all.filter(t=>t.role===role&&t.arm===arm&&(t.target===role)===mirror).map(t=>{
      const [a,b,n,seed,x,y]=parameters(t);
      return {a,b,seed:+seed,deck:[x,y],sim:'frozen',orders:['a','b'].map(first=>({first,games:+n,a:0}))};
    });
    const c=compare(runs('B'),runs('C'));
    assert.ok(c.comparable);
    assert.equal(c.cand.games,mirror?2000:400);
    if(!mirror)assert.ok(compare(runs('A'),runs('C')).comparable);
  }
});

test('holdout is a distinct evaluation deck and has no seed overlap with the mirror gate',()=>{
  const runs=holdout();
  assert.equal(runs.length,12);
  for(const t of runs){
    assert.equal(parameters(t)[5],'warrior-pirate-holdout');
    assert.ok(schedule().every(r=>r.seed+r.n<=t.seed));
  }
});

test('coverage keeps unknown mass and does not double-count variants or vendors',()=>{
  const id='hsmonk:pirate-warrior';
  const rows=[['hsmonk-wild-legend','Pirates',id,[],null,2,55],['different','Pirates',id,[],null,30,43]];
  const r=report({entries:rows},{lists:[]});
  assert.equal(r.unknown,98);
  assert.equal(r.localShare,2);
  assert.equal(r.recognizedShare,2);
  assert.throws(()=>report({entries:[rows[0],rows[0]]},{lists:[]}),/invalid row/);
});

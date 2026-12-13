import test from 'node:test';
import assert from 'node:assert/strict';
import {audit} from '../scripts/reward-audit.mjs';
import {match} from '../src/selfplay-match.mjs';
import {loadList} from '../src/selfplay.mjs';
import {loadNet} from '../src/selfplay-net.mjs';
import {candidateModels,networkPath} from '../vm/batch-driver.mjs';

test('reward audit scores only the requested seat and preserves both opening orders',()=>{
  const decks=['warrior-control','warrior-pirate'];
  const nets=decks.map(d=>loadNet(networkPath(candidateModels[d])));
  assert.throws(()=>audit(nets,0),/invalid games/);
  const {orders}=audit(nets,2,947);
  for(const [i,row] of orders.entries()){
    const pair=i?[...nets].reverse():nets;
    const {tally,cut}=match(pair,pair.map(n=>loadList(n.decks[0])),{games:2,seed:947});
    assert.deepEqual([row.wins,row.draws,row.cut],[tally[i*2],tally[1],cut]);
    assert.equal(row.first,i===0);
    assert.ok(row.turns>=2&&row.decisions>=row.turns);
    assert.ok(row.counts.lethal>=row.counts.missed);
    assert.equal(row.counts.setupGain,undefined);
  }
});

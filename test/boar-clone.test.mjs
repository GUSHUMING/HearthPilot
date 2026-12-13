import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {collect,deal,evaluate,sustained} from '../train/boar-clone.mjs';

test('Boar imitation labels index complete variable-length action sets and encode game outcome',()=>{
  const out=mkdtempSync(join(tmpdir(),'boar-test-'));
  try{
    collect(out,4,113,true);
    const desc=JSON.parse(readFileSync(join(out,'train.json'),'utf8'));
    const buf=readFileSync(join(out,'train.f32'));
    const data=new Float32Array(buf.buffer,buf.byteOffset,buf.length/4);
    let at=0;
    assert.ok(desc.rows>0);
    for(let i=0;i<desc.rows;i++){
      const [count,target,weight,value]=data.subarray(at,at+4);
      assert.ok(count>=2&&target>=0&&target<count);
      assert.ok([1,4].includes(weight)&&[-1,0,1].includes(value));
      at+=4+desc.obs+count*desc.act;
    }
    assert.equal(at,data.length);
    assert.throws(()=>collect(out,4,113),/EEXIST/);
  }finally{
    for(const name of ['train.json','train.f32'])rmSync(join(out,name),{force:true});
    rmdirSync(out);
  }
});

test('Renewal teacher replaces an exhausted Sword without continuing the loop while equipped',()=>{
  const army={kind:'use',id:6,targetId:'BE_017t5'},end={kind:'end'};
  const s={grave:[...Array(10).fill({cardId:'SW_075'}),{cardId:'UNG_830'}],
    me:[{type:'HERO'},{id:6,cardId:'BE_017'}],opp:[{type:'HERO',id:2}]};
  assert.equal(sustained(s,[army,end]),army);
  assert.equal(sustained({...s,weapon:{cardId:'SW_075t'}},[army,end]),end);
});

test('Boar probe holds seed and seat fixed, counts each game once and rejects illegal rival output',()=>{
  const first=deal(123,0,'warrior-control',{renew:true});
  assert.deepEqual(first,deal(123,0,'warrior-control',{renew:true}));
  const [r]=evaluate('renew',8,123,['warrior-control']);
  assert.equal(r.seats[0]+r.seats[1],r.connected);
  assert.ok(r.connected<=r.equipped&&r.equipped<=r.n);
  assert.throws(()=>deal(123,0,'warrior-control',{net:{rank:()=>({steps:[{move:{kind:'illegal'}}]})}}),/illegal/);
});

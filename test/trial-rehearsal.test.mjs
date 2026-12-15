import test from 'node:test';
import assert from 'node:assert/strict';
import {rehearse} from '../vm/check-trial-decks.mjs';

const a=Buffer.alloc(20,0xf0).toString('base64'),b=Buffer.alloc(20,0x0f).toString('base64');
const catalog=[{profile:'priest-shadow',id:'1',binding:{title:a,mode:a,tile:a}},
  {profile:'warrior-control',id:'2',binding:{title:b,mode:a,tile:b}}];

test('fixed preflight checks the selected title, waits through delayed selection and never presses Play',async()=>{
  let title=b,next,frames=0;
  const taps=[];
  const ids=await rehearse(catalog,{priestId:'1',valid:async()=>true,delay:async()=>{},
    read:async()=>{
      if(next&&++frames>=4)title=next;
      return {mode:a,title,ready:true,tiles:[b,a]};
    },
    tap:async(x,y)=>{taps.push([x,y]);frames=0;next=x===226?b:a}});
  assert.deepEqual(taps,[[339,129]]);
  assert.deepEqual(ids,['1']);
});
test('preflight stops before clicking if menu changed or a deck was removed',async()=>{
  const options={priestId:'1',valid:async()=>false,delay:async()=>{},read:async()=>assert.fail(),tap:async()=>assert.fail()};
  await assert.rejects(rehearse(catalog,options),/停止/);
  await assert.rejects(rehearse(catalog.slice(1),options),/登记/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {plan,run,waitForInputRetry} from '../src/execute.mjs';
import {contentBox,handGrab,rankedContentBox} from '../src/layout.mjs';

test('a blocked guest gesture can resume the same window after a temporary foreground change',async()=>{
  const error=new Error('input_target_not_hearthstone (foreground=132060 cursor=721858 game=721858)');
  const options={actionType:'END_TURN',startedGestures:1,attempt:3,sandbox:true};
  let tries=0;
  const win={focus:async()=>({handle:721858,focused:++tries===3})};
  const wait=async()=>{};
  assert.equal(await waitForInputRetry(error,options,win,wait),true);
  assert.equal(tries,3);
  for(const change of [{attempt:4},{sandbox:false},{startedGestures:2},{actionType:'MULLIGAN'}]){
    assert.equal(await waitForInputRetry(error,{...options,...change},win,wait),false);
  }
  assert.equal(tries,3);
  assert.equal(await waitForInputRetry(new Error(error.message.replace('cursor=721858','cursor=999')),options,win,wait),false);
  assert.equal(await waitForInputRetry(error,options,{focus:async()=>({handle:9,focused:true})},wait),false);
  assert.equal(await waitForInputRetry(error,options,win,wait),false);
  assert.equal(tries,15);
});

test('a Battlecry that picks a hand card finds it in the hand left after the play',()=>{
  // Live 2026-09-24: Ocular Occultist clicked where Soul Barrage sat in a 3-card hand; with the
  // Occultist on the board the hand was 2 cards and that spot was empty. Eight dead clicks.
  const box=contentBox(2560,1440);
  const hand=[{entityId:21,name:'Ocular Occultist',CARDTYPE:'MINION',text:'<b>Battlecry:</b> Choose a card in your hand to discard.'},
    {entityId:24,name:'Ocular Occultist',CARDTYPE:'MINION'},{entityId:28,name:'Soul Barrage',CARDTYPE:'SPELL'}];
  const state={me:{hand,board:[{entityId:1,CARDTYPE:'HERO'}]},opponent:{board:[{entityId:2,CARDTYPE:'HERO'}]}};
  const steps=plan(box,state,{type:'POWER',entityId:21,targetId:28});
  const want=handGrab(box,1,2);
  assert.equal(Math.round(steps.at(-1).x),Math.round(want.x));
});

test('a guest resize between selecting a card and targeting resolves each gesture in its own client frame',async()=>{
  const frame=contentBox(1920,1080);
  const state={me:{hand:[{entityId:7,CARDTYPE:'SPELL'}],board:[]},opponent:{board:[{entityId:3,CARDTYPE:'HERO'}]}};
  const action={type:'POWER',entityId:7,targetId:3};
  const sizes=[[1280,720],[2560,1440]];
  const sent=[];
  const win={
    geometry:async()=>{const [width,height]=sizes[sent.length];return {width,height}},
    click:async(x,y)=>{sent.push([x,y]);return {}},
  };
  await run(plan(frame,state,action),win,{frame,gap:0});
  for(const [i,[w,h]] of sizes.entries()){
    const point=plan(contentBox(w,h),state,action)[i];
    assert.equal(sent[i][0],point.x);
    assert.ok(Math.abs(sent[i][1]-point.y)<1e-6);
  }
});

test('ranked geometry accepts 16:9 clients and rejects unsupported sizes before input',async()=>{
  for(const [w,h] of [[1280,720],[1366,768],[1600,900],[1920,1080],[2560,1440],[3840,2160]])
    assert.ok(rankedContentBox(w,h).w>0);
  for(const [w,h] of [[0,0],[2048,1536],[3440,1440]])assert.throws(()=>rankedContentBox(w,h),/16:9/);
  const prior=process.env.JEV_REQUIRE_16_9;
  try{
    process.env.JEV_REQUIRE_16_9='1';
    const frame=contentBox(1920,1080);
    const win={geometry:async()=>({width:2048,height:1536}),click:()=>assert.fail('wrong-aspect click')};
    await assert.rejects(run(plan(frame,{}, {type:'END_TURN'}),win,{frame}),/16:9/);
  }finally{if(prior===undefined)delete process.env.JEV_REQUIRE_16_9;else process.env.JEV_REQUIRE_16_9=prior}
});

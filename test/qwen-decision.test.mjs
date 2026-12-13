import test from 'node:test';
import assert from 'node:assert/strict';
import {askChat,modelConfig} from '../src/model-client.mjs';
import {createQwenBudget,visibleCardNotes} from '../src/qwen-decision.mjs';
import {createParser,publicState} from '../src/power.mjs';
import {createJevRecovery,turnClockChoice} from '../src/jev-recovery.mjs';
import {modelTrouble} from '../src/game-health.mjs';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const questions={move:{type:'choice',criteria:{armor:{entityId:1,description:'Gain Armor'},clear:'Clear',end:'End'}}};
const config=modelConfig({LLM_PROVIDER:'ollama',LLM_MODEL:'qwen3.5:4b'});
const board={gameNumber:1,turn:5,step:'MAIN_ACTION',turnClock:{startedAt:'12:00:00.000',seconds:45},
  me:{current:true,hand:[{cardId:'AV_109',entityId:1},{cardId:'AV_108',entityId:2}]},opponent:{board:[]}};
const reply=()=>Response.json({choices:[{message:{content:'{"move":{"choice":"armor"}}'}}]});
const base=new Date(2026,11,10,12).getTime();

test('only observed server turn changes start the clock; each player has their own timeout',()=>{
  const p=createParser();
  const feed=(clock,record)=>p.feed('D '+clock+' GameState.DebugPrintPower() - '+record);
  feed('12:00:00.000','CREATE_GAME');feed('12:00:00.010','GameEntity EntityID=1');
  feed('12:00:00.020','tag=TURN value=5');feed('12:00:00.030','Player EntityID=2 PlayerID=1');
  feed('12:00:00.040','tag=TIMEOUT value=55');feed('12:00:00.050','Player EntityID=3 PlayerID=2');
  feed('12:00:00.060','tag=TIMEOUT value=15');
  assert.equal(publicState(p.result(),1).turnClock,undefined);
  feed('12:00:10.010','TAG_CHANGE Entity=1 tag=TURN value=6');
  feed('12:00:14.001','TAG_CHANGE Entity=GameEntity tag=TURN value=6');
  assert.deepEqual(publicState(p.result(),1).turnClock,{startedAt:'12:00:10.010',seconds:55});
  feed('12:00:15.000','CREATE_GAME');assert.equal(p.result().turnStart,null);
});

test('long thinking is once per turn, within the clock and explicit configured limit',()=>{
  let at=base;
  const budget=createQwenBudget(()=>at);
  assert.deepEqual(budget(board,2,12000),{think:false,timeoutMs:5000});
  assert.deepEqual(budget(board,5,12000),{think:true,timeoutMs:12000});
  assert.deepEqual(budget(board,5,12000),{think:false,timeoutMs:5000});
  const next={...board,turn:7};
  assert.deepEqual(budget(next,5,2500),{think:false,timeoutMs:2500});
  assert.equal(budget({...next,choice:{type:'MULLIGAN'}},5,12000).think,false);
  assert.equal(budget({...next,turnClock:null},5,12000).think,false);
  at+=34000;assert.deepEqual(budget(next,5,12000),{think:false,timeoutMs:1000});
  at+=1500;assert.deepEqual(budget(next,5,12000),{think:false,timeoutMs:0});
  assert.equal(createQwenBudget(()=>new Date(2026,11,11,0,0,2).getTime())(
    {...next,turnClock:{startedAt:'23:59:55.000',seconds:55}},3,12000).think,true);
});

test('both decks have card notes, selected only from current visible entities',()=>{
  for(const name of ['priest-shadow','warrior-control']){
    for(const cardId of Object.keys(require('../decks/'+name+'/list.json').cards))
      assert.ok(visibleCardNotes({me:{hand:[{cardId}]}},{})[cardId],cardId);
  }
  const state={...board,choice:{entities:[{cardId:'BT_117'}],source:{cardId:'BE_012'}},
    me:{...board.me,board:[{cardId:'AV_108'}],deck:[{cardId:'YOD_022'}]},
    opponent:{hand:[{cardId:'EX1_407'}],board:[{cardId:'SW_446',SILENCED:1},{cardId:'BOT_548',DORMANT:1}]}};
  assert.deepEqual(Object.keys(visibleCardNotes(state,questions)),['AV_109','BT_117','BE_012','AV_108']);
  const cards=Object.keys(require('../decks/warrior-control/list.json').cards).map(cardId=>({cardId}));
  assert.equal(Object.keys(visibleCardNotes({me:{hand:cards}},questions)).length,8);
});

test('optional notes fit in the complete prompt without losing legal choices or strategy',async()=>{
  const bodies=[];
  const send=async c=>askChat({board},questions,c,{systemStrategy:'Hold the clear.',decisionBudget:createQwenBudget(()=>base),
    fetchImpl:async(_url,o)=>{bodies.push(JSON.parse(o.body));return reply()}});
  await send({...config,timeoutMs:5000});
  const [system,user]=bodies[0].messages,original=JSON.parse(user.content);
  assert.deepEqual(Object.keys(original.cardNotes),['AV_109','AV_108']);
  delete original.cardNotes;
  const min=JSON.stringify(original).length+system.content.length;
  await send({...config,maxInputChars:min});
  assert.deepEqual(JSON.parse(bodies[1].messages[1].content),original);
  assert.equal(bodies[1].messages[0].content,system.content);
  await assert.rejects(send({...config,maxInputChars:min-1}),/context exceeds/);
});

test('thinking that uses all its tokens or times out gets one fast legal choice',async()=>{
  for(const first of [()=>Response.json({choices:[{message:{content:''},finish_reason:'length'}]}),
    ()=>Response.json({}, {status:504})]){
    const requests=[];
    const result=await askChat({board},questions,config,{decisionBudget:createQwenBudget(()=>base),fetchImpl:async(_url,o)=>{
      requests.push(JSON.parse(o.body));
      return requests.length===1?first():reply();
    }});
    assert.deepEqual(requests.map(b=>[b.reasoning_effort,b.max_tokens]),[['low',512],['none',256]]);
    assert.equal(result.answers.move.choice,'armor');
    assert.deepEqual(result.metadata.decisionTiming,{timeoutMs:12000,thinkingRequested:true,fastRetry:true});
  }
});

test('the final seconds go immediately to rules and single choices still bypass the clock',async()=>{
  const options={decisionBudget:createQwenBudget(()=>base+44000),fetchImpl:()=>assert.fail('unexpected model call')};
  const choice=await createJevRecovery()(()=>askChat({board},questions,config,options),e=>{
    assert.equal(e.code,'TURN_BUDGET');return turnClockChoice('armor');
  });
  assert.equal(choice.answers.move.choice,'armor');
  assert.equal(modelTrouble([choice,choice,choice]),null);
  assert.equal((await askChat({board},{move:{type:'choice',criteria:{end:'End turn'}}},config,options)).source,'single_candidate');
});

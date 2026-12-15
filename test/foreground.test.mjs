import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {configureForeground} from '../src/foreground.mjs';
import {networkModels,candidateModels,networkPath,verifyNetwork} from '../vm/batch-driver.mjs';
import {loadNet} from '../src/selfplay-net.mjs';
import {modelConfig} from '../src/model-client.mjs';

const envFor=(profile,driver)=>({JEV_DECK:profile,LUSHI_BATCH_DRIVER:driver,LUSHI_FOREGROUND_ID:randomUUID(),
  LUSHI_EXCHANGE:'old',LUSHI_GUEST_KIND:'vmware',LUSHI_GAME_DECK:'123',LUSHI_MODEL_RELAY:'1',
  JEV_NET_MODEL:'wrong',LLM_PROVIDER:'ollama',LLM_API_KEY:'stale',LLM_BASE_URL:'http://127.0.0.1:11435/v1'});

test('all foreground policy profiles validate offline with no API or guest',async()=>{
  for(const [driver,models] of [['candidate',candidateModels],['selfplay',networkModels]]){
    for(const [profile,name] of Object.entries(models)){
      const env=envFor(profile,driver);
      assert.equal(await configureForeground(env,()=>assert.fail('unexpected model read')),'runtime/stop-'+env.LUSHI_FOREGROUND_ID);
      assert.equal(env.JEV_OFFLINE,'1');
      for(const key of ['LUSHI_EXCHANGE','LUSHI_GUEST_KIND','LUSHI_GAME_DECK','JEV_NET_MODEL','LLM_API_KEY','LLM_BASE_URL','LUSHI_MODEL_RELAY'])
        assert.equal(env[key],undefined);
      const file=networkPath(name),sha=createHash('sha256').update(await readFile(file)).digest('hex');
      verifyNetwork(profile,name,loadNet(file),sha,JSON.parse(await readFile('decks/'+profile+'/list.json','utf8')));
    }
  }
  for(const driver of ['candidate','auto','selfplay','language'])
    await assert.rejects(configureForeground(envFor('warrior-control',driver)),/套牌/);
  await assert.rejects(configureForeground(envFor('../other','auto')),/套牌/);
});

test('foreground language modes require the explicitly saved host API',async()=>{
  for(const driver of ['language','auto']){
    const env=envFor('priest-shadow',driver);
    await assert.rejects(configureForeground(env,()=>null),/API/);
    await configureForeground(env,()=>({provider:'openai',url:'https://api.invalid/v1/chat/completions',model:'external',apiKey:'host-only'}));
    const config=modelConfig(env);
    assert.equal(config.provider,'openai');
    assert.equal(config.model,'external');
    assert.equal(config.baseURL,'https://api.invalid/v1');
    assert.equal(config.guestRelay,false);
    assert.equal(config.apiKey,'');
    assert.equal(env.JEV_OFFLINE,'0');
  }
});

test('a foreground batch loads the pirate policy then stops on lost focus before matchmaking',async t=>{
  const {mkdtemp,mkdir,copyFile,rm}=await import('node:fs/promises');
  const {spawnSync}=await import('node:child_process');
  const {tmpdir}=await import('node:os');
  const {join,dirname}=await import('node:path');
  const root=await mkdtemp(join(tmpdir(),'hp-foreground-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const profile='warrior-pirate-rage',model=candidateModels[profile];
  await mkdir(join(root,'src'));
  for(const file of ['data/opponent-prior.json','decks/'+profile+'/strategy.md','decks/'+profile+'/list.json',networkPath(model)]){
    const target=join(root,file);
    await mkdir(dirname(target),{recursive:true});
    await copyFile(file,target);
  }
  const entry=new URL('../runtime/ranked-continuous.mjs',import.meta.url).href;
  // Substitute the entire input module. No worker or real game can be reached.
  const script=`
    import {registerHooks} from 'node:module';
    registerHooks({load(url,context,next){
      if(url.endsWith('/src/win.mjs'))return {format:'module',shortCircuit:true,source:
        "export function focus(){throw Error('input_target_not_hearthstone')} export function stop(){}"};
      return next(url,context);
    }});
    process.argv.push('--local-desktop','--no-record','--games=1');
    await import(${JSON.stringify(entry)});
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',script],{
    cwd:root,windowsHide:true,timeout:15000,encoding:'utf8',
    env:{...process.env,...envFor(profile,'candidate'),LUSHI_FOREGROUND:'1'}
  });
  assert.match(result.stdout,/STOP game_input_obstructed/,result.stderr||result.stdout);
  const active=JSON.parse(await readFile(join(root,'runtime/active-ranked-run.json')));
  const status=JSON.parse(await readFile(join(root,active.statusPath)));
  assert.equal(status.games,0);
  assert.equal(status.decisionModel,model);
  assert.equal(status.phase,'stopped');
});

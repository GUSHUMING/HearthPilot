import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {deckProfiles,mainDeck} from '../src/game-decks.mjs';
import {loadList,cardDb} from '../src/selfplay.mjs';
import {MODELS} from '../src/selfplay-shadow.mjs';
import {networkModels,automaticModels,networkPath} from '../vm/batch-driver.mjs';

const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const profiles=['priest-shadow','warlock-discard','warrior-pirate','warrior-pirate-rage'];

test('published policies and deckstrings match every ranked profile',()=>{
  const README=read('README.md');
  const codes=README.match(/^AA[A-Za-z0-9+/=]+$/gm);
  assert.equal(codes.length,profiles.length);
  assert.deepEqual(new Set(deckProfiles.keys()),new Set(profiles));
  assert.deepEqual(new Set(Object.keys(networkModels)),new Set(profiles));
  assert.deepEqual(automaticModels,networkModels);
  const db=new Map(Object.values(cardDb()).map(c=>[c.dbfId,c]));
  const normalize=entries=>Object.fromEntries(entries.map(([id,n])=>[id.replace(/^CORE_/,''),n]));
  for(const [i,profile] of profiles.entries()){
    const model=networkModels[profile];
    assert.equal(MODELS[profile],model);
    assert.ok(README.includes(']('+networkPath(model)+')'),profile);
    const {hero,cards,format,size}=mainDeck(codes[i]);
    assert.equal(format,1);
    assert.equal(size,30);
    assert.equal(db.get(hero).cardClass,deckProfiles.get(profile).hero);
    assert.deepEqual(normalize(cards.map(([id,n])=>[db.get(id).id,n])),
      normalize(Object.entries(loadList(profile).cards)),profile);
  }
});

test('launcher, console and setup instructions describe only current ranked options',()=>{
  for(const file of ['README.md','launcher/Program.cs','dashboard/public/app.js','dashboard/public/index.html',
    'docs/LOCAL_SETUP.md','docs/隔离运行.md']){
    assert.doesNotMatch(read(file),/试用|40 张防战|warrior-control|候选网络|候选策略网络/,file);
  }
  const archive=read('scripts/package-launcher.ps1');
  assert.doesNotMatch(archive,/warrior-control/);
  const models=[...archive.matchAll(/'([a-z-]+-\d+\.\d+\.\d+(?:\+E\d+)?)'/g)].map(m=>m[1]);
  assert.deepEqual(models.sort(),Object.values(networkModels).sort());
});

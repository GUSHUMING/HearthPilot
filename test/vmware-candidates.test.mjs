import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {candidateModels,networkModels,candidateProbe} from '../vm/batch-driver.mjs';

test('VMware, sandbox and launcher include the same verified deck candidates',async()=>{
  const ready=candidateProbe();
  for(const profile of Object.keys(candidateModels))assert.ok(await ready(profile),profile);
  for(const file of ['vm/launch-game.ps1','scripts/prepare-sandbox.ps1','scripts/package-launcher.ps1']){
    const source=await readFile(file,'utf8');
    for(const model of [...Object.values(networkModels),...Object.values(candidateModels)])
      assert.ok(source.includes("'"+model+"'"),file+' lacks '+model);
  }
});

test('publish staged network hashes before the supervised service exits, wait for a new registration',async()=>{
  const source=await readFile('vm/launch-game.ps1','utf8');
  const install=source.slice(source.indexOf('if ($requestData.installCandidates)'),source.indexOf('if ($requestData.installRandomTrial)'));
  assert.match(install,/Runner-IsActive[\s\S]+vmware-boot[\s\S]+Sync-Networks -SourceRoot[\s\S]+Runner-IsActive[\s\S]+Report 'candidates_staged'[^\n]+\$networks\s+\$worker\.Kill\(\)/);
  const host=await readFile('scripts/install-vmware-candidates.mjs','utf8');
  assert.match(host,/ack\.networks[\s\S]+mtimeMs>before[\s\S]+candidateNetworks/);
  assert.ok(!host.includes('/api/start'));
});

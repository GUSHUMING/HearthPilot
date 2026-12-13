import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

test('VMware evidence counts only the recorded queue window and omits raw payloads',
  {skip:process.platform!=='win32'},async t=>{
    const root=await mkdtemp(join(tmpdir(),'queue-evidence-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const session='Hearthstone_2026_12_12_23_59_40';
    const dir=join(root,session);
    const old='D 23:59:55.001 Finding Game With Deck: 111\n';
    await mkdir(dir);
    await Promise.all([
      writeFile(join(dir,'Decks.log'),old+'D 23:59:55.010 Finding Game With Deck: 222\n'),
      writeFile(join(dir,'BattleNet.log'),[
        'D 23:59:55.100 Sending new Blizzard.GameService.Protocol.Matchmaking.V2.Client.QueueMatchmakingRequest',
        'D 23:59:55.200 Received Blizzard.GameService.Protocol.Matchmaking.V2.Client.QueueMatchmakingResponse',
        'D 00:00:01.320 Received Blizzard.GameService.Protocol.Matchmaking.V2.Client.MatchmakingResultNotification private-payload',
        'D 00:00:03.100 Bnet_OnDisconnected'
      ].join('\n')),
      writeFile(join(dir,'Power.log'),'D 23:58:00.500 CREATE_GAME\nD 00:00:03.200 CREATE_GAME\n'),
      writeFile(join(dir,'LoadingScreen.log'),'D 23:58:00.500 currMode=TOURNAMENT\nD 00:00:03.200 currMode=GAMEPLAY\n')
    ]);
    const command=String.raw`
      $ErrorActionPreference='Stop'
      $ast=[Management.Automation.Language.Parser]::ParseFile((Resolve-Path 'vm/launch-game.ps1').Path,[ref]$null,[ref]$null)
      $fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Read-QueueEvidence'},$true)
      . ([scriptblock]::Create($fn.Extent.Text))
      $batch=@{
        queueSession=Join-Path $env:QUEUE_TEST_ROOT 'Hearthstone_2026_12_12_23_59_40'
        queueOffsets=@([int]$env:QUEUE_TEST_OFFSET,0)
        queueStartedAt=([DateTimeOffset][datetime]'2026-12-12T23:59:55').ToString('o')
        finishedAt=([DateTimeOffset][datetime]'2026-12-13T00:00:02').ToString('o')
      }
      Read-QueueEvidence $batch $env:QUEUE_TEST_ROOT | ConvertTo-Json -Depth 8 -Compress
    `;
    const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{
      env:{...process.env,QUEUE_TEST_ROOT:root,QUEUE_TEST_OFFSET:String(Buffer.byteLength(old))},windowsHide:true
    });
    const evidence=JSON.parse(stdout);
    assert.equal(evidence['Decks.log'].deckSelection.count,1);
    assert.equal(evidence['BattleNet.log'].request.count,1);
    assert.equal(evidence['BattleNet.log'].response.count,1);
    assert.equal(evidence['BattleNet.log'].disconnect.count,0);
    assert.equal(evidence['Power.log'].createGame.count,0);
    assert.equal(evidence['LoadingScreen.log'].scene.count,0);
    assert.match(stdout,/00:00:01\.320.*MatchmakingResultNotification/);
    assert.doesNotMatch(stdout,/private-payload/);
  });

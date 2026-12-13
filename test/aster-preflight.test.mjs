import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {evaluateAster} from '../scripts/check-aster.mjs';

const primary={identity:'ASUS|System Product Name',currentSession:1,explorerSessions:[1],
  memoryIntegrity:true,asterEntries:[],desktopScreens:1,gameSessions:[]};

test('a virtual adapter or extra screen cannot establish a separate desktop',()=>{
  const result=evaluateAster({...primary,adapters:['GameViewer Virtual Display Adapter'],desktopScreens:2,gameSessions:[1]});
  assert.ok(result.issues.includes('memory_integrity_running'));
  assert.ok(result.issues.includes('no_other_explorer_session'));
  assert.ok(result.issues.includes('game_in_primary_session'));
  assert.ok(result.issues.includes('controller_refuses_host'));
});

test('a second Explorer and game in a different session never certify mouse isolation or unlock the host',()=>{
  const result=evaluateAster({...primary,asterEntries:[{DisplayName:'ASTER'}],memoryIntegrity:null,
    explorerSessions:[1,3],gameSessions:[3]});
  assert.deepEqual(result.issues,['memory_integrity_unknown','controller_refuses_host']);
  assert.equal(result.inputIsolation,'unverified');
  assert.equal(result.guest,null);
});

test('partial process visibility is flagged even if two screens are present',()=>{
  const result=evaluateAster({...primary,desktopScreens:2,explorerSessions:[]});
  assert.ok(result.issues.includes('primary_explorer_not_visible'));
});

test('Windows PowerShell inventory returns session arrays without user names',{skip:process.platform!=='win32'},async()=>{
  const file=fileURLToPath(new URL('../scripts/check-aster.mjs',import.meta.url));
  const {stdout}=await promisify(execFile)(process.execPath,[file],{windowsHide:true,timeout:30000});
  const result=JSON.parse(stdout);
  for (const key of ['explorerSessions','battleNetSessions','gameSessions']) {
    assert.ok(Array.isArray(result[key]) && result[key].every(Number.isInteger));
  }
  assert.equal(result.inputIsolation,'unverified');
});

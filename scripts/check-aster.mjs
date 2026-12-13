// Run from the primary desktop. Inventory only, never launch the controller or generate input.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import {readFile} from 'node:fs/promises';
import {text} from 'node:stream/consumers';
import {guestProvider} from '../vm/guest-service.mjs';

export function evaluateAster({identity,...facts}) {
  let guest;
  try { guest=guestProvider(identity); } catch { guest=null; }
  const issues=[];
  if (facts.memoryIntegrity!==false) issues.push(facts.memoryIntegrity===true?'memory_integrity_running':'memory_integrity_unknown');
  if (!facts.asterEntries.length) issues.push('no_aster_install_record');
  if (!facts.explorerSessions.includes(facts.currentSession)) issues.push('primary_explorer_not_visible');
  const other=facts.explorerSessions.filter(id=>id>0 && id!==facts.currentSession);
  if (!other.length) issues.push('no_other_explorer_session');
  if (facts.gameSessions.includes(facts.currentSession)) issues.push('game_in_primary_session');
  if (!facts.gameSessions.some(id=>other.includes(id))) issues.push('no_game_in_other_desktop');
  if (!guest) issues.push('controller_refuses_host');
  // Even a separate Explorer can be a disconnected session. No process list proves input isolation.
  return {...facts,guest,issues,inputIsolation:'unverified'};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (process.platform!=='win32') throw Error('请在 Windows 主桌面进行检查');
  const file=new URL('./aster-inventory.ps1',import.meta.url);
  const raw=process.argv[2]==='--stdin' ? await text(process.stdin) :
    (await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',await readFile(file,'utf8')],
      {windowsHide:true,timeout:20000})).stdout;
  console.log(JSON.stringify(evaluateAster(JSON.parse(raw)),null,2));
}

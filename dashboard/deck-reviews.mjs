import {execFile} from 'node:child_process';
import {lstat, readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {deckProfiles} from '../src/game-decks.mjs';

const exec = promisify(execFile);
const batchName = /^ranked-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/;
const settled = new Set(['Win', 'Loss', 'Tie']);

export async function reviewBatches(batchesDir) {
  let entries;
  try {
    if (!(await lstat(batchesDir)).isDirectory()) return [];
    entries = await readdir(batchesDir, {withFileTypes: true});
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const batches = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !batchName.test(entry.name)) continue;
    const file = join(batchesDir, entry.name, 'status.json');
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
      const status = JSON.parse(await readFile(file, 'utf8'));
      if (status?.tag !== entry.name || status.phase !== 'stopped' ||
          !Array.isArray(status.results) || !Number.isFinite(Date.parse(status.finishedAt))) continue;
      for(const profile of deckProfiles.keys()){
        if(status.deck!==profile&&status.deck!=='random')continue;
        const ordinals=new Set(status.results.filter(row=>!row?.interrupted&&settled.has(row?.result)&&Number.isSafeInteger(row.ordinal)&&row.ordinal>0&&
          (row.deck??status.deck)===profile).map(row=>row.ordinal));
        if(ordinals.size>=2)batches.push({tag:entry.name,profile,games:ordinals.size,finishedAt:status.finishedAt});
      }
    } catch (error) {
      if (!(error instanceof SyntaxError) && error.code !== 'ENOENT') throw error;
    }
  }
  return batches.sort((a, b) => b.tag.localeCompare(a.tag));
}

export async function applyReview(dir, root, profile='priest-shadow') {
  let stdout;
  try {
    ({stdout} = await exec(process.execPath, ['scripts/review-deck.mjs', dir, '--apply','--deck='+profile], {
      cwd: root, timeout: 6 * 60000, windowsHide: true, maxBuffer: 512 * 1024
    }));
  } catch (error) {
    throw Error(error.killed ? '复盘超时，请检查 Codex 登录和网络后重试。' :
      (error.stderr?.trim().slice(-500) || '复盘失败。请确认主电脑已登录 Codex，并检查本批次的对局记录。'));
  }
  const result = JSON.parse(stdout);
  if (!Number.isSafeInteger(result.games) || result.games < 2) throw Error('复盘未返回有效的多局记录。');
  return result;
}

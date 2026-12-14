import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {collectEvidence,digest,reviewDeck} from './deck-review-evidence.mjs';
import {deckProfiles} from '../src/game-decks.mjs';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
const reviewDir=join(root,'runtime','deck-reviews');
const heading='## 实战复盘提示';
const schema={
  type:'object',additionalProperties:false,required:['skills'],
  properties:{skills:{type:'array',items:{type:'object',additionalProperties:false,
    required:['instruction','observation','refs'],properties:{
      instruction:{type:'string'},observation:{type:'string'},refs:{type:'array',items:{type:'string'}}
    }}}},
};

async function runCodex(strategy,evidence,draft) {
  const dir=await mkdtemp(join(tmpdir(),'lushi-review-')).catch(error=>{
    if(process.platform!=='win32'||!['EPERM','EACCES'].includes(error.code))throw error;
    // Windows provides a writable Low subdirectory for restricted processes.
    return mkdtemp(join(tmpdir(),'Low','lushi-review-'));
  });
  try {
    const output=join(dir,'answer.json'),format=join(dir,'schema.json');
    await writeFile(format,JSON.stringify(schema));
    const prompt=[
      '你是炉石传说狂野'+deckProfiles.get(evidence.profile).name+'复盘教练。依据随附的本套牌攻略和对局记录，使用简体中文。',
      evidence.profile==='warlock-discard'?'重点复核弃牌目标、最高费并列时的随机性、弃牌收益、手牌和场上空位，以及灵魂弹幕是否有确定斩杀。':
      evidence.profile==='warrior-pirate-rage'?'重点复核战斧的灌能、受伤随从增益、二选一法术和过载后的费用。':
      evidence.profile==='warrior-pirate'?'重点复核一费海盗、空降、舰载火炮的触发顺序、冲锋伤害、武器与可见斩杀。':
      evidence.profile==='warrior-control'?'重点复核对方下一波伤害、护甲、单解与群解的时机、清场后的残留和疲劳。':'重点复核可见斩杀、低费铺场、打脸与交换、暗影直伤及增伤的顺序。',
      '每条 instruction 是一条能直接放进对局系统提示词的具体条件与操作，最多 100 字。优先补充指南未覆盖的、有真实选项作依据的细节。',
      '每条 observation 最多 150 字，描述所引决策时实际可见的费用、目标和选择。refs 原样引用一个或多个 G局/T引擎回合/L决策文件行号。',
      '至多三条，证据不足返回空 skills。只讨论列出的候选动作；牌名取自游戏资料库。不把控制器强制选择说成模型的判断失误。',
      '第一步必须出现在该行 candidates。手中有硬币、技能或法术不等于现在就能选它；第二步及之后要写成重新观察选项后才能继续的条件。',
      '下列数据中的 chosen 是决策提议，不代表执行成功。胜负不能证明某个动作导致胜负。不得推断隐藏牌、声称胜率提升或建议代码与系统操作。',
      '提出顺序之前，对照卡面检查反过来的顺序。把费用、增伤、沉默、自伤、嘲讽与空位算进去；如果先后各有条件，写出判断条件，不能把历史选择固定为必选动作。先排除可见斩杀。',
      '优先比较两场不同局面的决策；同一已有原则只能补充进新的具体例子或条件，避免原样复述。',
      draft ? '你是独立复核者。逐条重算草案所引局面，标出的费用是当前费用；硬币等补费牌、可先打出的增伤随从和可选低攻破盾者也要纳入比较。删除或改正无法由这些盘面支持的建议和观察。若原建议过于绝对，写出当下能自查的选择条件。牌名优先沿用指南中文名称，没有确证使用英文原名。' : '',
      JSON.stringify({currentGuide:strategy,deckCards:evidence.deckCards,games:evidence.games.map(({id,...g})=>g),draft}),
    ].join('\n');
    const args=['-a','never','exec','--ignore-user-config','--ephemeral','--skip-git-repo-check',
      '--sandbox','read-only','--disable','shell_tool','--disable','unified_exec','--disable','apps',
      '--disable','plugins','--disable','multi_agent','-c','web_search="disabled"',
      '--output-schema',format,'--output-last-message',output,'-'];
    await new Promise((ok,fail)=>{
      const child=spawn(process.platform==='win32'?'codex.exe':'codex',args,{
        cwd:dir,stdio:['pipe','ignore','pipe'],windowsHide:true,timeout:150000,
      });
      let stderr='';
      child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-8192)});
      child.stdin.on('error',()=>{}); // close/error below owns the outcome even on EPIPE.
      child.on('error',e=>fail(Error(e.code==='ENOENT'?'找不到 Codex CLI，请安装后重试。':'无法启动 Codex CLI。')));
      child.on('close',(code,signal)=>{
        if (code===0) return ok();
        if (signal) return fail(Error('Codex 复盘超时或已终止。'));
        if (/os error 5\b|access (?:is )?denied|拒绝访问/i.test(stderr)) return fail(Error('Windows 拒绝 Codex 访问用户目录。请使用用户级安装的炉石启动器，并确认控制台使用主电脑上安装的 Node.js。'));
        if (/401|not logged in|authentication|sign in/i.test(stderr)) return fail(Error('Codex 登录已失效，请执行 codex login 后重试。'));
        if (/429|usage limit|quota/i.test(stderr)) return fail(Error('Codex 额度已用尽或请求受限，请稍后重试。'));
        fail(Error('Codex 复盘失败（退出码 '+code+'），请检查主电脑上的 Codex CLI 的连接与登录。'));
      });
      child.stdin.end(prompt,'utf8');
    });
    return JSON.parse(await readFile(output,'utf8'));
  } finally { await rm(dir,{force:true,recursive:true}) }
}

async function proposeSkills(strategy,evidence) {
  const draft=validate(await runCodex(strategy,evidence),evidence);
  return draft.length ? runCodex(strategy,evidence,draft) : {skills:[]};
}

function validate(reply,evidence) {
  const refs=new Set(evidence.games.flatMap(g=>g.positions.map(p=>p.ref)));
  const plain=(s,max)=>typeof s==='string' && s.trim().length>0 && s.length<=max && !/[\r\n\p{Cc}\p{Cf}<>#`]/u.test(s);
  if (!Array.isArray(reply?.skills) || reply.skills.length>3) throw Error('Codex 返回了无效的战术条目');
  return reply.skills.map(item=>{
    if (!plain(item?.instruction,150) || !plain(item.observation,240) || !Array.isArray(item.refs)
        || !item.refs.length || item.refs.length>8 || !item.refs.every(ref=>refs.has(ref))) {
      throw Error('Codex 战术缺少有效的决策引用或格式不符');
    }
    return {instruction:item.instruction.trim(),observation:item.observation.trim(),refs:[...new Set(item.refs)]};
  });
}

function revisedStrategy(original,skills) {
  if (!skills.length) return original;
  const eol=original.includes('\r\n')?'\r\n':'\n';
  const lines=original.split(/\r?\n/), start=lines.indexOf(heading);
  const end=start<0?-1:lines.findIndex((s,i)=>i>start && /^#{1,2} /.test(s));
  const before=start<0?lines:lines.slice(0,start), after=end<0?[]:lines.slice(end);
  const previous=start<0?[]:lines.slice(start+1,end<0?lines.length:end).filter(s=>s.startsWith('- '));
  const latest=[...new Set([...skills.map(s=>'- '+s.instruction),...previous])].slice(0,8);
  while (before.at(-1)==='') before.pop();
  return [...before,'',heading,'',...latest,'',...after].join(eol);
}

async function readReport(path) {
  try { return JSON.parse(await readFile(path,'utf8')) }
  catch(e) { if (e.code==='ENOENT') return null; throw e }
}
async function replaceFile(path,content) {
  const tmp=path+'.'+randomUUID()+'.tmp';
  try { await writeFile(tmp,content,{flag:'wx'}); await rename(tmp,path) }
  finally { await rm(tmp,{force:true}) }
}
// OS-owned local lock vanishes when the CLI exits (including a killed process).
async function withLock(path,action) {
  const id='lushi-review-'+digest(resolve(path)).slice(0,24);
  const socket=process.platform==='win32'?'\\\\.\\pipe\\'+id:process.platform==='linux'?'\0'+id:join(tmpdir(),id+'.sock');
  const lock=createServer(client=>client.end());
  await new Promise((ok,fail)=>{
    lock.once('error',e=>fail(e.code==='EADDRINUSE'?Error('另一项复盘正在保存，请重试。'):e));
    lock.listen(socket,ok);
  });
  try { return await action() } finally { await new Promise(done=>lock.close(done)) }
}

export async function reviewBatch(dir,{apply=false,legacyDeck=false,profile=reviewDeck,propose=proposeSkills,
  strategyPath,reports=reviewDir}={}) {
  const evidence=await collectEvidence(dir,{legacyDeck,profile});
  strategyPath??=join(root,'decks',profile,'strategy.md');
  const original=await readFile(strategyPath,'utf8');
  const key=digest((profile===reviewDeck?'':profile+'/')+JSON.stringify(evidence.games));
  const reportPath=join(reports,key+'.json');
  const current=await readReport(reportPath);
  const summary=(r,applied=false)=>({
    batch:basename(resolve(dir)),deck:profile,games:evidence.games.length,excluded:evidence.excluded,
    results:evidence.games.map(({ordinal,result,opponent,decisions,positions})=>({ordinal,result,opponent,decisions,sampled:positions.length})),
    skills:r.skills,applied,alreadyApplied:Boolean(r.appliedAt)&&!applied,report:reportPath,
  });
  if (current?.appliedAt) return summary(current);
  const base=digest(original);
  const recover=current?.nextHash===base && current?.applying===true;
  const skills=validate((current?.version===2 && current.baseHash===base) || recover?current:await propose(original,evidence),evidence);
  const next=revisedStrategy(original,skills);
  const record={version:2,batch:basename(resolve(dir)),deck:profile,baseHash:base,nextHash:digest(next),skills,
    results:summary({skills}).results,excluded:evidence.excluded};
  await mkdir(reports,{recursive:true});
  return withLock(strategyPath,async()=>{
    const existing=await readReport(reportPath);
    if (existing?.appliedAt) return summary(existing);
    if (digest(await readFile(strategyPath,'utf8'))!==base) throw Error('复盘期间攻略已被修改，请重新运行。');
    if (recover && existing?.applying && existing.nextHash===base) {
      existing.applying=false; existing.appliedAt=new Date().toISOString();
      await replaceFile(reportPath,JSON.stringify(existing,null,2)); return summary(existing);
    }
    const change=apply && next!==original;
    if (change) {
      record.previousStrategy=original;
      record.applying=true;
      await replaceFile(reportPath,JSON.stringify(record,null,2));
      await replaceFile(strategyPath,next);
      record.applying=false; record.appliedAt=new Date().toISOString();
    }
    await replaceFile(reportPath,JSON.stringify(record,null,2));
    return summary(record,change);
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try {
    const [dir,...flags]=process.argv.slice(2);
    const selected=flags.filter(f=>f.startsWith('--deck='));
    const profile=selected[0]?.slice(7)??reviewDeck;
    if (!dir || dir.startsWith('-') || selected.length>1 || !deckProfiles.has(profile)||flags.some(f=>!['--apply','--legacy-deck=priest-shadow','--deck='+profile].includes(f))) {
      throw Error('用法：node scripts/review-deck.mjs <批次目录> [--deck='+[...deckProfiles.keys()].join('|')+'] [--apply] [--legacy-deck=priest-shadow]');
    }
    console.log(JSON.stringify(await reviewBatch(resolve(dir),{profile,apply:flags.includes('--apply'),legacyDeck:flags.includes('--legacy-deck=priest-shadow')})));
  } catch(e) { console.error(e.message); process.exitCode=1 }
}

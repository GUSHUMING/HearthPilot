// Block until a game is RUNNING, so `npm run game` can be started from the deck screen and the
// loop does not exit at once on the previous game's COMPLETE state.
import {inspect} from './bridge.mjs';
import {ensureHdt,matchRejected,sessionDir} from './reconnect.mjs';
import {dirname,resolve} from 'node:path';
import {activeQueueUpdates,queueHardLimitMs,queueWaitingDeadline} from './sandbox-recovery.mjs';
// F-900: every way into a game passes here, so HDT (rank, opponent rank, coin, replay) is started here too.
const hdt=await ensureHdt();
if(hdt!=='running')console.error(hdt==='started'?'已启动 HDT 记牌器。':'HDT 记牌器未启动，本局使用炉石客户端日志。');
const queueArg=process.argv.find(arg=>arg.startsWith('--queue-observation='));
const observation=queueArg?JSON.parse(queueArg.slice('--queue-observation='.length)):null;
const maxWait=observation?queueHardLimitMs:600_000;
console.log('正在等待对局开始，最长等待 '+maxWait/60000+' 分钟。');
const startedAt=Date.now(),until=startedAt+maxWait;
let updates=0,lastUpdateAt=null;
while(Date.now()<(observation?queueWaitingDeadline(startedAt,lastUpdateAt):until)){
  const active=await sessionDir().catch(()=>null);
  try{
    const game=await inspect();
    if(active&&resolve(dirname(game.source))===resolve(active)&&game.state.status==='RUNNING')process.exit(0);
  }catch{}
  if(process.argv.includes('--watch-matchmaking')&&await matchRejected()){
    console.error('战网拒绝了对局匹配（1002002）。');
    process.exit(4);
  }
  if(observation&&active===observation.dir){
    const count=await activeQueueUpdates(active,observation.offset).catch(()=>0);
    if(count>updates){
      updates=count;
      lastUpdateAt=Date.now();
      if(process.connected)process.send('game-progress',()=>{});
    }
  }
  await new Promise(r=>setTimeout(r,3000));
}
console.error('等待匹配超时，仍未检测到进行中的对局。');process.exit(1);

const $=id=>document.getElementById(id);
const iconPaths={grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',history:'M3 12a9 9 0 1 0 3-7 M3 4v5h5 M12 7v5l3 2',book:'M3 4q5-1 9 2 4-3 9-2v15q-5-1-9 2-4-3-9-2z M12 6v15',terminal:'M3 4h18v16H3z M7 9l3 3-3 3 M13 15h4',layers:'M12 3l9 5-9 5-9-5z M3 12l9 5 9-5 M3 16l9 5 9-5',cpu:'M6 6h12v12H6z M9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3',monitor:'M3 4h18v13H3z M8 21h8m-4-4v4',box:'M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5m-9 5v10',play:'M7 4l13 8-13 8z',stop:'M5 5h14v14H5z',trend:'M3 17l6-6 4 3 8-9m-6 0h6v6',swords:'M4 3l3 1 12 12-3 3L4 7z M3 21l4-4m10-10 3-3m-6 5 3-5 4-1-1 4-5 3M3 15l6 6m6-1 6-6m-3 4 3 3',turn:'M4 9h12a5 5 0 0 1 0 10h-4 M9 4L4 9l5 5',arrow:'M5 12h14m-5-5 5 5-5 5',chart:'M4 20h16M6 16v-5m6 5V4m6 12V8',chev:'M9 5l7 7-7 7',shield:'M12 2l8 4v7q0 5-8 9-8-4-8-9V6z'};
function icon(name){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  const p=document.createElementNS(svg.namespaceURI,'path');p.setAttribute('d',iconPaths[name]||iconPaths.shield);svg.append(p);return svg;
}
document.querySelectorAll('[data-icon]').forEach(el=>el.append(icon(el.dataset.icon)));
const labels={Win:'胜利',Loss:'失败',Tie:'平局'};
const deckLabels={'warlock-discard':'弃牌术','priest-shadow':'暗牧','warrior-control':'40 张防战','warrior-pirate':'海盗战','warrior-pirate-rage':'海盗战 2'};
const classes={WARRIOR:'战士',ROGUE:'潜行者',MAGE:'法师',PRIEST:'牧师',DRUID:'德鲁伊',PALADIN:'圣骑士',SHAMAN:'萨满祭司',HUNTER:'猎人',WARLOCK:'术士',DEATHKNIGHT:'死亡骑士',DEMONHUNTER:'恶魔猎手'};
const className=c=>classes[c]||'未知职业';
const date=iso=>new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(iso));
const element=(tag,value,cls)=>{const el=document.createElement(tag);if(value!==null&&value!==undefined)el.textContent=value;if(cls)el.className=cls;return el};
const fill=(id,...children)=>$(id).replaceChildren(...children);
let state=null,busy='',refreshing=false,readVersion=0,connected=false,guideVersion=null,batchOptions=null;
// Older services and archived batches can still use the original desktop names.
const sandboxText=text=>String(text??'')
  .replace(/显示(?:沙盒|虚拟机)窗口/g,state?.guest?.label==='炉石虚拟机'?'显示虚拟机':'显示沙盒窗口')
  .replace(/宿主机?语言模型/g,'主电脑上的语言模型').replace(/宿主机?/g,'主电脑')
  .replace(/(?:隔离)?来宾机?服务|沙盒服务/g,'沙盒控制服务')
  .replace(/(?:隔离)?来宾机?|沙盒/g,state?.guest?.label==='炉石虚拟机'?'虚拟机':'沙盒');
function message(id,text){
  const el=$(id);el.hidden=!text;
  if(el.textContent!==text)el.textContent=text;
}
function nav(){
  const id=location.hash.slice(1),tab=['history','guide'].includes(id)?id:'overview';
  document.querySelectorAll('.view').forEach(v=>v.hidden=v.id!==tab);
  document.querySelectorAll('[data-tab]').forEach(a=>{a.classList.toggle('active',a.dataset.tab===tab);if(a.dataset.tab===tab)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
  const title={overview:'对战总览',history:'对局记录',guide:'套牌攻略'}[tab];
  $('title').textContent=title;
  requestAnimationFrame(()=>window.scrollTo(0,0));
}
window.addEventListener('hashchange',nav);nav();
function names(cards){
  const counts=new Map();
  for(const name of cards)counts.set(name,(counts.get(name)??0)+1);
  return [...counts].map(([name,n])=>n>1?name+' ×'+n:name).join('、')||'无';
}
function selectionText(s){return '保留：'+names(s.keep)+'。换走：'+names(s.replace)+'。'}
function openingReview(games){
  const known=games.filter(g=>g.mulligan?.plan);
  if(!known.length)return null;
  const game=known[0],m=game.mulligan,selection=m.receipt??m.plan;
  const split=selection.keep.find(card=>selection.replace.includes(card));
  const sample='起手样本 '+known.length+'/'+games.length+' 场。';
  const observed='对阵'+className(game.opponent)+(m.receipt?'时，回执确认':'的换牌计划为：');
  if(split){
    const kept=selection.keep.filter(c=>c===split).length;
    const count=kept+selection.replace.filter(c=>c===split).length;
    return sample+observed+count+' 张'+split+'留 '+kept+' 张。遇到重复牌时，可先留一张覆盖当前需求，再找能补足曲线的牌。';
  }
  return sample+observed+selectionText(selection)+'复盘时可对照下一回合的法力，检查留下的牌能否按计划打出。';
}
function details(g){
  const items=[['结果',labels[g.result]],['套牌',g.deckName??deckLabels[g.deck]??'未记录'],['结算时间',new Date(g.finishedAt).toLocaleString('zh-CN',{hour12:false})],['对手职业',className(g.opponent)],['结束回合',g.turn],['完成动作',g.actions],['模型决策',g.modelCalls],['规则回退',g.fallbacks],['决策模型',g.model],['来源',g.environment==='guest'?sandboxText('沙盒'):'主电脑']];
  fill('detail-body',...items.filter(([,v])=>v!=null).map(([k,v])=>{const el=element('div',null,'detail-line');el.append(element('span',k),element('strong',v));return el}));
  const opening=element('section',null,'opening-review'),m=g.mulligan;
  opening.append(element('h3','起手复盘'));
  if(m){
    opening.append(element('p','换牌计划 · '+selectionText(m.plan)));
    opening.append(element('p',m.receipt?'服务器回执 · '+selectionText(m.receipt):'这场归档未记录完整换牌回执。'));
  }else opening.append(element('p','这场归档未记录换牌决策。'));
  $('detail-body').append(opening);
  if(!$('detail').open)$('detail').showModal();
}
$('close').onclick=()=>$('detail').close();
function gameRow(g){
  const btn=element('button',null,'game'),sig=element('span',null,'sigil '+(classes[g.opponent]?g.opponent:'')),words=element('span','对阵'+className(g.opponent),'game-title');
  const deck=deckLabels[g.deck]??g.deckName;
  sig.append(icon(g.opponent==='WARRIOR'?'shield':'swords'));words.append(element('small',date(g.finishedAt)+(deck?' · '+deck:'')+(g.turn!=null?' · 第 '+g.turn+' 回合':'')));
  const arrow=element('i');arrow.append(icon('chev'));btn.append(sig,words,element('span',labels[g.result],'result '+g.result),arrow);btn.onclick=()=>details(g);return btn;
}
function list(id,games){fill(id,...(games.length?games.map(gameRow):[element('p','暂无符合条件的结算记录','empty')]))}
function renderGuide(markdown){
  const nodes=[];let ul=null;
  for(const original of markdown.split(/\r?\n/)){
    const line=original.trim();if(!line||line.startsWith('# ')||line.startsWith('<!--')){ul=null;continue}
    if(line.startsWith('## ')){nodes.push(element('h3',line.slice(3)));ul=null}
    else if(line.startsWith('- ')){if(!ul){ul=element('ul');nodes.push(ul)}ul.append(element('li',line.slice(2)))}
    else{nodes.push(element('p',line));ul=null}
  }
  fill('guide-body',...nodes);
}
function recovery(g,reason){
  if(state.guestLocal&&!state.consoleMirrorVersion){
    if(!g.isolated)return '正在等待虚拟机控制服务启动。连接后将自动刷新。';
    if(g.readinessCode==='game_window')return '请在战网窗口完成账号验证。';
    if(g.readinessCode==='window_capture')return '请还原炉石窗口，将控制台移到游戏旁边。';
    return '';
  }
  if(!g.isolated&&g.label==='炉石虚拟机'&&g.configured)
    return '请先确认已登录虚拟机里的 Windows。若仍未连接，请在虚拟机内重启 Windows 并重新登录。';
  if(g.running||g.ready)return '';
  if(!g.isolated)return /重启/.test(reason)?'完成重启后，点击“启动沙盒”。':'点击“启动沙盒”连接游戏环境。';
  if(/显示(?:沙盒|虚拟机)|模型设置/.test(reason)||g.readinessCode&&g.readinessCode!=='unknown'&&reason.includes('请'))return '';
  const cause=reason.split('：').pop();
  if(/model|ollama|模型/i.test(cause)||g.readinessCode==='model')
    return '在启动器底栏打开“模型设置”，检查服务后点击“验证并应用兜底模型”。';
  return Array.isArray(g.decks)?'进入狂野天梯套牌选择页后，在控制台选择套牌并开始对战。':
    '点击启动器的“显示沙盒窗口”，进入狂野天梯，选中要使用的套牌，再点击“开始对战”。';
}
function deckName(d){
  const name=(d.name||deckLabels[d.profile]||String(d.id)).trim(),id=String(d.id);
  return name.endsWith(' '+id)?name.slice(0,-id.length).replace(/[ ·-]+$/,'')||name:name;
}
let deckOptions;
function renderDecks(g){
  const select=$('game-deck'),decks=g.decks;
  $('deck-field').hidden=!Array.isArray(decks)||g.running;
  if(!Array.isArray(decks)){
    $('deck-banner').setAttribute('data-profile',g.isolated?'priest-shadow':'active');
    $('bind-deck').hidden=true;
    $('decktitle').textContent=g.isolated?'狂野暗牧':sandboxText('等待连接沙盒');
    $('deck-summary').textContent=g.isolated?'30 张卡牌':'';return;
  }
  const options=JSON.stringify(decks);
  if(options!==deckOptions){
    const preferred=select.value||globalThis.localStorage?.getItem('lushi-game-deck');
    const rows=decks.map(d=>{
      const label=decks.some(other=>other!==d&&deckName(other)===deckName(d))?deckName(d)+' · '+d.id:deckName(d);
      const option=element('option',label+(d.available?'':'（待登记）'));option.value=d.id;return option;
    });
    const random=element('option','每局随机');random.value='random';random.disabled=!decks.some(d=>d.available);
    fill('game-deck',...rows,random);
    select.value=(preferred==='random'&&!random.disabled)||decks.some(d=>d.id===preferred)?preferred:
      decks.find(d=>d.available&&d.profile==='priest-shadow')?.id??decks.find(d=>d.available)?.id??decks[0]?.id??'';
    deckOptions=options;
  }
  select.disabled=!!busy||g.running;
  const selection=g.running?g.batchDeck:select.value;
  const d=decks.find(row=>row.id===selection);
  $('deck-banner').setAttribute('data-profile',d?.profile??selection??'active');
  $('bind-deck').hidden=!d||g.running||(d.available&&!g.ready);
  $('bind-deck').disabled=!!busy||!g.ready;
  $('bind-deck').textContent=d?.available?'重新登记套牌':'登记已选套牌';
  $('decktitle').textContent=d?deckName(d):selection==='random'?'每局随机':g.running?'批次进行中':'暂无可选套牌';
  $('deck-summary').textContent=d?d.size+' 张 · ID '+d.id:decks.filter(row=>row.available).length+' 副可用';
}
$('game-deck').onchange=()=>{globalThis.localStorage?.setItem('lushi-game-deck',$('game-deck').value);if(state)render()};
$('game-driver').onchange=()=>{if(state)renderBatch(state.guest)};
function renderDriver(g){
  const select=$('game-driver'),option=$('selfplay-option'),auto=$('auto-option');
  const profile=g.decks?.find(d=>d.id===$('game-deck').value&&d.available)?.profile;
  const networks=g.selfplayNetworks??{'priest-shadow':g.selfplayNetwork};
  const model=networks[profile],trial=g.candidateNetworks?.[profile],candidate=$('candidate-option');
  candidate.disabled=!trial;
  candidate.textContent=trial?'试用 '+trial:'试用候选网络（未安装或未固定套牌）';
  $('driver-field').hidden=!g.isolated||g.running;
  auto.disabled=!(g.decisionDriverVersion===2||g.legacyDriver===2);
  const fallback=state?.model;
  const fallbackName=state.guestLocal&&!state.consoleMirrorVersion?'主电脑上的语言模型':/deepseek/i.test(fallback?.name??'')?'DeepSeek':'语言模型';
  $('fallback-option').textContent='只用'+fallbackName+(fallback?.hasApiKey===false?'（未保存密钥）':'');
  auto.textContent='自动匹配策略网络'+(fallback?.hasApiKey===false?'（兜底缺密钥）':'');
  option.disabled=!model;
  option.textContent=model?'指定 '+model:'指定套牌网络';
  if(!select.value||select.value==='auto'&&auto.disabled||select.value==='selfplay'&&option.disabled||select.value==='candidate'&&candidate.disabled)
    select.value=auto.disabled?'language':'auto';
  select.disabled=!!busy||!connected||g.running;
  const driver=g.running?g.batch?.driver??g.batchDriver:select.value;
  const network=g.running?g.batch?.decisionModel:driver==='candidate'||driver==='auto'&&profile==='warlock-discard'?trial:driver!=='language'&&model;
  const label=network?'策略网络 · '+network:driver==='auto'&&(!profile||g.running)?'自动匹配策略网络':
    driver==='selfplay'?'指定套牌网络':fallback?.name?'语言模型 · '+fallback.name:state.guestLocal?'主电脑上的语言模型':'请在启动器中选择模型';
  message('active-model',g.isolated?label:'');
  $('active-model').title=network&&fallback?.name?'兜底模型 · '+fallback.name:label;
}
const batchStages={starting:'准备对战',queueing:'准备匹配',matching:'匹配中',playing:'对战中',settling:'记录本局结果',
  between_games:'局间准备',reconnecting:'正在恢复对战',stopped:'本批已结束'};
const recoveryStages=new Map([
  ['menu_unready','正在确认套牌选择页'],['match_rejected','战网拒绝匹配，正在恢复'],
  ['client_disconnected','炉石已断线，正在重连'],['game_unresponsive','对局无响应，正在恢复'],
  ['deck_rescan','正在重启炉石并重新核验套牌'],
  ['input_blocked','输入受阻，正在核对当前局面'],
  ['queue_pending','正在核实匹配结果']
]);
function recoveryStage(g){
  if(g.rebooting)return '炉石重启后仍断线，准备重启虚拟机，保留原截止时间'
  return recoveryStages.get(g.batch?.recoveryReason)??(g.batch?'正在恢复对战':'正在准备对战');
}
function duration(ms){
  const minutes=Math.max(0,Math.ceil(ms/60000));
  if(minutes<60)return minutes+' 分钟';
  return Math.floor(minutes/60)+' 小时'+(minutes%60?' '+minutes%60+' 分钟':'');
}
function renderProgress(g,stopping){
  const batch=g.batch;
  const active=connected&&g.running;
  const ended=connected&&!g.running&&(batch?.phase==='stopped'||g.lastBatch);
  $('batch-progress').hidden=!active&&!ended;
  if(!active&&!ended)return;
  const phase=ended?'stopped':batch?.phase;
  const recovering=active&&(phase==='reconnecting'||g.readinessCode==='reconnecting');
  const stage=recovering?recoveryStage(g):batchStages[phase]??(g.readinessCode==='preparing'?'启动前检查':stopping?'等待本局结算':'批次运行中');
  const ordinal=active&&batch?.currentGame&&['queueing','matching','playing','settling','reconnecting'].includes(phase)?'第 '+batch.currentGame+' 局 · ':'';
  message('batch-stage',ordinal+stage);
  const count=batch?.gameLimit;
  const deadline=g.deadline??batch?.deadline;
  message('batch-score',batch?'已结算 '+batch.games+(count?' / '+count:'')+' 局 · '+batch.wins+' 胜 '+batch.losses+' 负'+(batch.ties?' '+batch.ties+' 平':''):'');
  const bar=$('batch-bar');
  const span=deadline&&batch?.startedAt&&deadline-batch.startedAt;
  bar.hidden=!active||!batch||(!count&&!(span>0));
  if(!bar.hidden)bar.value=Math.min(100,Math.max(0,100*(count?batch.games/count:(Date.now()-batch.startedAt)/span)));
  const driver=batch?.driver??(active?g.batchDriver:null);
  const driverLabel=batch?.decisionModel?'策略网络 '+batch.decisionModel:driver==='auto'?'自动匹配策略网络':driver==='selfplay'?'策略网络':driver==='candidate'?'候选网络':driver==='language'?'语言模型':'';
  const summary=sandboxText(batch?.message||g.lastBatch);
  const detail=ended?[batch?.finishedAt?date(batch.finishedAt):'',batch?summary.replace(/^上一批已结算 [^：]+：/,'').replace(/。$/,''):summary,driverLabel]:
    [driverLabel,deadline&&!stopping?'剩余 '+duration(deadline-Date.now()):''];
  for(const [key,label,unit] of [['interruptedGames','已结算中执行中断','局'],['pendingGames','待核实','局'],
    ['menuWaits','局间等待','次'],['inputBlocks','输入受阻','次'],['inputGames','输入受阻','局'],['clientDisconnects','客户端断线','次'],
    ['clientRestarts','炉石重启','次'],['vmReboots','虚拟机重启','次']]){
    if(Number.isSafeInteger(batch?.[key])&&batch[key]>0)detail.push(label+' '+batch[key]+' '+unit);
  }
  if(Number.isSafeInteger(batch?.autoTotal)&&batch.autoTotal>0&&Number.isSafeInteger(batch.autoCompleted)){
    const verdict=batch.autoTotal<100?'未满 100 局':batch.autoPassed?'达到 99% 目标':'未达 99% 目标';
    detail.push('完整自动执行率 '+batch.autoCompleted+'/'+batch.autoTotal+'（'+
      (100*batch.autoCompleted/batch.autoTotal).toFixed(2)+'%，'+verdict+'）');
  }
  if(active&&deadline&&!stopping&&g.timedVMRecovery&&!batch?.vmReboots&&!g.rebooting)
    detail.push('断线保护已开，必要时重启虚拟机一次');
  if(batch?.retries)detail.push('游戏恢复已重试 '+batch.retries+' 次');
  if(batch?.skippedDeckCount)detail.push('本批已跳过 '+batch.skippedDeckCount+' 副未能核验的套牌');
  if(batch?.automaticRecoveries)detail.push('控制器重启 '+batch.automaticRecoveries+' 次');
  message('batch-detail',detail.filter(Boolean).join(' · '));
}
function renderBatch(g){
  $('batch-environment').textContent=sandboxText('沙盒对战');
  renderDecks(g);renderDriver(g);
  const reconnect=g.isolated&&!g.ready&&!g.running&&g.readinessCode==='reconnect';
  const expired=!!(g.running&&g.deadline&&Date.now()>=g.deadline);
  const stopping=g.running&&(g.readinessCode==='stopping'||expired);
  const restore=g.isolated&&!g.running&&(reconnect||g.canRecoverMatch&&['deck_menu','game_window'].includes(g.readinessCode));
  const recovering=g.running&&(g.readinessCode==='reconnecting'||g.batch?.phase==='reconnecting');
  const name=!connected?'沙盒状态未知':stopping?'等待本局结算':recovering?(g.batch?.recoveryReason==='client_disconnected'?'正在重连':'正在恢复'):g.running?(batchStages[g.batch?.phase]??'沙盒运行中'):g.ready?'已就绪':reconnect?'游戏已断线':g.isolated?'未在对战':'沙盒未连接';
  const tone=!connected||!g.isolated||reconnect?'offline':stopping||recovering||(!g.running&&!g.ready)?'warning':'online';
  $('envpill').replaceChildren(element('i'),document.createTextNode(sandboxText(name)));
  $('envpill').setAttribute('data-tone',tone);
  $('battle').setAttribute('data-tone',tone);
  $('battle').setAttribute('data-running',String(!!g.running));
  $('battle-fields').hidden=!!g.running||!g.isolated;
  let reason=sandboxText(g.reason);
  if(state.guestLocal&&!state.consoleMirrorVersion&&g.readinessCode==='game_window')reason='正在等待炉石窗口。';
  if(reason===sandboxText(g.lastBatch)||/^(?:沙盒|虚拟机)?批次提前停止|^控制器提前退出/.test(reason))reason='';
  if(!reason)reason=g.running?'当前批次正在进行。':g.ready?'已进入套牌选择界面，可以匹配。':
    reconnect?'炉石已断开连接。':g.isolated?'沙盒已连接，尚未确认游戏就绪。':'尚未连接沙盒。';
  if(reconnect)reason='炉石已断线。重新连接后将核对套牌并开始匹配。';
  if(recovering)reason=recoveryStage(g)+'。';
  if(stopping)reason=(expired?'本批次已到时。':'已收到停止请求。')+'已匹配的对局将正常结算，之后停止匹配。';
  message('batch-deadline',connected&&g.running&&g.deadline&&!stopping?'停止匹配时间 · '+date(new Date(g.deadline).toISOString()):'');
  $('guest-info').textContent=connected?sandboxText(reason):'正在等待控制台恢复连接。';
  message('guest-help',connected&&!reconnect?sandboxText(recovery(g,reason)):'');
  if($('graphics-alert'))message('graphics-alert',connected&&g.isolated&&g.graphics3D===false?
    '未检测到虚拟机 3D 加速，炉石可能卡顿。请等对局结束后正常关闭虚拟机，再重新开机。':'');
  $('batch-result').textContent=sandboxText(g.lastBatch);$('previous-batch').hidden=!g.running||!g.lastBatch;
  renderProgress(g,stopping);
  const locked=!!busy||!connected;
  const canOpenGame=(state.guestLocal||state.consoleMirrorVersion)&&g.isolated&&!g.running&&g.readinessCode==='game_window';
  $('sandbox').hidden=state.guestLocal?!canOpenGame:g.isolated&&!canOpenGame;
  $('sandbox').disabled=locked||$('sandbox').hidden;
  if($('sandbox-label'))$('sandbox-label').textContent=canOpenGame?'打开炉石':sandboxText('启动沙盒');
  if($('restart-game')){
    const canRestart=state.consoleMirrorVersion&&g.isolated&&!g.running&&['ready','reconnect','deck_menu'].includes(g.readinessCode);
    $('restart-game').hidden=!canRestart;
    $('restart-game').disabled=locked||!canRestart;
  }
  if($('game-notice'))message('game-notice',connected?sandboxText(state.gameNotice):'');
  const unavailable=Array.isArray(g.decks)&&!g.decks.some(d=>d.available&&(d.id===$('game-deck').value||$('game-deck').value==='random'));
  const blocked=g.readinessCode&&!g.ready&&!restore;
  $('start').disabled=!!(locked||!g.isolated||g.running||unavailable||blocked);$('start').hidden=g.running;
  $('start-label').textContent=busy==='start'?(restore?'正在恢复…':'正在检查…'):reconnect?'重新连接并开始':restore?'恢复并开始':'开始对战';
  $('stop').disabled=locked||!g.running||stopping;$('stop').hidden=!g.running;
  $('stop-label').textContent=stopping?'本局结束后停止':'停止续局';
  $('batch-mode').hidden=!!g.running;
  $('hours-field').hidden=g.running||$('batch-mode').value!=='hours';
  $('count-field').hidden=g.running||$('batch-mode').value==='hours';
  for(const id of ['batch-mode','hours','count'])$(id).disabled=busy==='start'||g.running;
}
function render(){
  const {games,stats:s,guest:g,historyWarning}=state;
  const profile=$('guide-deck').value||'priest-shadow';
  const guide=state.guides?.[profile]??(profile==='priest-shadow'?state.guide:'')??'';
  $('guide-title').textContent=deckLabels[profile]+' · 实战攻略';
  const batches=(state.batches??[]).filter(b=>(b.profile??'priest-shadow')===profile);
  const selected=$('review-batch').value,review=state.review;
  const localOnly=state.guestLocal&&!state.consoleMirrorVersion;
  $('review-batch').hidden=$('review-apply').hidden=localOnly;
  const options=JSON.stringify(batches.map(({tag,finishedAt,games})=>[tag,finishedAt,games]));
  if(options!==batchOptions){
    batchOptions=options;
    fill('review-batch',...(batches.length?batches.map(batch=>{
      const option=element('option',date(batch.finishedAt)+' · '+batch.games+' 局');option.value=batch.tag;return option;
    }):[element('option','暂无批次')]));
    if(batches.some(batch=>batch.tag===selected))$('review-batch').value=selected;
  }
  $('review-batch').disabled=!connected||!!busy||!batches.length||review?.running===true;
  $('review-apply').disabled=$('review-batch').disabled;
  $('guide-deck').disabled=busy==='review';
  $('review-info').textContent=(review&&(review.profile??'priest-shadow')===profile&&review.message!=null?sandboxText(review.message):null)??(batches.length
    ?'复盘只使用所选批次的'+deckLabels[profile]+'对局，更新后的提示词从下一批生效。'
    :'暂无包含至少两局已结算'+deckLabels[profile]+'的批次。');
  if(localOnly)$('review-info').textContent='请在主电脑的控制台发起 Codex 复盘。';
  renderBatch(g);
  fill('rate',document.createTextNode(s.winRate??'—'),element('span',s.winRate==null?'':'%'));fill('total',document.createTextNode(s.games),element('span','场'));
  fill('avg',document.createTextNode(s.averageTurns??'—'),element('span','回合'));$('wl').textContent=s.wins+' 胜 · '+s.losses+' 负 · '+s.ties+' 平';
  list('recent',games.slice(0,4));
  const recent=games.slice(0,10).reverse();
  message('form-title',recent.length?'近 '+recent.length+' 局 · '+recent.filter(g=>g.result==='Win').length+' 胜':'近期战绩');
  fill('form-strip',...(recent.length?recent.map(game=>{
    const mark=element('button',{Win:'胜',Loss:'负',Tie:'平'}[game.result],'mark '+game.result);
    mark.title=date(game.finishedAt)+' · 对阵'+className(game.opponent)+' · '+labels[game.result];
    mark.setAttribute('aria-label',mark.title);
    mark.onclick=()=>details(game);
    return mark;
  }):[element('small','暂无对局')]));
  const deck=$('history-deck').value;
  const stats=deck?state.statsByDeck?.[deck]:s;
  $('history-rate').textContent=stats?.winRate!=null?stats.winRate+'%':'—';
  $('history-score').textContent=stats?.games?stats.games+' 场 · '+stats.wins+' 胜 · '+stats.losses+' 负 · '+stats.ties+' 平':'暂无已结算对局';
  list('records',games.filter(x=>(!deck||x.deck===deck)&&(!$('filter').value||x.result===$('filter').value)));
  const tips=[];
  if(games.length){
    const opening=openingReview(games);
    if(opening)tips.push(opening);
    else {const g=games[0];tips.push('最近一局对阵'+className(g.opponent)+(g.turn?'，第 '+g.turn+' 回合结算':'')+'，结果为'+labels[g.result]+'。');}
    const rows=games.filter(x=>x.modelCalls!=null&&x.fallbacks!=null);
    if(rows.length)tips.push('有决策记录的 '+rows.length+' 局共调用模型 '+rows.reduce((s,x)=>s+x.modelCalls,0)+' 次，规则回退 '+rows.reduce((s,x)=>s+x.fallbacks,0)+' 次。');
  }else tips.push('完成一局后，这里将展示对局结果与决策记录。');
  if(historyWarning)tips.push(sandboxText(historyWarning));
  fill('insights',...tips.map(t=>element('p',t)));
  if(guideVersion!==guide){renderGuide(guide);guideVersion=guide}
}
$('filter').onchange=()=>state&&render();
for(const id of ['history-deck','guide-deck']){
  const saved=globalThis.localStorage?.getItem('lushi-'+id);
  if(Object.hasOwn(deckLabels,saved))$(id).value=saved;
  $(id).onchange=()=>{
    globalThis.localStorage?.setItem('lushi-'+id,$(id).value);
    if(id==='guide-deck')message('review-feedback','');
    if(state)render();
  };
}
$('batch-mode').onchange=()=>{
  const timed=$('batch-mode').value==='hours';
  $('hours-field').hidden=!timed;$('count-field').hidden=timed;
};
async function refresh(force=false){
  if(!force&&(refreshing||busy))return;
  const version=++readVersion;refreshing=true;
  try{
    const res=await fetch('/api/overview',{signal:AbortSignal.timeout(20000)});
    if(!res.ok)throw Error();
    const current=await res.json();
    if(version!==readVersion)return;
    connected=true;state=current;message('connection-warning','');render();
  }catch{
    if(version!==readVersion)return;
    connected=false;message('connection-warning','无法读取本机控制台。页面会自动重试，也可在启动器重新打开控制台。');
    if(state)render();
  }finally{if(version===readVersion)refreshing=false}
}
async function command(path){
  if(busy||!state||!connected)return;
  if(path==='stop'&&$('stop').disabled)return;
  const timed=$('batch-mode').value==='hours',count=Number($('count').value),hours=Number($('hours').value);
  const channel=path==='review'?'review-feedback':'feedback';
  if(path==='start'){
    if($('start').disabled||!state.guest.isolated||state.guest.running)return;
    if(timed&&(!Number.isFinite(hours)||Math.round(hours*3600000)<1||!Number.isFinite(new Date(Date.now()+hours*3600000).getTime()))){message(channel,'请输入有效的持续小时数，例如 0.5 或 2。');return}
    if(!timed&&(!Number.isInteger(count)||count<1||count>100)){message(channel,'请输入 1 至 100 的整数局数。');return}
  }
  const payload=path==='start'?(timed?{hours}:{count}):path==='review'?{tag:$('review-batch').value,profile:$('guide-deck').value||'priest-shadow'}:{};
  if(path==='start'&&Array.isArray(state.guest.decks))payload.deck=$('game-deck').value;
  if(path==='start'&&['auto','selfplay','candidate'].includes($('game-driver').value))payload.driver=$('game-driver').value;
  if(path==='deck/bind')payload.deck=$('game-deck').value;
  // A poll already in flight may describe the previous batch. Only the read
  // launched after this command can restore the controls.
  busy=path;readVersion++;render();
  const recovery=state.guest.readinessCode==='reconnect'||state.guest.canRecoverMatch&&!state.guest.ready;
  const pending={start:recovery?'正在重新连接或启动炉石并检查套牌，请稍候…':'正在检查沙盒并提交对战请求…',stop:'正在提交停止续局请求…','sandbox/start':'正在启动沙盒…','game/restart':'正在提交炉石重启请求…',review:'正在提交 Codex 复盘…'};
  if(state.guestLocal)pending['sandbox/start']='正在请求战网打开炉石…';
  message(channel,path==='deck/bind'?'正在登记选中的套牌…':sandboxText(pending[path]));
  try{
    const res=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Lushi-Token':state.token},body:JSON.stringify(payload)});
    const data=await res.json();if(!res.ok)throw Error(data.error||'控制台拒绝了请求，请确认沙盒状态后重试。');
    const done={start:'已向沙盒提交对战请求。',stop:'已请求在本局结束后停止匹配。','sandbox/start':'已提交沙盒启动请求。',review:'已提交 Codex 复盘。'};
    message(channel,path==='start'||path==='stop'?'':sandboxText(data.message||done[path]||'套牌已登记。'));
  }catch(e){
    const unknown=['TypeError','SyntaxError'].includes(e.name);
    let reason=unknown?'未收到有效的控制台回复。请等状态刷新，确认操作结果后再重试。':sandboxText(e.message);
    if(path==='start'&&timed&&state.guest.timedBatches===false&&/按时长|按小时/.test(reason))reason+=' 可切换为“按局数”后重试。';
    message(channel,(path==='start'&&!unknown?'本次未能开始对战。':'')+reason);
  }finally{await refresh(true);busy='';if(state)render()}
}
$('start').onclick=()=>command('start');$('stop').onclick=()=>command('stop');$('sandbox').onclick=()=>command('sandbox/start');
$('review-apply').onclick=()=>command('review');
$('bind-deck').onclick=()=>command('deck/bind');
if($('restart-game'))$('restart-game').onclick=()=>command('game/restart');
refresh();setInterval(()=>{if(!document.hidden)refresh()},8000);

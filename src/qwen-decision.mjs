import {clockToday} from './mulligan-retry.mjs';

// Each loop owns one game. Only spend the longer allowance once per observed
// server turn, even if another choice or a retry follows the first request.
export function createQwenBudget(now=Date.now){
  let lastComparison;
  return (board,choices,limitMs)=>{
    const fastMs=Math.min(5000,limitMs);
    const clock=board?.turnClock;
    const at=now(),start=clockToday(clock?.startedAt,at);
    if(!board?.me?.current||board.step!=='MAIN_ACTION'||board.choice?.type==='MULLIGAN'||
        start===null||!(clock.seconds>0))return {think:false,timeoutMs:fastMs};
    const elapsed=at-start;
    if(elapsed<0)return {think:false,timeoutMs:fastMs};
    // Use the local player's reported TIMEOUT and allow time to execute the
    // selected action and confirm the result. A reconnect snapshot has no start.
    const available=Math.floor(clock.seconds*1000-elapsed-10000);
    const key=[board.gameNumber,board.turn,clock.startedAt].join('/');
    const think=lastComparison!==key&&choices>=3&&limitMs>5000&&available>=limitMs;
    if(think)lastComparison=key;
    return {think,timeoutMs:Math.max(0,Math.min(available,think?limitMs:fastMs))};
  };
}

// Notes explain interactions the printed card text leaves the player to work
// out. Current costs, statuses and stats always come from the public board.
const notes={
  SCH_514:'先对己方英雄造成基础3伤，再拿回本局死亡的两个友方随从。先算自伤，回手不会直接召唤。',
  SW_448:'开局时牌库中的法术全为暗影才会进入暗影形态。后续英雄技能看场上实际技能。',
  DS1_233:'基础5伤只能打敌方英雄。算斩杀时分别检查法伤、虚触和对方护甲。',
  GVG_009:'战吼对双方英雄各打3点。虚触会分别增加两边的伤害，先算自己能否活下来。',
  YOD_032:'本回合已经对敌方英雄造成的伤害会减费。先打脸再看手中实际费用。',
  SW_012:'武器在场时，每施放一个暗影法术，结算后对所有敌人打1并失去1耐久。先装刀才有触发。',
  SW_444:'本回合任一英雄已经受伤才会抽一张暗影法术。只给随从造成伤害不能满足条件。',
  SW_446:'在场生效时，两个英雄每次受到伤害都额外加1。会放大自伤，对随从的伤害不变。',
  NX2_019:'先对选定随从打基础2伤，只有这次将它击杀才对敌方英雄打基础3伤。检查圣盾和当前生命。',
  WW_331:'亡语把可交易的蛇油放入手牌。下随从的当下没有过牌。',
  TOY_381:'在场生效时己方英雄技能变为0费。已用过的技能不会因此刷新。',
  VAC_419:'基础4伤同时打双方英雄。逐边计算护甲、法伤、虚触和免疫，避免把自己送走。',
  GDB_310:'提供法伤+1；法术迸发首次触发时抽两张法术。手牌空间和牌库余量都要检查。',
  BE_221:'抽一张并使该牌减2费；接下来打出的一个暗影法术会重复这个效果。抽到什么要等结算。',
  BE_223:'对随机敌人打基础3伤，下一张暗影法术还会重复。敌方有随从时不能保证打脸。',
  BE_012:'必须在这张牌留在手中期间施放一张暗影法术，战吼才能选克苏恩技能。未确认就绪时别预支收益。',
  YOD_022:'先下艇长，再打出随从才会对全体随从各打1。己方铸甲师或恒金巡游者能借此叠甲。',
  BOT_059:'它每次受到伤害都给己方英雄加2甲。多段伤害分别触发，只算它还在场时受到的伤害。',
  YOP_032:'战吼给双方英雄各4甲。抗快攻看己方能多扛多少，同时计入对方护甲。',
  EX1_410:'按己方当前护甲对一个随从造成伤害，施放不会消耗护甲。先叠甲可以提高解牌上限。',
  TOY_907:'零护甲时这张牌为0费并获得6甲。想用其他牌叠甲时先检查出牌顺序。',
  AV_109:'立即获得10甲，下个己方回合开始时失去5甲。本回合可先叠甲再用裂盾一击或盾牌猛击。',
  EX1_606:'先获得5甲再抽1张。空牌库时用叠甲后的有效生命计算疲劳。',
  EX1_402:'每有一个友方随从受到伤害就获得1甲。群伤可触发多次，同时检查己方随从损失。',
  LOOT_367:'战吼按当时敌方随从数每个加2甲。需要群解时先比较叠甲和清场的顺序。',
  BT_117:'对所有随从依次结算一轮群伤，重复至有随从死亡。第一个死亡就停止，不能保证清空高血随从。',
  AT_064:'对一个合法目标打基础3伤，再加3甲。比较解掉攻击者能少吃的伤害。',
  TTN_469:'本回合己方护甲发生过变化才抽两张。先叠甲可激活，再检查手牌上限和疲劳。',
  DED_518:'主目标随从受基础3伤，其他所有随从受基础1伤。主目标不再额外吃那1点。',
  DEEP_010:'对全体随从造成三轮基础1伤。上回合施放过法术可减2费，以手中当前费用为准。',
  YOG_502:'按己方当前护甲对全体随从造成伤害。锻造版先加3甲再计算；会伤到己方随从。',
  YOG_502t:'已经锻造：先获得3甲，再按新的护甲值对全体随从打伤害。清场后护甲仍在。',
  TID_714:'嘲讽。战吼探底选一张放到牌库顶，按其费用叠甲；这一步没有抽进手牌。',
  AV_108:'己方每点护甲减1费，对所有随从打基础5伤。检查先叠甲能否当回合群解。',
  REV_018:'构筑时允许40张且起始生命为40。打出王子本身不会回血。',
  SCH_526:'战吼让其他所有随从生命变1，亡语才对全体随从打1。若没有后续伤害，对面仍能攻击。',
  BT_781:'英雄每次本应受到伤害时改为消耗1耐久。大额单次伤害和多个小额伤害分别计算。',
  BOT_548:'突袭可立即打随从，吸血按实际造成伤害回复；圣盾和嘲讽也影响交换。磁力需要友方机械。',
  EX1_407:'除随机一个外消灭所有随从。敌我都有可能留下，不能确定留下谁；留意亡语。',
  GDB_142:'抽牌、打牌和牌被摧毁都会减费，以手中费用为准。战吼消灭其他所有随从，也包括友方。'
};

export function visibleCardNotes(board,questions){
  if(!board?.me)return {};
  const hand=board.me.hand??[];
  const inPlay=[...(board.opponent?.board??[]),...(board.me.board??[])]
    .filter(c=>!Number(c.SILENCED)&&!Number(c.DORMANT));
  const visible=[...(board.choice?.entities??[]),board.choice?.source,...hand,...inPlay].filter(Boolean);
  const byEntity=new Map(visible.filter(c=>c.entityId!=null).map(c=>[c.entityId,c]));
  const involved=Object.values(questions).flatMap(q=>Object.values(q.criteria??{}))
    .flatMap(c=>[byEntity.get(c?.entityId),byEntity.get(c?.targetId)]).filter(Boolean);
  const result={},seen=new Set();
  for(const c of [...involved,...visible]){
    const id=c.cardId?.replace(/^CORE_/,'');
    if(!Object.hasOwn(notes,id)||seen.has(id))continue;
    seen.add(id);result[c.cardId]=notes[id];
    if(seen.size===8)break;
  }
  return result;
}

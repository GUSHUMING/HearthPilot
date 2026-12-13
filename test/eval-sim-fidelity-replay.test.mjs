// §4 独立回放核验：给定对局记录逐动作重放，把模拟器预测与我方操作后的真实公开状态比对，
// 差异按机制分类。这里全部用合成 Power.log（最小卡表）做单元测试，不读真实归档、不写文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  diff, classifyDiff, replayText, replayStable, replayDecisions, replayDecisionsStable, summaryMarkdown, parseArgs,
} from '../src/eval-sim-fidelity.mjs';

// 最小卡表：publicState 只取 name/text/baseCost/baseAttack/baseHealth，body 取 raw。
const cards = {
  CS2_120: {id: 'CS2_120', name: 'River Crocolisk', cost: 2, type: 'MINION', attack: 2, health: 3, text: ''},
  CS2_182: {id: 'CS2_182', name: 'Chillwind Yeti', cost: 4, type: 'MINION', attack: 4, health: 5, text: ''},
  CS2_029: {id: 'CS2_029', name: 'Fireball', cost: 4, type: 'SPELL', text: 'Deal 6 damage.'},
  HERO_ME: {id: 'HERO_ME', name: 'Me', type: 'HERO', health: 30, text: ''},
  HERO_OPP: {id: 'HERO_OPP', name: 'Opp', type: 'HERO', health: 30, text: ''},
  XX_UNMODELLED: {id: 'XX_UNMODELLED', name: 'Do Nothing', cost: 2, type: 'SPELL', text: ''},
};

const P = 'D 00:00:00 GameState.DebugPrintPower() - ';
const O = 'D 00:00:00 GameState.DebugPrintOptions() - ';
const p = s => P + s;
const o = s => O + s;
const tagged = (tag, value) => p(`tag=${tag} value=${value}`);
const playBlock = (id, cardId, name, player) =>
  p(`BLOCK_START BlockType=PLAY Entity=[entityName=${name} id=${id} zone=HAND zonePos=1 cardId=${cardId} player=${player}] EffectCardId= EffectIndex=0 Target=0 SubOption=-1`);
const attackBlock = (id, cardId, name, targetId, targetName) =>
  p(`BLOCK_START BlockType=ATTACK Entity=[entityName=${name} id=${id} zone=PLAY zonePos=1 cardId=${cardId} player=1] EffectCardId= EffectIndex=0 Target=[entityName=${targetName} id=${targetId} zone=PLAY player=2] SubOption=-1`);

// 一局：我方第 1 回合打出随从，下一回合用随从打脸；可选对手公开动作与两处伤害差异。
function gameLog({card = 'CS2_120', cardName = 'River Crocolisk', minionDamage = 0, heroDamage = 2,
  attack = true, opponentPlay = false, finalOptions = true} = {}) {
  const L = [];
  L.push(p('CREATE_GAME'));
  L.push(p('GameEntity EntityID=1'));
  L.push(tagged('STATE', 'RUNNING'));
  L.push(tagged('STEP', 'MAIN_ACTION'));
  L.push(tagged('TURN', '1'));
  L.push(tagged('GAME_SEED', '424242'));
  L.push(p('Player EntityID=2 PlayerID=1'));
  L.push(tagged('CONTROLLER', '1'));
  L.push(tagged('CURRENT_PLAYER', '1'));
  L.push(tagged('RESOURCES', '2'));
  L.push(tagged('RESOURCES_USED', '0'));
  L.push(p('Player EntityID=3 PlayerID=2'));
  L.push(tagged('CONTROLLER', '2'));
  L.push(tagged('RESOURCES', '2'));
  L.push(tagged('RESOURCES_USED', '0'));
  L.push(p('FULL_ENTITY - Creating ID=10 CardID=HERO_ME'));
  L.push(tagged('CONTROLLER', '1'));
  L.push(tagged('CARDTYPE', 'HERO'));
  L.push(tagged('ZONE', 'PLAY'));
  L.push(tagged('HEALTH', '30'));
  L.push(p('FULL_ENTITY - Creating ID=11 CardID=HERO_OPP'));
  L.push(tagged('CONTROLLER', '2'));
  L.push(tagged('CARDTYPE', 'HERO'));
  L.push(tagged('ZONE', 'PLAY'));
  L.push(tagged('HEALTH', '30'));
  L.push(p(`FULL_ENTITY - Creating ID=6 CardID=${card}`));
  L.push(tagged('CONTROLLER', '1'));
  L.push(tagged('CARDTYPE', cards[card]?.type ?? 'MINION'));
  L.push(tagged('ZONE', 'HAND'));
  L.push(tagged('COST', String(cards[card]?.cost ?? 2)));
  if ((cards[card]?.type ?? 'MINION') === 'MINION') {
    L.push(tagged('ATK', '2'));
    L.push(tagged('HEALTH', '3'));
  }
  L.push(tagged('ZONE_POSITION', '1'));
  if (opponentPlay) {
    L.push(p('FULL_ENTITY - Creating ID=20 CardID='));
    L.push(tagged('CONTROLLER', '2'));
    L.push(tagged('CARDTYPE', 'MINION'));
    L.push(tagged('ZONE', 'HAND'));
    L.push(tagged('ZONE_POSITION', '1'));
  }
  // The real log writes these two game lines after the snapshot; power.mjs learns which side is
  // ours from them, so they must come after the Player entities exist.
  L.push('D 00:00:00 GameState.DebugPrintGame() - PlayerID=1, PlayerName=PlayerOne');
  L.push('D 00:00:00 GameState.DebugPrintGame() - PlayerID=2, PlayerName=PlayerTwo');
  L.push(o('id=1'));
  L.push(o('option 0 type=END_TURN mainEntity= error=NONE'));
  L.push(o('option 1 type=POWER mainEntity=6 error=NONE'));
  L.push(playBlock(6, card, cardName, 1));
  L.push(p('TAG_CHANGE Entity=6 tag=ZONE value=PLAY'));
  L.push(p('TAG_CHANGE Entity=2 tag=RESOURCES_USED value=2'));
  if (minionDamage) L.push(p(`TAG_CHANGE Entity=6 tag=DAMAGE value=${minionDamage}`));
  L.push(p('BLOCK_END'));
  L.push(o('id=2'));
  L.push(o('option 0 type=END_TURN mainEntity= error=NONE'));
  L.push(p('TAG_CHANGE Entity=GameEntity tag=TURN value=3'));
  if (opponentPlay) {
    L.push(playBlock(20, 'CS2_182', 'Chillwind Yeti', 2));
    L.push(p('TAG_CHANGE Entity=20 tag=ZONE value=PLAY'));
    L.push(p('TAG_CHANGE Entity=3 tag=RESOURCES_USED value=4'));
    L.push(p('BLOCK_END'));
  }
  L.push(o('id=3'));
  L.push(o('option 0 type=END_TURN mainEntity= error=NONE'));
  if (attack) {
    L.push(o('option 1 type=ATTACK mainEntity=6 error=NONE'));
    L.push(o('target 0 entity=11 error=NONE'));
    L.push(attackBlock(6, card, cardName, 11, 'Opp'));
    L.push(p(`TAG_CHANGE Entity=11 tag=DAMAGE value=${heroDamage}`));
    L.push(p('BLOCK_END'));
    if (finalOptions) {
      L.push(o('id=4'));
      L.push(o('option 0 type=END_TURN mainEntity= error=NONE'));
    }
  }
  L.push(p('TAG_CHANGE Entity=2 tag=PLAYSTATE value=WON'));
  return L.join('\n') + '\n';
}

const sha256 = text => createHash('sha256').update(text).digest('hex');

test('classifyDiff: 每条 diff 归到一个机制与一侧', () => {
  const cases = {
    'me:minion hp': ['damage_or_healing', 'me', 'minion hp'],
    'opp:hero health': ['damage_or_healing', 'opp', 'hero health'],
    'me:minion atk': ['attack_change', 'me', 'minion atk'],
    'opp:hero atk': ['attack_change', 'opp', 'hero atk'],
    'me:minion armor': ['armor', 'me', 'minion armor'],
    'me:minion ds': ['divine_shield', 'me', 'minion ds'],
    'me:minion taunt': ['taunt', 'me', 'minion taunt'],
    'opp:minion dormant': ['dormant', 'opp', 'minion dormant'],
    'me:minion frozen': ['freeze', 'me', 'minion frozen'],
    'me:minion predicted, not there': ['body_lifecycle', 'me', 'minion'],
    'opp:token predicted, not there': ['body_lifecycle', 'opp', 'token'],
    'me:hero predicted, not there': ['body_lifecycle', 'me', 'hero'],
    'opp:minion there, not predicted': ['body_lifecycle', 'opp', 'minion'],
    'hand:card predicted, gone': ['hand_change', 'hand', 'card'],
    'hand:card gained': ['hand_change', 'hand', 'card'],
    mana: ['mana', 'global', 'mana'],
    weapon: ['weapon', 'global', 'weapon'],
    'something new': ['other', 'global', 'something new'],
  };
  for (const [raw, [mechanism, side, field]] of Object.entries(cases))
    assert.deepEqual(classifyDiff(raw), {raw, mechanism, side, field}, raw);
});

test('diff: 未建模的随从与缺失实体会被识别，同字段差异去重', () => {
  const body = over => ({id: 6, type: 'MINION', atk: 2, hp: 3, armor: 0, ds: false, taunt: false, dormant: false, frozen: false, ...over});
  const hero = over => ({id: 10, type: 'HERO', atk: 0, hp: 30, armor: 0, ...over});
  const real = {me: [hero({}), body({})], opp: [hero({id: 11})], hand: [], mana: 0, weapon: null};
  assert.deepEqual(diff(real, real), {miss: [], renamed: false});
  const pred = {...real, me: [hero({}), body({hp: 2})]};
  assert.deepEqual(diff(pred, real).miss, ['me:minion hp']);
  const missing = {...real, me: [hero({}), body({id: -1, type: 'MINION'})]};
  // 同样的数值只是实体 id 不同（模拟器给随从换了个 id）：棋盘对，签名不对，标 renamed 而不是差异。
  assert.deepEqual(diff(missing, real), {miss: [], renamed: true});
  const different = {...real, me: [hero({}), body({id: -1, hp: 2})]};
  assert.deepEqual(diff(different, real).miss, ['me:token predicted, not there', 'me:minion there, not predicted']);
});

test('replay: 打出随从与随从打脸两次都与真实状态一致', () => {
  const text = gameLog();
  const report = replayText(text, {cards, plain: true});
  assert.equal(report.mode, 'replay');
  assert.equal(report.source.complete, true);
  assert.equal(report.source.sha256, sha256(text));
  assert.equal(report.source.bytes, Buffer.byteLength(text));
  assert.equal(report.summary.games, 1);
  assert.equal(report.summary.ownActions, 2);
  assert.equal(report.summary.opponentActions, 0);
  assert.equal(report.summary.covered, 2);
  assert.equal(report.summary.exactClaimed, 2);
  assert.equal(report.summary.matched, 2);
  assert.equal(report.summary.mismatched, 0);
  assert.equal(report.summary.agreementRate, 1);
  assert.deepEqual(report.actions.map(a => a.status), ['matched', 'matched']);
  assert.equal(report.actions[0].kind, 'play');
  assert.equal(report.actions[0].label, 'play River Crocolisk');
  assert.equal(report.actions[0].game, 1);
  assert.equal(report.actions[1].kind, 'attack');
  assert.equal(report.actions[1].label, 'attack minion>face');
  assert.deepEqual(report.actions[0].diffs, []);
  assert.match(report.actions[0].before, /^\[/);
  assert.match(report.actions[0].predicted, /^\[/);
  assert.match(report.actions[0].actual, /^\[/);
  assert.equal(report.freeze.deterministic, true);
  assert.match(report.freeze.simVersion, /^[0-9a-f]{12}$/);
  assert.deepEqual(report.freeze.gameSeeds, [424242]);
});

test('replay: 我方随从被打 1 次伤害时逐状态比对报出 hp 差异', () => {
  const report = replayText(gameLog({minionDamage: 1}), {cards, plain: true});
  assert.equal(report.actions[0].status, 'mismatch');
  assert.deepEqual(report.actions[0].diffs, [{
    raw: 'me:minion hp', mechanism: 'damage_or_healing', side: 'me', field: 'minion hp',
  }]);
  assert.equal(report.summary.mismatched, 1);
  assert.equal(report.summary.matched, 1);
  assert.equal(report.summary.agreementRate, 0.5);
  assert.deepEqual(report.summary.mechanisms, {damage_or_healing: 1});
  assert.equal(report.actions[1].status, 'matched', '攻击动作不受出牌阶段的差异影响');
});

test('replay: 打脸伤害与真实不符时报 hero health 差异', () => {
  const report = replayText(gameLog({heroDamage: 1}), {cards, plain: true});
  assert.equal(report.actions[1].status, 'mismatch');
  assert.deepEqual(report.actions[1].diffs.map(d => d.raw), ['opp:hero health']);
  assert.equal(report.summary.mechanisms.damage_or_healing, 1);
});

test('replay: 无模型的牌计入未覆盖并保留原因', () => {
  const report = replayText(gameLog({card: 'XX_UNMODELLED', cardName: 'Do Nothing', attack: false}), {cards, plain: true});
  assert.equal(report.actions[0].status, 'uncovered');
  assert.equal(report.actions[0].predicted, null);
  assert.equal(report.summary.uncovered, 1);
  assert.equal(report.summary.covered, 0);
  assert.deepEqual(report.summary.uncoveredReasons, {'no model: Do Nothing': 1});
});

test('replay: 游戏在下一组 options 前结束的动作标记为 no-after 且不计入一致率', () => {
  const report = replayText(gameLog({finalOptions: false}), {cards, plain: true});
  assert.equal(report.actions[1].status, 'no-after');
  assert.equal(report.actions[1].actual, null);
  assert.equal(report.summary.noAfter, 1);
  assert.equal(report.summary.matched, 1);
  assert.equal(report.summary.exactClaimed, 1);
  assert.equal(report.summary.agreementRate, 1);
});

test('replay: 对手动作只记录公开动作、不模拟，并单列隐藏手牌限制', () => {
  const report = replayText(gameLog({opponentPlay: true}), {cards, plain: true});
  assert.equal(report.summary.opponentActions, 1);
  assert.equal(report.opponent.simulated, false);
  assert.equal(report.opponent.hiddenHand, true);
  assert.deepEqual(report.opponent.kinds, [{cardId: 'CS2_182', name: 'Chillwind Yeti', count: 1}]);
  assert.ok(report.unknown.includes('opponent_actions_not_simulated'));
  assert.ok(report.unknown.includes('hidden_information_opponent_hand'));
  assert.equal(report.actions.length, 2, '对手动作不进入我方轨迹');
});

test('replay: 没有 CREATE_GAME 的截断归档不抛错并列入未知项', () => {
  const report = replayText('D 00:00:00 GameState.DebugPrintPower() - BLOCK_START BlockType=PLAY Entity=[id=6 player=1]\n', {cards, plain: true});
  assert.equal(report.source.complete, false);
  assert.equal(report.summary.games, 0);
  assert.equal(report.summary.ownActions, 0);
  assert.ok(report.unknown.includes('archive_truncated'));
  assert.equal(report.freeze.gameSeeds.length, 0);
});

test('replayStable: 同一份记录跑两遍轨迹哈希一致', () => {
  const text = gameLog();
  const a = replayStable(text, {cards, plain: true}, {runs: 2});
  const b = replayStable(text, {cards, plain: true}, {runs: 2});
  assert.deepEqual(a.stability, {runs: 2, stable: true, trajectoryHash: a.stability.trajectoryHash});
  assert.match(a.stability.trajectoryHash, /^[0-9a-f]{64}$/);
  assert.equal(a.stability.trajectoryHash, b.stability.trajectoryHash);
});

test('summaryMarkdown: 报告含来源、覆盖率、差异机制与未覆盖原因', () => {
  const report = replayStable(gameLog({minionDamage: 1}), {cards, plain: true});
  const md = summaryMarkdown(report);
  assert.match(md, /回放保真度/);
  assert.match(md, /River Crocolisk/);
  assert.match(md, /me:minion hp/);
  assert.match(md, /damage_or_healing/);
  assert.match(md, /coverage/i);
});

test('parseArgs: --replay 开启新模式，默认（无该参数）仍是归档扫描', () => {
  assert.deepEqual(parseArgs([]), {mode: 'archive', only: undefined, show: undefined, plain: false, help: false, json: false});
  assert.deepEqual(parseArgs(['ranked-2026-12-10', 'foo', '--plain']), {mode: 'archive', only: 'ranked-2026-12-10', show: 'foo', plain: true, help: false, json: false});
  const replay = parseArgs(['--replay', 'runtime/ranked-x/game-0001-Power.log', '--plain', '--out', 'runtime/wild-upgrade/lineE/out', '--runs', '3']);
  assert.equal(replay.mode, 'replay');
  assert.equal(replay.source, 'runtime/ranked-x/game-0001-Power.log');
  assert.equal(replay.out, 'runtime/wild-upgrade/lineE/out');
  assert.equal(replay.runs, 3);
  assert.equal(replay.plain, true);
  assert.equal(replay.json, false);
});

// ---------------------------------------------------------------------------------------------
// decisions.jsonl 回放（§4 runtime 回放）：每条记录自带 state，相邻两条同回合 MAIN_ACTION 记录
// 才是可逐状态比对的一对。这里合成记录，不读真实 runtime。

const decHero = (id, cardId) => ({entityId: id, cardId, name: cards[cardId].name, text: '', CARDTYPE: 'HERO',
  ZONE: 'PLAY', HEALTH: cards[cardId].health, ATK: 0, DAMAGE: 0});
const decMinion = (id, cardId) => ({entityId: id, cardId, name: cards[cardId].name, text: '', CARDTYPE: 'MINION',
  ZONE: 'PLAY', COST: cards[cardId].cost, ATK: cards[cardId].attack, HEALTH: cards[cardId].health, DAMAGE: 0});
const decHand = (id, cardId) => ({...decMinion(id, cardId), ZONE: 'HAND'});
function decState({turn = 3, step = 'MAIN_ACTION', status = 'RUNNING', mana = 2,
  board = [decHero(10, 'HERO_ME')], hand = [], oppBoard = [decHero(11, 'HERO_OPP')], fingerprint = null} = {}) {
  return {gameNumber: 1, turn, step, status,
    me: {playerId: 1, heroClass: 'MAGE', playstate: status, mana, maxMana: mana, board, hand,
      handCount: hand.length, deckCount: 20, fatigue: 0, drawHazards: []},
    opponent: {board: oppBoard, publicPlays: []},
    fingerprint, decisionFingerprint: null};
}
const decRec = (state, action, options = []) => JSON.stringify({state, action, options, rawOptions: options});
const playRiverRec = () => decRec(
  decState({hand: [decHand(30, 'CS2_120')], mana: 2}),
  {option: 1, entityId: 30, type: 'POWER', id: 'o1'},
  [{id: 'o1', entityId: 30, type: 'PLAY'}]);
const afterRiverRec = (mana = 0) => decRec(
  decState({mana, board: [decHero(10, 'HERO_ME'), decMinion(30, 'CS2_120')], hand: []}),
  {id: 'o0', type: 'END_TURN', option: 0});

test('replayDecisions: 同回合相邻两条记录逐状态比对一致（含稳定性哈希）', () => {
  const text = [playRiverRec(), afterRiverRec()].join('\n');
  const report = replayDecisionsStable(text, {cards, plain: true}, {runs: 2});
  assert.equal(report.mode, 'replay-decisions');
  assert.equal(report.actions.length, 2);
  assert.equal(report.actions[0].kind, 'play');
  assert.equal(report.actions[0].status, 'matched');
  assert.equal(report.actions[1].status, 'end-turn');
  assert.equal(report.summary.matched, 1);
  assert.equal(report.summary.exactClaimed, 1);
  assert.equal(report.summary.agreementRate, 1);
  assert.equal(report.summary.skipped, 0);
  assert.equal(report.stability.stable, true);
});

test('replayDecisions: 预测与真实 mana 不同报 mana 机制差异', () => {
  const text = [playRiverRec(), afterRiverRec(1)].join('\n');
  const report = replayDecisions(text, {cards, plain: true});
  const row = report.actions[0];
  assert.equal(row.status, 'mismatch');
  assert.deepEqual(row.diffs.map(d => d.raw), ['mana']);
  assert.equal(row.diffs[0].mechanism, 'mana');
  assert.equal(report.summary.mismatched, 1);
  assert.equal(report.summary.agreementRate, 0);
});

test('replayDecisions: 起手 MULLIGAN 等非主行动记录跳过并计数，不算未覆盖', () => {
  const mulligan = decRec(
    decState({turn: 1, step: 'BEGIN_MULLIGAN', mana: 0, hand: [decHand(30, 'CS2_120')]}),
    {id: 'm0', type: 'MULLIGAN', choiceId: 1, replace: []},
    [{id: 'm0', type: 'MULLIGAN', choiceId: 1, replace: []}]);
  const text = [mulligan, playRiverRec(), afterRiverRec()].join('\n');
  const report = replayDecisions(text, {cards, plain: true});
  assert.equal(report.actions.length, 2);
  assert.equal(report.summary.skipped, 1);
  assert.deepEqual(report.summary.skippedReasons, {'non_main_step:BEGIN_MULLIGAN': 1});
  assert.equal(report.summary.uncovered, 0);
  assert.equal(report.summary.matched, 1);
});

test('replayDecisions: 下一决策在别的回合时标 no-after，不计入一致率', () => {
  const nextTurn = decRec(
    decState({turn: 5, mana: 3, board: [decHero(10, 'HERO_ME')], hand: []}),
    {id: 'o0', type: 'END_TURN', option: 0});
  const text = [playRiverRec(), nextTurn].join('\n');
  const report = replayDecisions(text, {cards, plain: true});
  assert.equal(report.actions[0].status, 'no-after');
  assert.match(report.actions[0].note, /别的回合/);
  assert.equal(report.summary.noAfter, 1);
  assert.equal(report.summary.exactClaimed, 0);
  assert.equal(report.summary.agreementRate, null);
});

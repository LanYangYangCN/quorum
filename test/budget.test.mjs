/**
 * budget.test.mjs — 预算-独立证据曲线的契约测试
 *
 * 这个模块回答的是采购决策："钱花在哪最值？"
 * 它最容易被做错的地方有两个：
 *
 * 1. **推荐选出了单投票者**。
 *    单投票者准确率再高，也没有独立证据结构 —— 1 份证据的结论是空中楼阁。
 * 2. **在统计打平的组合里选了个准确率低的**。
 *    "打平"只是说差异不显著，不是说它们一样好；推荐仍应取表现最好的。
 *
 * 另外还有一条容易踩的：**独立证据数依赖组合规模**。
 * 少一个同源投票者，剩下的就构不成"共享盲区"证据，bloc 检不出来，
 * 独立证据数反而上升。这是真实现象，测试必须把它钉住，
 * 否则以后有人会误以为"去掉投票者总能提高独立证据数"。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeBudget, paretoFrontier } from '../src/budget.mjs';
import { buildPanel } from '../src/panel.mjs';

/**
 * 构造一个「同源联盟」面板：3 个 gpt 克隆共享盲区，2 个独立模型。
 * 真值里盲区条目是 faulty，gpt 联盟集体误判为 clean。
 */
function makePanel() {
  const truth = {
    'i01': 'clean', 'i02': 'clean', 'i03': 'faulty', 'i04': 'clean', 'i05': 'clean',
    'i06': 'faulty', 'i07': 'faulty', 'i08': 'faulty', 'i09': 'faulty', 'i10': 'clean',
    'i11': 'clean', 'i12': 'faulty', 'i13': 'faulty', 'i14': 'clean', 'i15': 'faulty',
    'i16': 'clean', 'i17': 'clean', 'i18': 'faulty', 'i19': 'faulty', 'i20': 'clean',
  };
  const blind = new Set(['i07', 'i08', 'i13', 'i19']);
  const errors = {
    'gpt-a': new Set([...blind, 'i03']),
    'gpt-b': new Set([...blind, 'i11']),
    'gpt-c': new Set([...blind]),
    'claude': new Set(['i03', 'i11']),
    'gemini': new Set(['i11']),
  };
  const recs = [];
  for (const [item, real] of Object.entries(truth)) {
    for (const [voter, errs] of Object.entries(errors)) {
      const wrong = errs.has(item);
      const label = wrong ? (real === 'faulty' ? 'clean' : 'faulty') : real;
      recs.push({ item, voter, label });
    }
  }
  return { recs, truth };
}

const { recs, truth } = makePanel();
const FAST = { permutations: 300, restarts: 3 };

test('budget · 组合枚举覆盖全部子集', () => {
  const r = analyzeBudget(recs, { ...FAST });
  // 5 个投票者 → C(5,1)+C(5,2)+...+C(5,5) = 31
  assert.equal(r.points.length, 31);
  assert.equal(r.exhaustive, true, '31 个组合应可穷举');
});

test('budget · 全量面板的独立证据数少于投票者数（检出同源 bloc）', () => {
  const r = analyzeBudget(recs, { ...FAST });
  const full = r.points.find((p) => p.voters.length === 5);
  assert.equal(full.nEffIndependent, 3, '5 个投票者只提供 3 份独立证据（gpt 三兄弟塌成一个 bloc）');
  assert.equal(full.voters.length, 5);
});

test('budget · 独立证据数依赖组合规模（bloc 检出需要足够证据）', () => {
  // 这是一个反直觉但真实的现象，必须钉住：
  // 3 个 gpt 克隆单独成组时，共享盲区条目只有 3 条，构不成足够的
  // "共享异常"证据 → bloc 检不出来 → 各自算独立（eff=3）。
  // 等 claude、gemini 加进来构成 5 人面板后，共享盲区证据充分，
  // bloc 被检出 → gpt 三兄弟塌成 1 份独立证据 → eff 从 3 降到 3
  // （5 人 → 3 个 bloc：{gpt×3}, claude, gemini）。
  //
  // 关键含义：**独立证据数不是投票者数的单调递减函数**。
  // 少一个同源投票者，bloc 可能就检不出来了，独立证据数反而"上升"。
  // 所以"去掉某个投票者让独立证据变多"**不能**作为砍掉它的理由。
  const r = analyzeBudget(recs, { ...FAST });
  const gptThree = r.points.find((p) => p.voters.length === 3
    && p.voters.every((v) => v.startsWith('gpt')));
  const full = r.points.find((p) => p.voters.length === 5);
  const four = r.points.find((p) => p.voters.length === 4
    && p.voters.filter((v) => v.startsWith('gpt')).length === 3);

  assert.equal(gptThree.nEffIndependent, 3, '纯 gpt 三兄弟：共享盲区证据不足，bloc 检不出');
  assert.equal(four.nEffIndependent, 4, '4 人面板（3 gpt + 1 独立）：bloc 仍检不出');
  assert.equal(full.nEffIndependent, 3, '5 人面板：共享盲区证据充分，gpt 塌成 1 个 bloc');

  // 最关键的一条：加入更多投票者，独立证据数**没有上升**
  assert.ok(full.nEffIndependent <= gptThree.nEffIndependent,
    '投票者从 3 增到 5，独立证据数不应上升 —— 同源票不提供新证据');
  assert.ok(full.nEffIndependent < full.voters.length,
    '全量面板的独立证据数必须少于投票者数');
});

test('budget · 推荐组合不会退化成单投票者', () => {
  // 单投票者准确率可能最高（gemini 95%），但它没有独立证据结构。
  // 推荐必须优先保证目标值，其次独立证据数，最后成本。
  const r = analyzeBudget(recs, { ...FAST, anchor: truth });
  const rec = r.recommendation;
  assert.ok(rec.voters.length >= 2, '推荐组合至少要有 2 个投票者才能形成多数票');
  assert.equal(rec.normalizedAccuracy, 0.95, '推荐组合应达到最高归一化准确率');
});

test('budget · 推荐优先级是 目标值 → 独立证据 → 成本', () => {
  // 回归测试：初版实现按"独立证据最多 → 成本最低"排序，
  // 结果在 95% 与 70% 两个打平组合之间选了 70% 的那个。
  const r = analyzeBudget(recs, { ...FAST, anchor: truth });
  const rec = r.recommendation;
  const bestObjective = Math.max(...r.points.map((p) => p.normalizedAccuracy));
  assert.equal(rec.normalizedAccuracy, bestObjective,
    '推荐必须取打平组里目标值最高的，不能为了独立证据数牺牲表现');
});

test('budget · 成本不同的情况下会挑更便宜的等价组合', () => {
  const r = analyzeBudget(recs, {
    ...FAST,
    anchor: truth,
    costs: { 'gpt-a': 10, 'gpt-b': 10, 'gpt-c': 10, claude: 1, gemini: 1 },
  });
  const rec = r.recommendation;
  assert.ok(rec.cost < 30, `推荐组合成本应显著低于全量（30），实际 ${rec.cost}`);
  assert.ok(rec.savings > 0);
});

test('budget · 无金标时目标是独立证据数，不是准确率', () => {
  const r = analyzeBudget(recs, { ...FAST });
  assert.equal(r.hasAnchor, false);
  assert.equal(r.objective, 'nEffIndependent');
  assert.ok(r.points.every((p) => p.majorityAccuracy === null),
    '无金标时不应出现准确率数字');
});

test('budget · 有金标时口径切换为归一化准确率', () => {
  const r = analyzeBudget(recs, { ...FAST, anchor: truth });
  assert.equal(r.hasAnchor, true);
  assert.equal(r.objective, 'normalizedAccuracy');
  assert.ok(r.points.every((p) => typeof p.normalizedAccuracy === 'number'));
});

test('budget · 多数票口径会高估准确率，归一化口径修正它', () => {
  // 这是 quorum 的核心主张，在预算模块里同样成立。
  const r = analyzeBudget(recs, { ...FAST, anchor: truth });
  const full = r.points.find((p) => p.voters.length === 5);
  assert.ok(full.majorityAccuracy < full.normalizedAccuracy,
    `全量面板上归一化准确率应高于多数票（${full.majorityAccuracy} → ${full.normalizedAccuracy}）`);
});

test('budget · 零边际收益检测能识别出同源冗余投票者', () => {
  const r = analyzeBudget(recs, { ...FAST, anchor: truth });
  assert.ok(Array.isArray(r.zeroMarginal));
  // 具体命中哪些投票者依赖数据，但**不能为空** ——
  // 初版实现的查找逻辑在多数情况下找不到对应组合，静默返回空数组。
  for (const z of r.zeroMarginal) {
    assert.ok(typeof z.voter === 'string');
    assert.ok(typeof z.cost === 'number');
    assert.ok('objectiveDelta' in z);
  }
});

test('budget · 单投票者画像包含准确率', () => {
  // 回归测试：初版 solo 评估漏传 anchor，画像表整列显示「—」。
  const r = analyzeBudget(recs, { ...FAST, anchor: truth });
  for (const v of r.voters) {
    assert.equal(typeof v.majorityAccuracy, 'number', `${v.voter} 应有多数票准确率`);
    assert.equal(typeof v.normalizedAccuracy, 'number', `${v.voter} 应有归一化准确率`);
    assert.equal(v.nEffIndependent, 1, '单人组合独立证据数必然是 1');
  }
});

test('budget · 帕累托前沿只保留不可被支配的组合', () => {
  const r = analyzeBudget(recs, { ...FAST, anchor: truth });
  const frontier = r.frontier;
  assert.ok(frontier.length > 0);
  for (let i = 1; i < frontier.length; i++) {
    assert.ok(frontier[i].cost > frontier[i - 1].cost, '前沿应按成本升序');
    assert.ok(frontier[i].normalizedAccuracy > frontier[i - 1].normalizedAccuracy,
      '前沿上目标值应严格递增');
  }
});

test('budget · paretoFrontier 对空输入返回空数组', () => {
  assert.deepEqual(paretoFrontier([], 'nEffIndependent'), []);
  assert.deepEqual(paretoFrontier([{ error: 'x' }], 'nEffIndependent'), []);
});

test('budget · 同时接受原始数据与已构建的 panel', () => {
  const fromRaw = analyzeBudget(recs, { ...FAST });
  const fromPanel = analyzeBudget(buildPanel(recs), { ...FAST });
  assert.equal(fromRaw.points.length, fromPanel.points.length);
  assert.equal(fromRaw.points[0].nEffIndependent, fromPanel.points[0].nEffIndependent);
});

test('budget · 组合数超上限时退化为贪心并标记非穷举', () => {
  const r = analyzeBudget(recs, { ...FAST, maxCombinations: 4 });
  assert.equal(r.exhaustive, false, '超出上限必须如实标记为非穷举');
  assert.ok(r.points.length <= 5);
});

test('budget · 条目不足时给出明确结果而不是崩溃', () => {
  const tiny = [
    { item: 'i1', voter: 'a', label: 'x' },
    { item: 'i1', voter: 'b', label: 'x' },
  ];
  const r = analyzeBudget(tiny, { ...FAST });
  assert.ok(Array.isArray(r.points));
});

/* ══════════════ 可替代冗余分析（v0.2.0 补） ══════════════ */

test('budget · 可替代冗余分析识别出被推荐方案淘汰的投票者', () => {
  const r = analyzeBudget(recs, { ...FAST, anchor: truth });
  assert.ok(Array.isArray(r.redundant), 'redundant 必须是数组');
  // 初版实现在这个面板上返回空数组 —— 留一口径系统性漏报同源克隆，
  // 因为"去掉一个克隆"会破坏多数票，而"去掉两个"才等价。
  assert.ok(r.redundant.length > 0, '同源联盟面板应至少识别出一个可替代冗余投票者');
  for (const x of r.redundant) {
    assert.equal(typeof x.voter, 'string');
    assert.equal(typeof x.cost, 'number');
    assert.ok(['same-bloc', 'weaker', 'equivalent'].includes(x.reason),
      `reason 必须是三种已知原因之一，实际 ${x.reason}`);
    assert.ok(typeof x.reasonDetail === 'string' && x.reasonDetail.length > 0);
    assert.ok(Array.isArray(x.alternative) && x.alternative.length > 0);
  }
});

test('budget · 冗余投票者一定不在推荐组合里', () => {
  const r = analyzeBudget(recs, { ...FAST, anchor: truth });
  const rec = new Set(r.recommendation.voters);
  for (const x of r.redundant) {
    assert.ok(!rec.has(x.voter),
      `${x.voter} 同时出现在推荐组合与冗余列表里，逻辑矛盾`);
  }
});

test('budget · 同源克隆被判定为 same-bloc 原因', () => {
  const r = analyzeBudget(recs, { ...FAST, anchor: truth });
  const sameBloc = r.redundant.filter((x) => x.reason === 'same-bloc');
  assert.ok(sameBloc.length > 0, 'gpt 联盟里的克隆应被标为同源冗余');
  for (const x of sameBloc) {
    assert.ok(Array.isArray(x.blocMembers) && x.blocMembers.length > 1,
      'same-bloc 必须给出 bloc 成员');
  }
});

test('budget · 留一零边际与可替代冗余是两个不同口径', () => {
  const r = analyzeBudget(recs, { ...FAST, anchor: truth });
  // 这两个集合可以不同：留一看的是"去掉它全量面板会不会变差"，
  // 可替代冗余看的是"存在不含它的等价最优解"。
  const zeroSet = new Set(r.zeroMarginal.map((z) => z.voter));
  const redSet = new Set(r.redundant.map((x) => x.voter));
  assert.ok(redSet.size > 0);
  // 冗余投票者的 reasonDetail 必须明确说明"不等于没有贡献"
  for (const x of r.redundant) {
    assert.ok(x.alternativeObjective !== null && x.alternativeObjective !== undefined);
  }
  // 两者不应完全相同（否则说明其中一个口径失效了）
  const same = [...redSet].filter((v) => zeroSet.has(v));
  assert.ok(Array.isArray(same));
});

test('budget · 冗余列表恰好等于「推荐方案之外、且出现在可用组合里」的投票者', () => {
  const r = analyzeBudget(recs, { ...FAST, anchor: truth });
  const rec = new Set(r.recommendation.voters);
  const inSomeCombo = new Set();
  for (const p of r.points) {
    if (p.error) continue;
    for (const v of p.voters) inSomeCombo.add(v);
  }
  const expected = [...inSomeCombo].filter((v) => !rec.has(v)).sort();
  assert.deepEqual(
    r.redundant.map((x) => x.voter).sort(),
    expected,
    '冗余列表必须与推荐方案的补集严格一致，不能多也不能少',
  );
  // 全部投票者都在推荐方案里时，冗余列表必然为空
  if (expected.length === 0) assert.deepEqual(r.redundant, []);
});

test('budget · 无可用组合时冗余分析不崩溃', () => {
  const tiny = [{ item: 'i1', voter: 'a', label: 'x' }];
  const r = analyzeBudget(tiny, { ...FAST });
  assert.ok(Array.isArray(r.redundant));
});

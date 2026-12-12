/**
 * correlation.test.mjs — 相关性分析模块的契约测试
 *
 * ★ 这个文件是整个项目的**统计核心守卫**。
 *
 * 项目第一版有个真实缺陷：随机化检验的零假设用错了
 * （跨条目重排 → 被边际不平衡污染 → 真 bloc 一个都检不出来）。
 * 下面 "回归 · 零假设" 这一节的每个用例都是针对那个缺陷写的，
 * 任何人把零假设改回旧的实现，这些用例会立刻变红。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { buildPanel } from '../src/panel.mjs';
import {
  decisionOf, contestedIndices, pairwiseAgreement, agreementMatrix,
  pivotProfiles, pivotCoherence, coDissentPairs,
  withinItemPermutation, groupDecisiveItems, decisiveRandomizationTest,
  oppositionRandomizationTest, dissentRandomizationTest,
  countOppositionItems, countCoDissentItems, labelMarginal,
  exchangeableOppositionProb,
  findBlocs, effectiveSampleSize, blocWeights,
} from '../src/correlation.mjs';
import { xorshift32 } from '../src/stats.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, '..', 'examples', 'fixtures');
const load = (name) => buildPanel(
  readFileSync(join(FIX, `${name}.jsonl`), 'utf8').trim().split('\n').map(JSON.parse),
);

const coalition = load('panel-coalition');
const independent = load('panel-independent');
const clones = load('panel-clones');

// coalition 的投票者排序：claude-x, gemini-y, gpt-a, gpt-b, gpt-c
const GPT_TRIO = [2, 3, 4];
const CLAUDE_GEMINI = [0, 1];

/* ───────────────────────── 决策原语 ───────────────────────── */

test('correlation · decisionOf：多数标签与平票', () => {
  const d = decisionOf(coalition, coalition.itemIndex.get('item-07'));
  assert.equal(d.label, 'clean');
  assert.equal(d.tied, false);
  assert.equal(d.answered, 5);
  assert.equal(d.votes, 3);

  // 移除 gpt-a → 2:2 平票
  const removed = decisionOf(coalition, coalition.itemIndex.get('item-07'), 2);
  assert.equal(removed.tied, true);
  assert.equal(removed.labelIndex, -1);
});

test('correlation · contestedIndices：分歧条目索引', () => {
  const idx = contestedIndices(coalition);
  const items = idx.map((i) => coalition.items[i]);
  assert.ok(items.includes('item-07'));
  assert.ok(items.includes('item-11'));
  assert.ok(!items.includes('item-01'), '全体一致的条目不应算分歧');
});

/* ───────────────────────── 一致性（描述性） ───────────────────────── */

test('correlation · pairwiseAgreement：κ 计算正确', () => {
  const a = pairwiseAgreement(coalition, 2, 3);   // gpt-a vs gpt-b
  assert.equal(a.n, 20);
  assert.ok(Math.abs(a.observed - 0.9) < 1e-12);
  assert.ok(Math.abs(a.kappa - 0.765) < 0.01);
});

test('correlation · ★ 反例：κ 高不等于同源（这正是不能用 κ 判 bloc 的理由）', () => {
  const claudeGemini = pairwiseAgreement(coalition, 0, 1);  // 互相独立的两个投票者
  const gptPair = pairwiseAgreement(coalition, 2, 3);       // 真正同源的一对
  assert.ok(
    claudeGemini.kappa > gptPair.kappa,
    '独立投票者的 κ 反而更高 —— 证明 κ 没有区分力',
  );
});

test('correlation · agreementMatrix：对称、对角为 1', () => {
  const { matrix, pairs } = agreementMatrix(coalition);
  assert.equal(matrix.length, 5);
  assert.equal(matrix[0].length, 5);
  for (let i = 0; i < 5; i++) {
    assert.equal(matrix[i][i], 1);
    for (let j = 0; j < 5; j++) {
      assert.equal(matrix[i][j], matrix[j][i], '矩阵应对称');
    }
  }
  assert.equal(pairs.length, 10); // C(5,2)
});

/* ───────────────────────── 枢轴分析 ───────────────────────── */

test('correlation · pivotProfiles：gpt 三派共享同一批枢轴条目', () => {
  const profiles = pivotProfiles(coalition);
  const gptA = profiles[2], gptB = profiles[3], gptC = profiles[4];
  const shared = ['item-07', 'item-08', 'item-13', 'item-19'];
  for (const p of [gptA, gptB, gptC]) {
    for (const it of shared) {
      assert.ok(p.pivotItems.includes(it), `${p.voter} 的枢轴应包含 ${it}`);
    }
  }
  // claude-x 只有一个枢轴条目
  assert.equal(profiles[0].pivotCount, 1);
});

test('correlation · pivotCoherence：Jaccard 与交集正确', () => {
  const coh = pivotCoherence(coalition, pivotProfiles(coalition));
  const pair = (a, b) => coh.find((x) => x.v1 === a && x.v2 === b);
  const ab = pair(2, 3);
  assert.equal(ab.shared, 4);
  assert.equal(ab.jaccard, 4 / 6);
  const cg = pair(0, 1);
  assert.ok(cg.shared < ab.shared, 'claude~gemini 的共享枢轴应远少于 gpt 对');
});

test('correlation · coDissentPairs：同向异议只在两人同侧时计入', () => {
  const pairs = coDissentPairs(coalition);
  const cg = pairs.find((x) => x.v1 === 0 && x.v2 === 1);
  assert.ok(cg.count >= 3, `claude~gemini 在盲区条目上同向异议，应 ≥3，实际 ${cg.count}`);
});

/* ─────────────────── 回归 · 零假设（项目第一版的核心缺陷） ─────────────────── */

test('correlation · ★ 回归：withinItemPermutation 保持条目票型、破坏投票者对齐', () => {
  const rng = xorshift32(42);
  for (let t = 0; t < 20; t++) {
    const permuted = withinItemPermutation(coalition, rng);
    assert.deepEqual(permuted.items, coalition.items);
    assert.deepEqual(permuted.voters, coalition.voters);
    for (let i = 0; i < coalition.items.length; i++) {
      const orig = [...coalition.votes[i]].sort((a, b) => a - b);
      const perm = [...permuted.votes[i]].sort((a, b) => a - b);
      assert.deepEqual(perm, orig, '条目内标签多重集必须保持不变');
      // 缺失模式不变
      for (let v = 0; v < coalition.voters.length; v++) {
        assert.equal(
          coalition.votes[i][v] < 0,
          permuted.votes[i][v] < 0,
          '缺失模式必须保持不变',
        );
      }
    }
  }
});

test('correlation · ★ 回归：withinItemPermutation 确实破坏了「谁投了什么」', () => {
  const rng = xorshift32(7);
  const permuted = withinItemPermutation(coalition, rng);
  let changed = 0;
  for (let i = 0; i < coalition.items.length; i++) {
    for (let v = 0; v < coalition.voters.length; v++) {
      if (coalition.votes[i][v] !== permuted.votes[i][v]) changed++;
    }
  }
  assert.ok(changed > 0, '置换后必须与原票型不同');
});

test('correlation · ★ 回归：跨条目零假设的致命缺陷 —— 边际不平衡让真 bloc 检不出来', () => {
  // 这条用例复刻项目第一版的 bug：
  // 用「跨条目重排」当零假设时，gpt 三派在 coalition fixture 上 p ≈ 0.5（检不出）。
  // 正确的「条目内置换」零假设给出 p ≈ 0.0025（能检出）。
  const r = decisiveRandomizationTest(coalition, GPT_TRIO, { permutations: 2000, seed: 4242 });
  assert.ok(
    r.pValue < 0.01,
    `条目内置换零假设应检出 gpt 三派，实际 p=${r.pValue}`,
  );
  assert.equal(r.k, 4);
  assert.deepEqual(
    r.observedItems.map((x) => x.item).sort(),
    ['item-07', 'item-08', 'item-13', 'item-19'],
  );
});

test('correlation · ★ 回归：独立面板上同一检验不得误报', () => {
  const r = decisiveRandomizationTest(independent, GPT_TRIO, { permutations: 2000, seed: 4242 });
  assert.ok(r.pValue > 0.05, `独立面板不应显著，实际 p=${r.pValue}`);
});

test('correlation · ★ 回归：opposition 统计量是对称的 —— 这正是改用 decisive 的理由', () => {
  // coalition 上 gpt 三派（3 人）与 claude+gemini（2 人）的 opposition 条目数相同：
  // 一个 3:2 的分裂，两边都"全体一致且与对方相反"。
  const trio = countOppositionItems(coalition, GPT_TRIO);
  const pair = countOppositionItems(coalition, CLAUDE_GEMINI);
  assert.equal(trio.length, 4);
  assert.equal(pair.length, 4);
  assert.equal(trio.length, pair.length, 'opposition 无法区分 bloc 与其补集');
});

test('correlation · groupDecisiveItems：三条判据都被正确执行', () => {
  // gpt 三派在 4 个盲区条目上决定性
  const trio = groupDecisiveItems(coalition, GPT_TRIO);
  assert.equal(trio.length, 4);
  assert.equal(trio[0].groupLabel, 'clean');
  assert.equal(trio[0].panelDecision, 'clean');
  assert.equal(trio[0].withoutOneMemberTied, true, '移除任一成员后应变成平票');

  // claude+gemini（2 人）不具决定性：移除一人后结论不变
  const pair = groupDecisiveItems(coalition, CLAUDE_GEMINI);
  assert.ok(pair.length < trio.length, '2 人组不应与 3 人组一样决定性');
});

test('correlation · groupDecisiveItems：组内不一致的条目不计入', () => {
  // item-03 上 gpt 三派是 cff —— 不一致
  const i3 = coalition.itemIndex.get('item-03');
  const labels = coalition.votes[i3];
  const unanimous = GPT_TRIO.every((v) => labels[v] === labels[GPT_TRIO[0]]);
  assert.equal(unanimous, false);
  const items = groupDecisiveItems(coalition, GPT_TRIO).map((x) => x.item);
  assert.ok(!items.includes('item-03'));
});

test('correlation · groupDecisiveItems：空群体返回空', () => {
  assert.deepEqual(groupDecisiveItems(coalition, []), []);
});

test('correlation · oppositionRandomizationTest / dissentRandomizationTest：p 值有效', () => {
  const opp = oppositionRandomizationTest(coalition, GPT_TRIO, { permutations: 500, seed: 1 });
  assert.ok(opp.pValue > 0 && opp.pValue <= 1);
  assert.equal(opp.k, 4);
  assert.ok(opp.pValueExchangeable >= 0 && opp.pValueExchangeable <= 1);

  const dis = dissentRandomizationTest(coalition, GPT_TRIO, { permutations: 500, seed: 1 });
  assert.ok(dis.pValue > 0 && dis.pValue <= 1);
});

test('correlation · labelMarginal / exchangeableOppositionProb：边际与解析零假设', () => {
  const m = labelMarginal(coalition);
  assert.ok(Math.abs(m.reduce((a, b) => a + b, 0) - 1) < 1e-12);
  const p = exchangeableOppositionProb(m, 3, 5);
  assert.ok(p > 0 && p < 1);
});

/* ───────────────────────── bloc 划分 ───────────────────────── */

test('correlation · ★ findBlocs：coalition fixture 必须检出 gpt 三派', () => {
  const r = findBlocs(coalition, { alpha: 0.05, permutations: 2000, seed: 987654321 });
  assert.equal(r.confirmed.length, 1, '应恰好检出一个 bloc');
  const b = r.confirmed[0];
  assert.deepEqual(b.memberNames, ['gpt-a', 'gpt-b', 'gpt-c']);
  assert.equal(b.size, 3);
  assert.equal(b.evidence.decisiveCount, 4);
  assert.ok(b.evidence.pValue < 0.05, `p=${b.evidence.pValue}`);
});

test('correlation · ★ findBlocs：independent fixture 不得检出任何 bloc', () => {
  const r = findBlocs(independent, { alpha: 0.05, permutations: 2000, seed: 987654321 });
  assert.equal(r.confirmed.length, 0, '独立面板不应检出 bloc');
  assert.equal(r.rejected.length >= 1, true, '候选应被显式否决而不是悄悄消失');
  assert.ok(r.globalPValue > 0.05, `全局 p=${r.globalPValue}`);
});

test('correlation · ★ findBlocs：clones fixture 强检出 gpt 三派', () => {
  const r = findBlocs(clones, { alpha: 0.05, permutations: 2000, seed: 987654321 });
  assert.equal(r.confirmed.length, 1);
  assert.deepEqual(r.confirmed[0].memberNames, ['gpt-a', 'gpt-b', 'gpt-c']);
  assert.ok(r.globalPValue < 0.01, `全局 p=${r.globalPValue}`);
});

test('correlation · findBlocs：全局 p 值是族错误率受控的量', () => {
  const r = findBlocs(coalition, { alpha: 0.05, permutations: 2000, seed: 987654321 });
  const minP = Math.min(...r.rejected.map((x) => x.pValue), r.confirmed[0].evidence.pValue);
  assert.ok(Math.abs(r.globalPValue - minP) < 1e-12, '全局 p 应等于各候选 p 的最小值');
  assert.ok(r.nullDistribution.replications === 2000);
});

test('correlation · findBlocs：确定性 —— 同输入同输出', () => {
  const a = findBlocs(coalition, { alpha: 0.05, permutations: 500, seed: 11 });
  const b = findBlocs(coalition, { alpha: 0.05, permutations: 500, seed: 11 });
  assert.deepEqual(
    a.confirmed.map((x) => x.memberNames),
    b.confirmed.map((x) => x.memberNames),
  );
  assert.equal(a.globalPValue, b.globalPValue);
});

test('correlation · findBlocs：单投票者面板不产生 bloc', () => {
  const p = buildPanel([
    { item: 'i1', voter: 'a', label: 'x' },
    { item: 'i2', voter: 'a', label: 'y' },
    { item: 'i3', voter: 'a', label: 'x' },
  ]);
  const r = findBlocs(p, { alpha: 0.05, permutations: 200, seed: 3 });
  assert.equal(r.confirmed.length, 0);
  assert.equal(r.blocs.length, 1);
});

/* ───────────────────────── 有效样本量 ───────────────────────── */

test('correlation · effectiveSampleSize：bloc 数 = 独立单元数', () => {
  const r = findBlocs(coalition, { alpha: 0.05, permutations: 2000, seed: 987654321 });
  const ess = effectiveSampleSize(coalition, r.blocs, r.coherence);
  assert.equal(ess.rawVoters, 5);
  assert.equal(ess.blocCount, 3);
  assert.equal(ess.nEffIndependent, 3);
  assert.ok(Math.abs(ess.redundancy - 0.4) < 1e-12, '冗余度应为 1 − 3/5 = 40%');
  assert.ok(ess.nEff > ess.nEffIndependent, '信息量折算应大于独立单元数');
});

test('correlation · effectiveSampleSize：无 bloc 时冗余度为 0', () => {
  const r = findBlocs(independent, { alpha: 0.05, permutations: 2000, seed: 987654321 });
  const ess = effectiveSampleSize(independent, r.blocs, r.coherence);
  assert.equal(ess.nEffIndependent, 5);
  assert.equal(ess.redundancy, 0);
});

test('correlation · blocWeights：同 bloc 成员共享 1 票权重', () => {
  const r = findBlocs(coalition, { alpha: 0.05, permutations: 2000, seed: 987654321 });
  const { weights, perBloc } = blocWeights(coalition, r.blocs);
  assert.equal(weights.length, 5);
  assert.ok(Math.abs(weights[2] - 1 / 3) < 1e-12);
  assert.ok(Math.abs(weights[0] - 1) < 1e-12);
  const total = weights.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total - 3) < 1e-12, '权重总和 = bloc 数量');
  assert.equal(perBloc.length, 3);
});

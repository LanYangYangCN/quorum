/**
 * stability.test.mjs — 多种子稳定性自审的契约测试
 *
 * quorum 的仲裁流程里有两处随机性：DS 的多起点重启、bloc 检验的置换序列。
 * 这意味着同一个面板换个种子可能得到不同结论。
 *
 * 本模块的价值在于：**工具审自己**。如果结论随种子摇摆，
 * 用户拿到的不是结论，而是一个随机变量 —— 而他可能只跑了一次，
 * 恰好拿到个稳定的好结果就去汇报"我们的面板很可靠"。
 *
 * 测试重点：
 *   1. 稳定面板 → 高分
 *   2. 结论漂移能被检出（不能只报一个笼统的分数）
 *   3. 各分项指标口径正确
 *   4. 参数校验
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeStability } from '../src/stability.mjs';
import { buildPanel } from '../src/panel.mjs';

/** 稳定的面板：投票者相互独立，结论在各种子下一致 */
function stablePanel() {
  const recs = [];
  for (let i = 1; i <= 20; i++) {
    const item = `i${String(i).padStart(2, '0')}`;
    const real = i % 3 === 0 ? 'faulty' : 'clean';
    // 每个投票者只在极少量条目上出错，且错误不重合
    const wrongA = i % 7 === 0;
    const wrongB = i % 11 === 0;
    const wrongC = i % 13 === 0;
    recs.push({ item, voter: 'a', label: wrongA ? (real === 'faulty' ? 'clean' : 'faulty') : real });
    recs.push({ item, voter: 'b', label: wrongB ? (real === 'faulty' ? 'clean' : 'faulty') : real });
    recs.push({ item, voter: 'c', label: wrongC ? (real === 'faulty' ? 'clean' : 'faulty') : real });
  }
  return recs;
}

/** 强相关面板：两个投票者几乎完全一致，容易在某些种子下被判成同一个 bloc */
function correlatedPanel() {
  const recs = [];
  for (let i = 1; i <= 20; i++) {
    const item = `i${String(i).padStart(2, '0')}`;
    const real = i % 3 === 0 ? 'faulty' : 'clean';
    const flip = (x) => (x === 'faulty' ? 'clean' : 'faulty');
    recs.push({ item, voter: 'a', label: real });
    recs.push({ item, voter: 'b', label: real });          // 与 a 完全相同
    recs.push({ item, voter: 'c', label: i % 5 === 0 ? flip(real) : real });
  }
  return recs;
}

const FAST = { permutations: 200, restarts: 3 };

test('stability · 稳定面板得到高分与 stable 判定', () => {
  const r = analyzeStability(stablePanel(), { ...FAST, seeds: 5 });
  assert.equal(r.seeds, 5);
  assert.ok(r.score >= 0.8, `稳定面板应得到较高评分，实际 ${r.score}`);
  assert.ok(['stable', 'mostly-stable'].includes(r.level), `实际 level=${r.level}`);
  assert.ok(r.statusConsistent, '状态应一致');
});

test('stability · 评分取短板而非平均', () => {
  // 任何一项崩了，整体就不该是高分 —— 所以综合分必须等于各分项的最小值
  const r = analyzeStability(stablePanel(), { ...FAST, seeds: 4 });
  const min = Math.min(...Object.values(r.components));
  assert.ok(Math.abs(r.score - min) < 1e-12,
    `综合分应等于各分项最小值：score=${r.score} min=${min}`);
});

test('stability · 检出结论漂移的条目', () => {
  const r = analyzeStability(correlatedPanel(), { ...FAST, seeds: 6 });
  assert.ok(typeof r.labelDrift.count === 'number');
  assert.ok(r.labelDrift.ratio >= 0 && r.labelDrift.ratio <= 1);
  assert.equal(r.labelDrift.items.length, r.labelDrift.count);
  // 漂移条目必须带出具体取值
  for (const d of r.labelDrift.items) {
    assert.ok(typeof d.item === 'string');
    assert.ok(d.values.length > 1, '漂移条目应报告多个不同取值');
  }
});

test('stability · 各分项指标口径正确', () => {
  const r = analyzeStability(stablePanel(), { ...FAST, seeds: 5 });
  assert.ok(r.components.blocAgreement >= 0 && r.components.blocAgreement <= 1);
  assert.ok(r.components.flipStability >= 0 && r.components.flipStability <= 1);
  assert.ok(r.components.effStability >= 0 && r.components.effStability <= 1);
  assert.ok(r.components.labelStability >= 0 && r.components.labelStability <= 1);
  assert.ok(r.components.statusConsistency === 0 || r.components.statusConsistency === 1);
});

test('stability · 独立证据数的极差与最小/最大值一致', () => {
  const r = analyzeStability(correlatedPanel(), { ...FAST, seeds: 6 });
  const vals = r.runs.map((x) => x.nEffIndependent);
  assert.equal(r.nEff.min, Math.min(...vals));
  assert.equal(r.nEff.max, Math.max(...vals));
  assert.equal(r.nEff.range, Math.max(...vals) - Math.min(...vals));
});

test('stability · 报告最坏情况与最好情况', () => {
  const r = analyzeStability(correlatedPanel(), { ...FAST, seeds: 6 });
  assert.ok(r.worstCase.nEffIndependent <= r.bestCase.nEffIndependent);
  assert.ok(r.runs.some((x) => x.seed === r.worstCase.seed));
  assert.ok(r.runs.some((x) => x.seed === r.bestCase.seed));
});

test('stability · 每个种子的结果被完整记录', () => {
  const r = analyzeStability(stablePanel(), { ...FAST, seeds: 5 });
  assert.equal(r.runs.length, 5);
  for (const run of r.runs) {
    assert.ok(Number.isInteger(run.seed));
    assert.ok(Number.isInteger(run.analysisSeed));
    assert.ok(['pass', 'warn', 'untrusted'].includes(run.status));
    assert.ok(Array.isArray(run.blocMembers));
    assert.ok(Array.isArray(run.flipItems));
  }
});

test('stability · 种子互不相同（避免用同一个种子跑 N 次）', () => {
  const r = analyzeStability(stablePanel(), { ...FAST, seeds: 6 });
  const seeds = r.runs.map((x) => x.seed);
  assert.equal(new Set(seeds).size, seeds.length, '种子必须互不相同');
  const analysisSeeds = r.runs.map((x) => x.analysisSeed);
  assert.equal(new Set(analysisSeeds).size, analysisSeeds.length);
});

test('stability · varySeed=false 时种子固定，结论应完全一致', () => {
  const r = analyzeStability(correlatedPanel(), {
    ...FAST, seeds: 4, varySeed: false,
  });
  const effs = r.runs.map((x) => x.nEffIndependent);
  assert.equal(new Set(effs).size, 1, `固定种子时结果应一致，实际 ${effs}`);
  assert.equal(r.components.statusConsistency, 1);
});

test('stability · 参数校验：seeds 至少为 2', () => {
  assert.throws(() => analyzeStability(stablePanel(), { seeds: 1 }), RangeError);
  assert.throws(() => analyzeStability(stablePanel(), { seeds: 0 }), RangeError);
  assert.throws(() => analyzeStability(stablePanel(), { seeds: 2.5 }), RangeError);
});

test('stability · 相同输入与相同种子参数给出完全一致的结果', () => {
  const a = analyzeStability(stablePanel(), { ...FAST, seeds: 4, baseSeed: 42 });
  const b = analyzeStability(stablePanel(), { ...FAST, seeds: 4, baseSeed: 42 });
  assert.equal(a.score, b.score);
  assert.deepEqual(a.runs.map((x) => x.nEffIndependent), b.runs.map((x) => x.nEffIndependent));
  assert.deepEqual(a.runs.map((x) => x.flipItems), b.runs.map((x) => x.flipItems));
});

test('stability · 同时接受原始数据与已构建的 panel', () => {
  const fromRaw = analyzeStability(stablePanel(), { ...FAST, seeds: 3 });
  const fromPanel = analyzeStability(buildPanel(stablePanel()), { ...FAST, seeds: 3 });
  assert.equal(fromRaw.score, fromPanel.score);
});

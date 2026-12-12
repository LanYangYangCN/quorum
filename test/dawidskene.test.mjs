/**
 * dawidSkene.test.mjs — Dawid-Skene EM 的契约测试
 *
 * DS 是 quorum 的第二条基线口径（"潜在真值"）。
 * 它的价值在于：**乱标的投票者会被自动降权**，不需要金标。
 * 这里的用例全部围绕这一点设计。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPanel } from '../src/panel.mjs';
import { fitDawidSkene, voterReliability, posteriorLabels } from '../src/dawidSkene.mjs';

/**
 * 构造一个面板：
 *   good1 / good2 —— 高度可靠（与真值一致）
 *   noisy        —— 随机乱标（准确率约 50%）
 *   partial      —— 只答一半条目
 */
function makePanel({ n = 24, noisySeed = 5 } = {}) {
  const recs = [];
  let s = noisySeed >>> 0;
  const rnd = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
  for (let i = 0; i < n; i++) {
    const truth = i % 2 === 0 ? 'clean' : 'faulty';
    recs.push({ item: `i${i}`, voter: 'good1', label: truth });
    recs.push({ item: `i${i}`, voter: 'good2', label: truth });
    recs.push({ item: `i${i}`, voter: 'noisy', label: rnd() < 0.5 ? 'clean' : 'faulty' });
    if (i % 2 === 0) {
      recs.push({ item: `i${i}`, voter: 'partial', label: truth });
    }
  }
  return buildPanel(recs);
}

test('dawidskene · fitDawidSkene：条目不足 / 投票者不足时明确拒绝', () => {
  const few = buildPanel([
    { item: 'i1', voter: 'a', label: 'x' },
    { item: 'i2', voter: 'a', label: 'y' },
  ]);
  const r1 = fitDawidSkene(few, { minItems: 3 });
  assert.equal(r1.ok, false);
  assert.match(r1.reason, /条目数/);

  const one = buildPanel([
    { item: 'i1', voter: 'a', label: 'x' },
    { item: 'i2', voter: 'a', label: 'y' },
    { item: 'i3', voter: 'a', label: 'x' },
  ]);
  const r2 = fitDawidSkene(one, { minItems: 3 });
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /投票者数/);
});

test('dawidskene · fitDawidSkene：正常输入产出合法参数', () => {
  const p = makePanel();
  const fit = fitDawidSkene(p, { restarts: 3, seed: 12345 });
  assert.equal(fit.ok, true);
  assert.equal(fit.converged, true);
  assert.ok(Number.isFinite(fit.logLikelihood));
  assert.equal(fit.prior.length, 2);
  assert.ok(Math.abs(fit.prior.reduce((a, b) => a + b, 0) - 1) < 1e-9, '先验应归一');
  assert.equal(fit.confusion.length, 4);
  for (const m of fit.confusion) {
    for (const row of m) {
      assert.ok(Math.abs(row.reduce((a, b) => a + b, 0) - 1) < 1e-9, '混淆矩阵每行应归一');
    }
  }
});

test('dawidskene · fitDawidSkene：确定性 —— 同 seed 同结果', () => {
  const p = makePanel();
  const a = fitDawidSkene(p, { restarts: 3, seed: 999 });
  const b = fitDawidSkene(p, { restarts: 3, seed: 999 });
  assert.equal(a.logLikelihood, b.logLikelihood);
  assert.deepEqual(a.prior, b.prior);
});

test('dawidskene · voterReliability：乱标的投票者可靠度必须显著更低', () => {
  const p = makePanel();
  const fit = fitDawidSkene(p, { restarts: 5, seed: 12345 });
  const rel = voterReliability(fit, p);
  assert.equal(rel.length, 4);

  const byName = Object.fromEntries(rel.map((r) => [r.voter, r]));
  assert.ok(
    byName.good1.accuracy > byName.noisy.accuracy + 0.15,
    `可靠投票者 ${byName.good1.accuracy} 应显著高于乱标者 ${byName.noisy.accuracy}`,
  );
  assert.ok(byName.good2.accuracy > byName.noisy.accuracy);
});

test('dawidskene · voterReliability：按有效权重降序排列', () => {
  const p = makePanel();
  const fit = fitDawidSkene(p, { restarts: 3, seed: 12345 });
  const rel = voterReliability(fit, p);
  for (let i = 1; i < rel.length; i++) {
    assert.ok(rel[i - 1].effectiveWeight >= rel[i].effectiveWeight);
  }
});

test('dawidskene · voterReliability：有效权重 = 可靠度 × 参与度', () => {
  const p = makePanel();
  const fit = fitDawidSkene(p, { restarts: 3, seed: 12345 });
  const rel = voterReliability(fit, p);
  const partial = rel.find((r) => r.voter === 'partial');
  assert.equal(partial.answered, 12);
  assert.ok(
    Math.abs(partial.effectiveWeight - partial.accuracy * (12 / p.items.length)) < 1e-12,
    '有效权重应等于 可靠度 × 参与度',
  );
});

test('dawidskene · posteriorLabels：后验归一、置信度在 [0,1]', () => {
  const p = makePanel();
  const fit = fitDawidSkene(p, { restarts: 3, seed: 12345 });
  const post = posteriorLabels(fit, p);
  assert.equal(post.length, p.items.length);
  for (const q of post) {
    assert.ok(Math.abs(q.posterior.reduce((a, b) => a + b, 0) - 1) < 1e-9);
    assert.ok(q.confidence >= 0 && q.confidence <= 1);
    assert.ok(q.margin >= -1e-12);
    assert.ok(['clean', 'faulty'].includes(q.label));
  }
});

test('dawidskene · posteriorLabels：多数派与后验在干净面板上一致', () => {
  const p = makePanel();
  const fit = fitDawidSkene(p, { restarts: 5, seed: 12345 });
  const post = posteriorLabels(fit, p);
  let agree = 0;
  for (let i = 0; i < p.items.length; i++) {
    const counts = new Map();
    for (let v = 0; v < p.voters.length; v++) {
      const l = p.votes[i][v];
      if (l < 0) continue;
      counts.set(l, (counts.get(l) || 0) + 1);
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (p.labels[top[0]] === post[i].label) agree++;
  }
  assert.ok(agree / post.length > 0.8, `干净面板上后验应与多数派高度一致，实际 ${agree}/${post.length}`);
});

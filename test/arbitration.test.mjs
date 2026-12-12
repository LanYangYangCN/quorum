/**
 * arbitration.test.mjs — 三层判定模型的契约测试
 *
 * 判定层（QE 证据 / QS 结构 / QA 仲裁）是这个工具对外的**契约**。
 * 规则码、级别、触发条件一旦漂移，用户的 CI 门禁就会失真。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { arbitrate, diffSummary, confidenceComparison, RULES } from '../src/arbitration.mjs';
import { buildPanel } from '../src/panel.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, '..', 'examples', 'fixtures');
const load = (name) => readFileSync(join(FIX, `${name}.jsonl`), 'utf8').trim().split('\n').map(JSON.parse);

const coalition = load('panel-coalition');
const independent = load('panel-independent');
const codes = (r) => r.issues.map((i) => i.code);

/* ───────────────────────── 证据层 ───────────────────────── */

test('arbitration · QE001：条目不足 → untrusted', () => {
  const r = arbitrate([
    { item: 'i1', voter: 'a', label: 'x' },
    { item: 'i2', voter: 'b', label: 'y' },
  ], { minItems: 3 });
  assert.equal(r.status, 'untrusted');
  assert.equal(r.trustworthy, false);
  assert.ok(codes(r).includes('QE001'));
});

test('arbitration · QE002：投票者不足 → untrusted', () => {
  const r = arbitrate([
    { item: 'i1', voter: 'a', label: 'x' },
    { item: 'i2', voter: 'a', label: 'y' },
    { item: 'i3', voter: 'a', label: 'x' },
  ]);
  assert.equal(r.status, 'untrusted');
  assert.ok(codes(r).includes('QE002'));
});

test('arbitration · QE003：全员完全一致 → untrusted', () => {
  const r = arbitrate([
    { item: 'i1', voter: 'a', label: 'x' },
    { item: 'i1', voter: 'b', label: 'x' },
    { item: 'i2', voter: 'a', label: 'x' },
    { item: 'i2', voter: 'b', label: 'x' },
    { item: 'i3', voter: 'a', label: 'x' },
    { item: 'i3', voter: 'b', label: 'x' },
  ]);
  assert.equal(r.status, 'untrusted');
  assert.ok(codes(r).includes('QE003'));
});

test('arbitration · ★ 回归：QE004 度量「独占作答」而不是覆盖率', () => {
  // 完整面板（人人 100% 覆盖）**不应该**触发"单投票者独大"。
  // 第一版用覆盖率判据，导致完整面板上每个投票者都被误报。
  const r = arbitrate(coalition);
  assert.ok(
    !codes(r).includes('QE004'),
    `完整面板不应触发 QE004，实际触发：${codes(r).join(',')}`,
  );
});

test('arbitration · QE004：真正的独占作答者会被检出', () => {
  // v1 只在 3 个条目上作答，其余投票者都不作答 → v1 是唯一信息源
  const recs = [];
  for (let i = 0; i < 10; i++) {
    recs.push({ item: `i${i}`, voter: 'a', label: i % 2 ? 'x' : 'y' });
    recs.push({ item: `i${i}`, voter: 'b', label: i % 2 ? 'x' : 'y' });
    recs.push({ item: `i${i}`, voter: 'c', label: i % 2 ? 'x' : 'y' });
  }
  for (let i = 0; i < 3; i++) {
    recs.push({ item: `solo-${i}`, voter: 'a', label: 'z' });
  }
  const r = arbitrate(recs, { minItems: 3 });
  assert.ok(codes(r).includes('QE004'), '独占作答应触发 QE004');
  const q = r.issues.find((i) => i.code === 'QE004');
  assert.equal(q.voter, 'a');
  assert.equal(q.count, 3);
});

test('arbitration · QE005：从未出现的标签被标记', () => {
  const r = arbitrate(coalition, { labels: ['clean', 'faulty', 'unsure'] });
  assert.ok(codes(r).includes('QE005'));
});

/* ───────────────────────── 结构层 ───────────────────────── */

test('arbitration · ★ QS002：coalition 检出同源投票集团', () => {
  const r = arbitrate(coalition);
  assert.ok(codes(r).includes('QS002'));
  const q = r.issues.find((i) => i.code === 'QS002');
  assert.deepEqual(q.bloc, ['gpt-a', 'gpt-b', 'gpt-c']);
  assert.equal(q.count, 4);
  assert.deepEqual(q.items.sort(), ['item-07', 'item-08', 'item-13', 'item-19']);
});

test('arbitration · QS001：独立单元数少于投票者数', () => {
  const r = arbitrate(coalition);
  assert.ok(codes(r).includes('QS001'));
  assert.equal(r.effective.rawVoters, 5);
  assert.equal(r.effective.nEffIndependent, 3);
  assert.ok(Math.abs(r.effective.redundancy - 0.4) < 1e-12);
});

test('arbitration · QS010：独立面板每个投票者都是一份独立证据', () => {
  const r = arbitrate(independent);
  assert.ok(codes(r).includes('QS010'));
  assert.equal(r.effective.nEffIndependent, 5);
  assert.equal(r.effective.redundancy, 0);
});

/* ───────────────────────── 仲裁层 ───────────────────────── */

test('arbitration · ★ QA001：coalition 的多数票被 bloc 归一化推翻', () => {
  const r = arbitrate(coalition);
  assert.ok(codes(r).includes('QA001'));
  assert.equal(r.stats.majorityFlips, 4);

  const flips = r.items.filter((it) => it.flags.majorityFlip);
  assert.equal(flips.length, 4);
  for (const f of flips) {
    assert.equal(f.majority.label, 'clean', '多数票应为 clean（3 票堆出来的）');
    assert.equal(f.normalized.label, 'faulty', '归一化后应为 faulty（2 票）');
  }
});

test('arbitration · independent 面板：多数票与修正结论一致', () => {
  const r = arbitrate(independent);
  assert.equal(r.stats.majorityFlips, 0);
  assert.ok(codes(r).includes('QA010'));
  assert.equal(r.status, 'pass');
});

test('arbitration · QA002：胜出票只由 1 个 bloc 支撑时被标记', () => {
  const r = arbitrate(coalition);
  assert.ok(codes(r).includes('QA002'));
});

test('arbitration · ★ QA005：金标锚点能判定「哪一派是对的」', () => {
  // 真值：4 个盲区条目上 faulty 是对的（gpt 三派集体错）
  const anchor = {
    'item-07': 'faulty', 'item-08': 'faulty', 'item-13': 'faulty', 'item-19': 'faulty',
    'item-01': 'clean', 'item-02': 'clean',
  };
  const r = arbitrate(coalition, { anchor });
  assert.ok(r.anchor, '应产出锚点判定');
  assert.equal(r.anchor.size, 6);
  assert.equal(r.anchor.sufficient, true);
  assert.ok(
    r.anchor.normalizedAccuracy > r.anchor.majorityAccuracy,
    `归一化准确率 ${r.anchor.normalizedAccuracy} 应高于多数票 ${r.anchor.majorityAccuracy}`,
  );
  assert.ok(codes(r).includes('QA005'));
});

test('arbitration · 锚点条目不足 5 条时判定仅供参考', () => {
  const r = arbitrate(coalition, { anchor: { 'item-07': 'faulty' } });
  assert.equal(r.anchor.size, 1);
  assert.equal(r.anchor.sufficient, false);
  assert.ok(!codes(r).includes('QA005'), '锚点不足时不应下 QA005 结论');
});

test('arbitration · ★ 回归：DS 后验准确率不能恒为 0（items[].ds.labelIndex 必须存在）', () => {
  // 曾经的 bug：锚点判定读 it.ds.labelIndex，但 items[].ds 从未写入 labelIndex，
  // 于是 undefined === 数字 恒为 false → DS 准确率永远 0.0%。
  // 症状极隐蔽：数字看着"像是个数"，但恒为 0，只有拿真值对照才发现不对。
  const truth = JSON.parse(readFileSync(join(FIX, 'panel-coalition.truth.json'), 'utf8'));
  const r = arbitrate(coalition, { anchor: truth });

  assert.ok(r.anchor, '应产出锚点判定');
  // DS 在这个面板上不可能 0 准确 —— 多数条目上 DS 与真值一致
  assert.ok(
    r.anchor.dsAccuracy > 0,
    `DS 准确率不应为 0（实际 ${r.anchor.dsAccuracy}）—— items[].ds.labelIndex 缺失`,
  );
  // 计数必须与准确率自洽：dsCorrect / size
  assert.equal(r.anchor.dsCorrect, Math.round(r.anchor.dsAccuracy * r.anchor.size));
  assert.equal(r.anchor.dsCorrect, r.anchor.dsAccuracy * r.anchor.size);
  // 三种口径都应落在 [0,1]
  for (const acc of [r.anchor.majorityAccuracy, r.anchor.normalizedAccuracy, r.anchor.dsAccuracy]) {
    assert.ok(acc >= 0 && acc <= 1, `准确率应在 [0,1]，实际 ${acc}`);
  }
  // 逐条目 ds.labelIndex 必须是合法标签索引，而不是 undefined
  for (const it of r.items) {
    assert.equal(typeof it.ds.labelIndex, 'number', `条目 ${it.item} 的 ds.labelIndex 应为数字`);
    assert.ok(it.ds.labelIndex >= 0);
  }
});

test('arbitration · 无锚点时诚实说明可识别性边界', () => {
  const r = arbitrate(coalition);
  assert.equal(r.anchor, null);
});

/* ───────────────────────── 汇总函数 ───────────────────────── */

test('arbitration · diffSummary：只列出被改判的条目', () => {
  const r = arbitrate(coalition);
  const d = diffSummary(r);
  assert.equal(d.length, 4);
  for (const row of d) {
    assert.notEqual(row.majorityLabel, row.normalizedLabel);
    assert.ok(row.totalBlocs >= 2);
    assert.ok(row.reason.length > 0);
  }
});

test('arbitration · confidenceComparison：给出多数票口径的高估幅度', () => {
  const r = arbitrate(coalition);
  const c = confidenceComparison(r);
  assert.equal(c.items, 20);
  assert.equal(c.agreement, 16);
  assert.ok(Math.abs(c.agreementRate - 0.8) < 1e-12);
  assert.ok(c.overstatement >= 0);
});

test('arbitration · RULES：每条规则都有 code / level / title / desc', () => {
  for (const [code, r] of Object.entries(RULES)) {
    assert.match(code, /^(QE|QS|QA)\d{3}$/, `规则码格式不对：${code}`);
    assert.ok(['error', 'warn', 'info'].includes(r.level), `${code} 的 level 非法`);
    assert.ok(r.title && r.title.length > 0, `${code} 缺标题`);
    assert.ok(r.desc && r.desc.length > 0, `${code} 缺描述`);
  }
});

test('arbitration · 确定性：同输入同结论', () => {
  const a = arbitrate(coalition);
  const b = arbitrate(coalition);
  assert.deepEqual(a.issues.map((i) => i.code), b.issues.map((i) => i.code));
  assert.equal(a.stats.majorityFlips, b.stats.majorityFlips);
  assert.equal(a.effective.nEffIndependent, b.effective.nEffIndependent);
});

test('arbitration · 空面板不崩溃', () => {
  const r = arbitrate([]);
  assert.equal(r.trustworthy, false);
  assert.ok(codes(r).includes('QE001'));
});

/**
 * panel.test.mjs — 面板数据模型的契约测试
 *
 * 面板是所有下游计算的唯一输入。它的规范化规则一旦漂移，
 * 后面所有统计量都会悄悄算在错误的数据上。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPanel, panelStats, majorityVote, contestedItems, normalizeLabel,
} from '../src/panel.mjs';

/** 长表 → 面板 */
const LONG = [
  { item: 'i1', voter: 'a', label: 'faulty' },
  { item: 'i1', voter: 'b', label: 'faulty' },
  { item: 'i1', voter: 'c', label: 'clean' },
  { item: 'i2', voter: 'a', label: 'clean' },
  { item: 'i2', voter: 'b', label: 'clean' },
  { item: 'i2', voter: 'c', label: 'clean' },
];

test('panel · normalizeLabel：折叠大小写与空白，但保留原样用于展示', () => {
  assert.equal(normalizeLabel(' Yes ').key, 'yes');
  assert.equal(normalizeLabel('YES').key, 'yes');
  assert.equal(normalizeLabel(' Yes ').display, 'Yes');
  assert.equal(normalizeLabel(true).key, 'true');
  assert.equal(normalizeLabel(42).key, '42');
  assert.equal(normalizeLabel('   ').empty, true);
  assert.equal(normalizeLabel(null).empty, true);
  assert.equal(normalizeLabel(undefined).empty, true);
});

test('panel · buildPanel：长表与宽表产出同一张面板', () => {
  const wide = {
    i1: { a: 'faulty', b: 'faulty', c: 'clean' },
    i2: { a: 'clean', b: 'clean', c: 'clean' },
  };
  const p1 = buildPanel(LONG);
  const p2 = buildPanel(wide);
  assert.deepEqual(p1.items, p2.items);
  assert.deepEqual(p1.voters, p2.voters);
  assert.deepEqual(p1.votes, p2.votes);
  assert.deepEqual(p1.labels, p2.labels);
});

test('panel · buildPanel：缺答记为 -1 而不是报错', () => {
  const p = buildPanel(LONG);
  const i1 = p.itemIndex.get('i1');
  const i2 = p.itemIndex.get('i2');
  assert.equal(p.votes[i1][p.voterIndex.get('c')], p.labelIndex.get('clean'));
  assert.equal(p.votes[i2].every((x) => x >= 0), true);

  const partial = buildPanel([{ item: 'x', voter: 'a', label: 'yes' }]);
  assert.equal(partial.votes[0][0], 0);
  assert.equal(partial.voters.length, 1);
});

test('panel · buildPanel：非法输入必须报错而不是静默产出坏数据', () => {
  assert.throws(() => buildPanel([{ voter: 'a', label: 'x' }]), /缺少 item/);
  assert.throws(() => buildPanel([{ item: 'i', label: 'x' }]), /缺少 voter/);
  assert.throws(() => buildPanel([{ item: 'i', voter: 'a' }]), /缺少 label/);
  assert.throws(() => buildPanel([{ item: 'i', voter: 'a', label: '  ' }]), /label 为空/);
  assert.throws(() => buildPanel('not a panel'), /必须是数组或对象/);
  assert.throws(() => buildPanel([null]), /不是对象/);
});

test('panel · buildPanel：重复投票冲突被记录（取最后一次）', () => {
  const p = buildPanel([
    { item: 'i', voter: 'a', label: 'yes' },
    { item: 'i', voter: 'a', label: 'no' },
  ]);
  assert.equal(p.duplicates.length, 1);
  assert.equal(p.duplicates[0].first, 'yes');
  assert.equal(p.duplicates[0].second, 'no');
  assert.equal(p.votes[0][0], p.labelIndex.get('no'), '应保留最后一次的值');
});

test('panel · buildPanel：labels 选项决定标签集合，不在集合内的视为未投票', () => {
  const p = buildPanel(LONG, { labels: ['faulty', 'clean', 'unsure'] });
  assert.deepEqual(p.labels, ['faulty', 'clean', 'unsure'], '应保留传入顺序');
  assert.equal(panelStats(p).perLabelCounts[p.labelIndex.get('unsure')], 0);
});

test('panel · panelStats：密度与一致/单票条目计数', () => {
  const s = panelStats(buildPanel(LONG));
  assert.equal(s.itemCount, 2);
  assert.equal(s.voterCount, 3);
  assert.equal(s.labelCount, 2);
  assert.equal(s.cellCount, 6);
  assert.equal(s.answeredCells, 6);
  assert.equal(s.density, 1);
  assert.equal(s.fullyAnsweredItems, 2); // i1、i2 全体都作答
  assert.equal(s.unanimousItems, 1);      // 只有 i2 全体一致
  assert.equal(s.singleVoterItems, 0);
  assert.equal(s.duplicateConflicts, 0);
});

test('panel · majorityVote：多数标签、票数、占比；平票时 label 为 null', () => {
  const p = buildPanel(LONG);
  const i1 = p.itemIndex.get('i1');
  const i2 = p.itemIndex.get('i2');
  const m1 = majorityVote(p, i1);
  assert.equal(m1.label, 'faulty');
  assert.equal(m1.votes, 2);
  assert.equal(m1.answered, 3);
  assert.equal(m1.share, 2 / 3);
  assert.equal(m1.tied, false);

  const m2 = majorityVote(p, i2);
  assert.equal(m2.label, 'clean');
  assert.equal(m2.votes, 3);

  const tie = majorityVote(buildPanel([
    { item: 'i', voter: 'a', label: 'yes' },
    { item: 'i', voter: 'b', label: 'no' },
  ]), 0);
  assert.equal(tie.tied, true);
  assert.equal(tie.label, null);
  assert.equal(tie.labelIndex, -1);
});

test('panel · contestedItems：有分歧的条目才被列出', () => {
  const p = buildPanel(LONG);
  const c = contestedItems(p);
  assert.equal(c.length, 1);
  assert.equal(c[0].item, 'i1');
  assert.equal(c[0].distinctLabels, 2);
  assert.equal(c[0].answered, 3);
});

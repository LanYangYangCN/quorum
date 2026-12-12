/**
 * adapters.test.mjs — 适配层（真实评测框架导出 → quorum 面板）的契约测试
 *
 * 这一层最容易出的错是**静默失真**：
 * 把「provider 调用失败」当成「判定为不合格」，等于凭空造出一张反对票，
 * 面板的结论随之被带偏 —— 而所有中间量看起来都正常。
 *
 * 所以这里重点钉住：
 *   1. 失败行必须弃权，不能变成负票
 *   2. 未评分行必须弃权，不能变成负票
 *   3. 分数 → 标签的阈值行为
 *   4. 条目/投票者的标识提取优先级
 *   5. Langfuse 判定方塌缩的告警
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  fromPromptfoo, fromLangfuse, adapt, detectFormat,
} from '../src/adapters.mjs';

/* ── promptfoo 夹具构造 ─────────────────────────────────────────── */

/**
 * 造一条 promptfoo EvaluateResult。
 * @param {object} o
 */
function pfRow(o = {}) {
  return {
    promptIdx: 0,
    testIdx: 0,
    testCase: { vars: { id: 'item-01' } },
    provider: { id: 'openai:gpt-4o', label: 'gpt-4o' },
    success: true,
    score: 1,
    gradingResult: { pass: true, score: 1, reason: 'ok' },
    ...o,
  };
}

function pfDoc(rows) {
  return { evalId: 'eval-1', results: { version: 3, results: rows, prompts: [], stats: {} } };
}

/* ── promptfoo ──────────────────────────────────────────────────── */

test('adapters · promptfoo：provider → 投票者，testCase.vars → 条目', () => {
  const doc = pfDoc([
    pfRow({ testIdx: 0, testCase: { vars: { id: 'item-01' } }, provider: { id: 'openai:gpt-4o' } }),
    pfRow({ testIdx: 1, testCase: { vars: { id: 'item-02' } }, provider: { id: 'openai:gpt-4o' } }),
    pfRow({ testIdx: 0, testCase: { vars: { id: 'item-01' } }, provider: { id: 'anthropic:claude' } }),
  ]);
  const r = fromPromptfoo(doc);
  assert.equal(r.meta.rowsUsed, 3);
  assert.equal(r.records.length, 3);
  assert.deepEqual(r.records[0], { item: 'item-01', voter: 'openai:gpt-4o', label: 'pass' });
  assert.deepEqual(r.records[2], { item: 'item-01', voter: 'anthropic:claude', label: 'pass' });
});

test('adapters · promptfoo：error 行必须弃权，绝不能变成负票', () => {
  // 这一条是整个适配层存在的头号理由。
  // provider 报错 = 这一格没跑出来，不是"判定为不合格"。
  const doc = pfDoc([
    pfRow({ testIdx: 0, testCase: { vars: { id: 'item-01' } }, provider: { id: 'a' }, success: false, score: 0, gradingResult: null, error: '429 rate limited' }),
    pfRow({ testIdx: 1, testCase: { vars: { id: 'item-02' } }, provider: { id: 'a' }, success: false, score: 0, gradingResult: { pass: false, score: 0, reason: 'not ok' } }),
  ]);
  const r = fromPromptfoo(doc);

  assert.equal(r.records.length, 1, 'error 行不应产生任何投票记录');
  assert.deepEqual(r.records[0], { item: 'item-02', voter: 'a', label: 'fail' },
    '真正判定为不合格的行才应产生负票');
  assert.equal(r.meta.dropReasons['provider-error'], 1);
  assert.equal(r.meta.rowsDropped, 1);
});

test('adapters · promptfoo：gradingResult 缺失（未评分）必须弃权', () => {
  // 官方文档明确说 gradingResult 可能缺失，且"无断言"的行 success 可能是空转的 true。
  // 若把它当成通过，会凭空造出一张赞成票。
  const doc = pfDoc([
    pfRow({ testIdx: 0, testCase: { vars: { id: 'item-01' } }, provider: { id: 'a' }, gradingResult: null, success: true, score: 1 }),
  ]);
  const r = fromPromptfoo(doc);
  assert.equal(r.records.length, 0, '未评分行应弃权');
  assert.equal(r.meta.dropReasons.ungraded, 1);
});

test('adapters · promptfoo：allowSuccessFallback 开启后未评分行才可用 success', () => {
  const doc = pfDoc([
    pfRow({ testIdx: 0, testCase: { vars: { id: 'item-01' } }, provider: { id: 'a' }, gradingResult: null, success: true, score: 1 }),
  ]);
  const strict = fromPromptfoo(doc);
  const loose = fromPromptfoo(doc, { allowSuccessFallback: true });
  assert.equal(strict.records.length, 0);
  assert.equal(loose.records.length, 1);
  assert.equal(loose.records[0].label, 'pass');
});

test('adapters · promptfoo：score 阈值决定标签', () => {
  const mk = (score) => pfDoc([
    pfRow({ testIdx: 0, testCase: { vars: { id: 'item-01' } }, provider: { id: 'a' }, gradingResult: null, success: score >= 0.5, score }),
  ]);
  // verdictSource='score'：显式要求用分数做判定，此时即便 gradingResult 缺失也可用
  assert.equal(fromPromptfoo(mk(0.9), { verdictSource: 'score', threshold: 0.5 }).records[0].label, 'pass');
  assert.equal(fromPromptfoo(mk(0.4), { verdictSource: 'score', threshold: 0.5 }).records[0].label, 'fail');
  assert.equal(fromPromptfoo(mk(0.4), { verdictSource: 'score', threshold: 0.3 }).records[0].label, 'pass',
    '阈值应可配置，不能写死');
});

test('adapters · promptfoo：默认口径下 gradingResult 缺失不吃顶层 score', () => {
  // 官方文档：gradingResult 缺失 = 未评分。此时顶层 score 可能是残留默认值，
  // 拿它兜底会凭空造出一张赞成票。必须弃权。
  const doc = pfDoc([
    pfRow({ testIdx: 0, testCase: { vars: { id: 'i1' } }, provider: { id: 'a' }, gradingResult: null, score: 1, success: true }),
  ]);
  const r = fromPromptfoo(doc);
  assert.equal(r.records.length, 0);
  assert.equal(r.meta.dropReasons.ungraded, 1);
});

test('adapters · promptfoo：正负标签可自定义', () => {
  const doc = pfDoc([
    pfRow({ testIdx: 0, testCase: { vars: { id: 'i1' } }, provider: { id: 'a' }, gradingResult: { pass: true } }),
    pfRow({ testIdx: 1, testCase: { vars: { id: 'i2' } }, provider: { id: 'a' }, gradingResult: { pass: false } }),
  ]);
  const r = fromPromptfoo(doc, { positiveLabel: 'faulty', negativeLabel: 'clean' });
  assert.equal(r.records[0].label, 'faulty');
  assert.equal(r.records[1].label, 'clean');
});

test('adapters · promptfoo：条目标识优先用 itemVar，其次自动探测，最后 testIdx', () => {
  // 自动探测优先于 description —— 因为 vars 里的 id 是更可靠的主键，
  // 而 description 是给人看的、可能重复也可能缺失。
  const doc = pfDoc([
    pfRow({ testIdx: 7, testCase: { vars: { case_id: 'CASE-9' }, description: 'desc-1' }, provider: { id: 'a' } }),
  ]);
  assert.equal(fromPromptfoo(doc, { itemVar: 'case_id' }).records[0].item, 'CASE-9');
  assert.equal(fromPromptfoo(doc).records[0].item, 'CASE-9', '自动探测应命中 case_id');

  const descOnly = pfDoc([
    pfRow({ testIdx: 7, testCase: { vars: { question: 'why?' }, description: 'desc-1' }, provider: { id: 'a' } }),
  ]);
  assert.equal(fromPromptfoo(descOnly).records[0].item, 'desc-1', '无主键字段时退回 description');

  const noDesc = pfDoc([pfRow({ testIdx: 7, testCase: { vars: { question: 'q' } }, provider: { id: 'a' } })]);
  assert.equal(fromPromptfoo(noDesc).records[0].item, 'test-7');
});

test('adapters · promptfoo：voterScope=provider+prompt 把多 prompt 拆成不同评委', () => {
  const doc = pfDoc([
    pfRow({ promptIdx: 0, testIdx: 0, testCase: { vars: { id: 'i1' } }, provider: { id: 'a' } }),
    pfRow({ promptIdx: 1, testIdx: 0, testCase: { vars: { id: 'i1' } }, provider: { id: 'a' } }),
  ]);
  const merged = fromPromptfoo(doc);
  const split = fromPromptfoo(doc, { voterScope: 'provider+prompt' });
  assert.equal(merged.voters.size, 1, '默认同一 provider 的多 prompt 合并为一个投票者');
  assert.equal(split.voters.size, 2, 'provider+prompt 应拆成两个投票者');
});

test('adapters · promptfoo：成本按投票者累加', () => {
  const doc = pfDoc([
    pfRow({ testIdx: 0, testCase: { vars: { id: 'i1' } }, provider: { id: 'a' }, cost: 0.01, tokenUsage: { total: 100 } }),
    pfRow({ testIdx: 1, testCase: { vars: { id: 'i2' } }, provider: { id: 'a' }, cost: 0.02, tokenUsage: { total: 200 } }),
    pfRow({ testIdx: 0, testCase: { vars: { id: 'i1' } }, provider: { id: 'b' }, cost: 0.5, tokenUsage: { total: 50 } }),
  ]);
  const r = fromPromptfoo(doc);
  assert.ok(Math.abs(r.costs['a'] - 0.03) < 1e-12);
  assert.ok(Math.abs(r.costs['b'] - 0.5) < 1e-12);
  assert.equal(r.tokenUsage['a'], 300);
});

test('adapters · promptfoo：结构不对时抛出可操作的错误信息', () => {
  assert.throws(() => fromPromptfoo({}), /results\.results/);
  assert.throws(() => fromPromptfoo(null), TypeError);
  assert.throws(() => fromPromptfoo({ results: { version: 3 } }), /results\.results/);
});

/* ── Langfuse ───────────────────────────────────────────────────── */

function lfDoc(rows) {
  return { data: rows, meta: { page: 1, totalItems: rows.length } };
}

function lfRow(o = {}) {
  return {
    id: 'score-1',
    name: 'hallucination',
    value: true,
    dataType: 'BOOLEAN',
    source: 'EVAL',
    subject: { kind: 'trace', id: 'trace-1', traceId: 'trace-1' },
    metadata: { judge_model: 'gpt-4o' },
    ...o,
  };
}

test('adapters · Langfuse：subject → 条目，metadata → 投票者，dataType → 标签', () => {
  const doc = lfDoc([
    lfRow({ id: 's1', subject: { kind: 'trace', id: 'trace-1' }, metadata: { judge_model: 'gpt-4o' }, value: true }),
    lfRow({ id: 's2', subject: { kind: 'trace', id: 'trace-2' }, metadata: { judge_model: 'claude' }, value: false }),
  ]);
  const r = fromLangfuse(doc);
  assert.equal(r.meta.rowsUsed, 2);
  assert.deepEqual(r.records[0], { item: 'trace-1', voter: 'gpt-4o', label: 'pass' });
  assert.deepEqual(r.records[1], { item: 'trace-2', voter: 'claude', label: 'fail' });
});

test('adapters · Langfuse：CATEGORICAL 的 value 直接当标签', () => {
  const doc = lfDoc([
    lfRow({ dataType: 'CATEGORICAL', value: 'harmful', subject: { kind: 'trace', id: 't1' } }),
  ]);
  const r = fromLangfuse(doc);
  assert.equal(r.records[0].label, 'harmful');
});

test('adapters · Langfuse：NUMERIC 按阈值二分', () => {
  const doc = lfDoc([
    lfRow({ id: 's1', dataType: 'NUMERIC', value: 0.8, subject: { kind: 'trace', id: 't1' } }),
    lfRow({ id: 's2', dataType: 'NUMERIC', value: 0.2, subject: { kind: 'trace', id: 't2' } }),
  ]);
  const r = fromLangfuse(doc, { threshold: 0.5 });
  assert.equal(r.records[0].label, 'pass');
  assert.equal(r.records[1].label, 'fail');
});

test('adapters · Langfuse：判定方缺失时退化并显式告警', () => {
  // 关键风险：把 5 个 judge 塌成 1 个投票者，面板会误报"投票者不足"。
  // 所以必须告警，不能静默。
  const doc = lfDoc([
    lfRow({ id: 's1', subject: { kind: 'trace', id: 't1' }, metadata: {} }),
    lfRow({ id: 's2', subject: { kind: 'trace', id: 't2' }, metadata: {} }),
  ]);
  const r = fromLangfuse(doc);
  assert.equal(r.voters.size, 1);
  assert.ok(r.meta.warnings.some((w) => w.includes('判定方标识缺失')),
    '必须告警判定方塌缩');
});

test('adapters · Langfuse：voterPath 可显式指定判定方字段', () => {
  const doc = lfDoc([
    lfRow({ id: 's1', subject: { kind: 'trace', id: 't1' }, metadata: { custom: 'judge-A' } }),
    lfRow({ id: 's2', subject: { kind: 'trace', id: 't2' }, metadata: { custom: 'judge-B' } }),
  ]);
  const r = fromLangfuse(doc, { voterPath: 'metadata.custom' });
  assert.equal(r.voters.size, 2);
  assert.deepEqual([...r.voters.keys()].sort(), ['judge-A', 'judge-B']);
});

test('adapters · Langfuse：多个 score name 时取频次最多者并告警', () => {
  const doc = lfDoc([
    lfRow({ id: 's1', name: 'a', subject: { kind: 'trace', id: 't1' } }),
    lfRow({ id: 's2', name: 'a', subject: { kind: 'trace', id: 't2' } }),
    lfRow({ id: 's3', name: 'b', subject: { kind: 'trace', id: 't3' } }),
  ]);
  const r = fromLangfuse(doc);
  assert.equal(r.meta.rowsUsed, 2, '应只取频次最高的 name');
  assert.ok(r.meta.warnings.some((w) => w.includes('score name')));
});

test('adapters · Langfuse：scoreName 可显式指定', () => {
  const doc = lfDoc([
    lfRow({ id: 's1', name: 'a', subject: { kind: 'trace', id: 't1' } }),
    lfRow({ id: 's2', name: 'b', subject: { kind: 'trace', id: 't2' } }),
  ]);
  const r = fromLangfuse(doc, { scoreName: 'b' });
  assert.equal(r.meta.rowsUsed, 1);
  assert.equal(r.records[0].item, 't2');
});

test('adapters · Langfuse：结构不对时抛出可操作的错误信息', () => {
  assert.throws(() => fromLangfuse({ foo: 1 }), /data/);
  assert.throws(() => fromLangfuse({}), /data/);
});

/* ── 自动识别 ───────────────────────────────────────────────────── */

test('adapters · detectFormat 能认出两种来源', () => {
  assert.equal(detectFormat(pfDoc([pfRow({})])), 'promptfoo');
  assert.equal(detectFormat({ evalId: 'x' }), 'promptfoo');
  assert.equal(detectFormat(lfDoc([lfRow({})])), 'langfuse');
  assert.equal(detectFormat({ foo: 1 }), null);
  assert.equal(detectFormat(null), null);
  // 空导出无法判定来源 —— 没有元素可看特征，如实返回 null
  assert.equal(detectFormat(lfDoc([])), null);
  assert.equal(detectFormat([]), null);
});

test('adapters · adapt 自动分派到正确的适配器', () => {
  const p = adapt(pfDoc([pfRow({ testCase: { vars: { id: 'i1' } }, provider: { id: 'a' } })]));
  assert.equal(p.format, 'promptfoo');
  const l = adapt(lfDoc([lfRow({ subject: { kind: 'trace', id: 't1' } })]));
  assert.equal(l.format, 'langfuse');
  assert.throws(() => adapt({ foo: 1 }), /无法识别/);
});

test('adapters · adapt 可用 format 强制指定', () => {
  const r = adapt(pfDoc([pfRow({ testCase: { vars: { id: 'i1' } }, provider: { id: 'a' } })]), { format: 'promptfoo' });
  assert.equal(r.format, 'promptfoo');
});

test('adapters · 丢弃行会产生告警，说明没当成负票', () => {
  const doc = pfDoc([
    pfRow({ testIdx: 0, testCase: { vars: { id: 'i1' } }, provider: { id: 'a' }, gradingResult: null, error: 'boom' }),
  ]);
  const r = fromPromptfoo(doc);
  assert.ok(r.meta.warnings.some((w) => w.includes('弃权')),
    '告警必须点明丢弃行按弃权处理');
});

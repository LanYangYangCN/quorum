#!/usr/bin/env node
/**
 * 生成适配器示例夹具 —— 刻意构造出真实评测框架导出里的「脏数据」
 *
 * 场景设计（4 个投票者 × 6 个条目）：
 *   - openai:gpt-4o × 2 个条目、anthropic:claude × 2 个、google:gemini × 2 个
 *   - 其中：
 *     · 1 行 provider 调用失败（error 非空）→ 必须弃权，**不能**当负票
 *     · 1 行 gradingResult 缺失（未评分）→ 必须弃权
 *     · 1 行分数 0.42 低于默认阈值 0.5 → 应判为 fail
 *     · 1 行分数 0.78 高于阈值 → 应判为 pass
 *
 * 真实感来自：真导出里就是会有失败行、会有未评分行、会有连续分数。
 * 一个只在「全部成功 + 全是布尔」上测过的适配器，
 * 在真数据上第一步就会崩。
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'fixtures');
mkdirSync(OUT, { recursive: true });

/* ── promptfoo 导出 ─────────────────────────────────────────────── */

const PROVIDERS = ['openai:gpt-4o', 'anthropic:claude', 'google:gemini'];

const ROWS = [
  // { item, provider, score, pass, mode }
  { item: 'case-01', provider: 'openai:gpt-4o', score: 1, pass: true },
  { item: 'case-01', provider: 'anthropic:claude', score: 1, pass: true },
  { item: 'case-01', provider: 'google:gemini', score: 0.42, pass: false },
  { item: 'case-02', provider: 'openai:gpt-4o', score: 1, pass: true },
  { item: 'case-02', provider: 'anthropic:claude', score: 0.78, pass: true },
  { item: 'case-02', provider: 'google:gemini', score: 1, pass: true },
  { item: 'case-03', provider: 'openai:gpt-4o', score: 1, pass: true },
  { item: 'case-03', provider: 'anthropic:claude', score: 0, pass: false },
  { item: 'case-03', provider: 'google:gemini', score: 1, pass: true },
  // ── 脏数据 1：provider 调用失败 → 弃权 ──
  { item: 'case-04', provider: 'openai:gpt-4o', score: 0, pass: false, error: '429 Too Many Requests' },
  { item: 'case-04', provider: 'anthropic:claude', score: 1, pass: true },
  { item: 'case-04', provider: 'google:gemini', score: 1, pass: true },
  // ── 脏数据 2：未评分（gradingResult 缺失）→ 弃权 ──
  { item: 'case-05', provider: 'openai:gpt-4o', score: 1, pass: true, ungraded: true },
  { item: 'case-05', provider: 'anthropic:claude', score: 1, pass: true },
  { item: 'case-05', provider: 'google:gemini', score: 0, pass: false },
  { item: 'case-06', provider: 'openai:gpt-4o', score: 1, pass: true },
  { item: 'case-06', provider: 'anthropic:claude', score: 1, pass: true },
  { item: 'case-06', provider: 'google:gemini', score: 1, pass: true },
];

const pfRows = ROWS.map((r, idx) => {
  const base = {
    id: `res-${idx}`,
    promptIdx: 0,
    testIdx: idx,
    testCase: {
      vars: { id: r.item, prompt: `评估 ${r.item}` },
      description: r.item,
      assert: [{ type: 'llm-rubric', value: '回答是否正确？' }],
    },
    promptId: 'p1',
    provider: { id: r.provider, label: r.provider.split(':')[1] },
    prompt: { raw: '{{prompt}}', label: 'judge' },
    vars: { id: r.item, prompt: `评估 ${r.item}` },
    response: { output: `judgement for ${r.item}`, tokenUsage: { total: 120 } },
    error: null,
    failureReason: 'NONE',
    success: r.pass,
    score: r.score,
    latencyMs: 420,
    namedScores: { quality: r.score },
    cost: 0.002,
    tokenUsage: { prompt: 80, completion: 40, total: 120, cached: 0, numRequests: 1 },
  };
  if (r.error) {
    base.error = r.error;
    base.failureReason = 'ERROR';
    base.response = undefined;
  }
  if (r.ungraded) {
    base.gradingResult = null;
    base.namedScores = null;
  } else {
    base.gradingResult = {
      pass: r.pass,
      score: r.score,
      reason: r.pass ? '符合预期' : '不符合预期',
      componentResults: [
        { pass: r.pass, score: r.score, reason: r.pass ? 'ok' : 'ng', assertion: { type: 'llm-rubric', value: '回答是否正确？' } },
      ],
    };
  }
  return base;
});

const promptfooDoc = {
  evalId: 'eval-2026-12-11-demo',
  results: {
    version: 3,
    timestamp: '2026-12-11T04:00:00.000Z',
    results: pfRows,
    prompts: [{
      id: 'p1',
      raw: '{{prompt}}',
      label: 'judge',
      provider: 'openai:gpt-4o',
      metrics: { score: 0.83, testPassCount: 15, testFailCount: 3, testErrorCount: 1 },
    }],
    stats: {
      successes: 15, failures: 3, errors: 1,
      tokenUsage: { prompt: 1440, completion: 720, total: 2160, cached: 0, numRequests: 18 },
      durationMs: 8421,
    },
  },
  config: {
    providers: PROVIDERS.map((id) => ({ id, label: id.split(':')[1] })),
    tests: ROWS.map((r, idx) => ({
      vars: { id: r.item, prompt: `评估 ${r.item}` },
      assert: [{ type: 'llm-rubric', value: '回答是否正确？', provider: 'openai:gpt-4o' }],
    })),
  },
  shareableUrl: null,
};

writeFileSync(join(OUT, 'promptfoo-export.json'), `${JSON.stringify(promptfooDoc, null, 2)}\n`, 'utf8');

/* ── Langfuse scores 导出 ───────────────────────────────────────── */

const LF_ROWS = [
  { id: 'sc-01', trace: 'trace-a1', judge: 'gpt-4o', value: 0.92, dt: 'NUMERIC' },
  { id: 'sc-02', trace: 'trace-a1', judge: 'claude-3-5', value: 0.88, dt: 'NUMERIC' },
  { id: 'sc-03', trace: 'trace-b2', judge: 'gpt-4o', value: 0.31, dt: 'NUMERIC' },
  { id: 'sc-04', trace: 'trace-b2', judge: 'claude-3-5', value: 0.44, dt: 'NUMERIC' },
  { id: 'sc-05', trace: 'trace-c3', judge: 'gpt-4o', value: 0.77, dt: 'NUMERIC' },
  { id: 'sc-06', trace: 'trace-c3', judge: 'claude-3-5', value: 0.81, dt: 'NUMERIC' },
  { id: 'sc-07', trace: 'trace-d4', judge: 'gpt-4o', value: true, dt: 'BOOLEAN' },
  { id: 'sc-08', trace: 'trace-d4', judge: 'claude-3-5', value: false, dt: 'BOOLEAN' },
];

const langfuseDoc = {
  data: LF_ROWS.map((r) => ({
    id: r.id,
    projectId: 'proj-demo',
    name: 'correctness',
    value: r.value,
    dataType: r.dt,
    source: 'EVAL',
    environment: 'production',
    timestamp: '2026-12-11T04:00:00.000Z',
    createdAt: '2026-12-11T04:00:00.000Z',
    updatedAt: '2026-12-11T04:00:00.000Z',
    subject: { kind: 'trace', id: r.trace, traceId: r.trace },
    metadata: { judge_model: r.judge, total_cost: 0.003 },
    comment: null,
  })),
  meta: { page: 1, limit: 50, totalItems: LF_ROWS.length, totalPages: 1 },
};

writeFileSync(join(OUT, 'langfuse-scores.json'), `${JSON.stringify(langfuseDoc, null, 2)}\n`, 'utf8');

process.stdout.write(
  ` ✓ promptfoo-export.json（${pfRows.length} 行，含 1 行失败 + 1 行未评分）\n` +
  ` ✓ langfuse-scores.json（${LF_ROWS.length} 条 score，2 个 judge）\n`,
);

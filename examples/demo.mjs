#!/usr/bin/env node
/**
 * demo.mjs —— quorum 离线演示（自带断言，退出码即结论）
 *
 * 八个场景，全部离线、零成本、零网络：
 *   1. 同源联盟   —— 3 个 gpt 克隆 + 2 个独立模型，gpt 联盟在 4 个条目上集体误判
 *   2. 独立投票者 —— 同样 5 个投票者，但错误互不相关 → 不应产生改判
 *   3. 完全克隆   —— 3 个投票者票完全相同 → bloc 应被识别为 3 人
 *   4. 金标锚点   —— 给出真值后，判定「哪一派是对的」
 *   5. 证据层弃权 —— 面板不满足分析前提时整体弃权
 *   6. 适配器层   —— promptfoo / Langfuse 导出直接读入，失败行与未评分行弃权
 *   7. 预算曲线   —— 给定钱，最优投票者组合是什么；谁被淘汰、为什么
 *   8. 稳定性自审 —— 同一个面板换个种子，结论还一样吗
 *
 * 断言全部来自 fixture 的构造真值，不是"跑通就算过"。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { arbitrate, diffSummary, confidenceComparison } from '../src/arbitration.mjs';
import { renderText } from '../src/report.mjs';
import { adapt, detectFormat } from '../src/adapters.mjs';
import { analyzeBudget } from '../src/budget.mjs';
import { analyzeStability } from '../src/stability.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, 'fixtures');
const load = (name) =>
  readFileSync(join(FIX, `${name}.jsonl`), 'utf8').trim().split('\n').map(JSON.parse);
const loadJson = (name) => JSON.parse(readFileSync(join(FIX, name), 'utf8'));

let failures = 0;
function check(label, cond, detail = '') {
  const mark = cond ? '✓' : '✗';
  if (!cond) failures++;
  console.log(`   ${mark} ${label}${detail ? `  ${detail}` : ''}`);
}
function section(title) {
  console.log(`\n${'─'.repeat(74)}\n ${title}\n${'─'.repeat(74)}`);
}

/* ═══════════════ 场景 1：同源联盟堆票 ═══════════════ */
section('场景 1 · 同源联盟堆票（gpt-a/b/c 共享盲区）');
{
  const panel = load('panel-coalition');
  const r = arbitrate(panel);

  console.log(` 状态 ${r.status} · 独立单元 ${r.effective.nEffIndependent}/${r.effective.rawVoters}` +
    ` · 冗余度 ${(r.effective.redundancy * 100).toFixed(1)}%`);
  console.log(` bloc：${r.structure.blocs.map((b) => `[${b.members.join(',')}]`).join(' ')}`);
  console.log(` 改判：${r.stats.majorityFlips}/${r.stats.itemCount} 个条目上多数票被推翻`);

  const gptBloc = r.structure.blocs.find((b) => b.size === 3);
  check('检出 3 人同源 bloc', !!gptBloc && gptBloc.members.join(',') === 'gpt-a,gpt-b,gpt-c');
  check('bloc 由随机化检验确认（p < 0.05）', !!gptBloc && gptBloc.evidence.pValue < 0.05,
    gptBloc ? `p=${gptBloc.evidence.pValue.toExponential(2)}` : '');
  check('独立单元数降为 3（5 人只提供 3 份证据）', r.effective.nEffIndependent === 3);
  check('4 个盲区条目被改判', r.stats.majorityFlips === 4,
    `实际 ${r.stats.majorityFlips}`);
  check('改判条目正是共享盲区', diffSummary(r).every((d) =>
    ['item-07', 'item-08', 'item-13', 'item-19'].includes(d.item)));
  check('QS002 同源集团规则触发', r.issues.some((i) => i.code === 'QS002'));
  check('QA001 多数票被推翻规则触发', r.issues.some((i) => i.code === 'QA001'));

  const cc = confidenceComparison(r);
  console.log(` 多数票可决率 ${(cc.majorityDecisiveRate * 100).toFixed(1)}%` +
    ` vs 修正后可决率 ${(cc.normalizedDecisiveRate * 100).toFixed(1)}%`);
}

/* ═══════════════ 场景 2：独立投票者（对照组） ═══════════════ */
section('场景 2 · 独立投票者（对照组，不应改判）');
{
  const panel = load('panel-independent');
  const r = arbitrate(panel);

  console.log(` 状态 ${r.status} · 独立单元 ${r.effective.nEffIndependent}/${r.effective.rawVoters}` +
    ` · 冗余度 ${(r.effective.redundancy * 100).toFixed(1)}%`);

  check('未检出任何 bloc', r.structure.blocs.every((b) => b.size === 1));
  check('独立单元数 = 投票者数', r.effective.nEffIndependent === 5);
  check('冗余度为 0', r.effective.redundancy === 0);
  check('没有改判', r.stats.majorityFlips === 0);
  check('不触发 QS002', !r.issues.some((i) => i.code === 'QS002'));
  check('不触发 QA001', !r.issues.some((i) => i.code === 'QA001'));
}

/* ═══════════════ 场景 3：完全克隆 ═══════════════ */
section('场景 3 · 完全克隆（3 个投票者票完全相同）');
{
  const panel = load('panel-clones');
  const r = arbitrate(panel);

  const bloc = r.structure.blocs.find((b) => b.size === 3);
  console.log(` bloc：${r.structure.blocs.map((b) => `[${b.members.join(',')}]`).join(' ')}`);

  check('克隆被识别为 3 人 bloc', !!bloc);
  check('随机化 p 值显著', !!bloc && bloc.evidence.pValue < 0.05,
    bloc ? `p=${bloc.evidence.pValue.toExponential(2)}` : '');
  check('独立单元数降为 3', r.effective.nEffIndependent === 3);
  check('4 个盲区条目被改判', r.stats.majorityFlips === 4);
}

/* ═══════════════ 场景 4：金标锚点判定 ═══════════════ */
section('场景 4 · 金标锚点（判定「哪一派是对的」）');
{
  const panel = load('panel-coalition');
  const truth = JSON.parse(readFileSync(join(FIX, 'panel-coalition.truth.json'), 'utf8'));
  const r = arbitrate(panel, { anchor: truth });

  const a = r.anchor;
  console.log(` 多数票 ${a.majorityCorrect}/${a.size}（${(a.majorityAccuracy * 100).toFixed(1)}%）` +
    ` · bloc 归一化 ${a.normalizedCorrect}/${a.size}（${(a.normalizedAccuracy * 100).toFixed(1)}%）` +
    ` · DS 后验 ${a.dsCorrect}/${a.size}（${(a.dsAccuracy * 100).toFixed(1)}%）`);
  for (const b of a.perBloc) {
    console.log(`   bloc ${b.bloc} [${b.members.join(', ')}] 准确率 ${b.correct}/${b.answered}` +
      `（${(b.accuracy * 100).toFixed(1)}%）`);
  }

  check('锚点全部命中', a.size === 20);
  check('多数票准确率 75%（4 个盲区条目错）', a.majorityCorrect === 15 && a.majorityAccuracy === 0.75);
  check('bloc 归一化准确率 95%（修正了盲区条目）', a.normalizedCorrect === 19 && a.normalizedAccuracy === 0.95);
  check('归一化优于多数票', a.normalizedAccuracy > a.majorityAccuracy);
  check('★ DS 准确率非 0（回归：items[].ds.labelIndex 曾缺失）', a.dsAccuracy > 0,
    `ds=${a.dsAccuracy}（${a.dsCorrect}/${a.size}）`);
  check('DS 计数与准确率自洽', a.dsCorrect === a.dsAccuracy * a.size);
  check('gpt bloc 准确率最低', a.perBloc[0].accuracy < a.perBloc[1].accuracy);
  check('QA005 触发（多数票被证明是错的）', r.issues.some((i) => i.code === 'QA005'));
}

/* ═══════════════ 场景 5：证据层弃权 ═══════════════ */
section('场景 5 · 证据层弃权（面板不满足分析前提）');
{
  const r = arbitrate([
    { item: 'i1', voter: 'a', label: 'x' },
    { item: 'i2', voter: 'b', label: 'y' },
  ], { minItems: 3 });

  check('状态为 untrusted', r.status === 'untrusted');
  check('trustworthy 为 false', r.trustworthy === false);
  check('触发 QE001', r.issues.some((i) => i.code === 'QE001'));
}

/* ═══════════════ 场景 6：适配器层 ═══════════════ */
section('场景 6 · 适配器层（真实评测导出直接读入，失败行弃权）');
{
  // ── promptfoo ──
  const pfDoc = loadJson('promptfoo-export.json');
  console.log(` 识别格式：${detectFormat(pfDoc)}`);
  const pf = adapt(pfDoc);
  console.log(` 采纳 ${pf.meta.rowsUsed}/${pf.meta.rowsTotal} 行` +
    ` · 丢弃 ${pf.meta.rowsDropped} 行（${Object.entries(pf.meta.dropReasons)
      .map(([k, v]) => `${k}=${v}`).join(', ')}）`);
  console.log(` 投票者：${[...pf.voters.keys()].join(', ')}`);

  check('自动识别为 promptfoo', detectFormat(pfDoc) === 'promptfoo');
  check('18 行里采纳 16 行', pf.meta.rowsUsed === 16 && pf.meta.rowsTotal === 18);
  check('丢弃原因被分类记录', pf.meta.dropReasons['provider-error'] === 1
    && pf.meta.dropReasons.ungraded === 1,
    JSON.stringify(pf.meta.dropReasons));

  const has = (item, voter) =>
    pf.records.some((r) => r.item === item && r.voter === voter);
  check('★ 调用失败的那格没有被当成负票', !has('case-04', 'openai:gpt-4o'),
    '若当成负票，gpt-4o 会凭空多出一张反对票');
  check('★ 未评分的那格没有被当成赞成票', !has('case-05', 'openai:gpt-4o'),
    '若拿顶层 score 兜底，gpt-4o 会凭空多出一张赞成票');
  check('其余格子都在', has('case-04', 'anthropic:claude') && has('case-05', 'google:gemini'));

  // 适配产物直接可仲裁
  const pfPanel = arbitrate(pf.records);
  check('适配产物可直接仲裁',
    pfPanel.panel.items.length === 6 && pfPanel.panel.voters.length === 3,
    `${pfPanel.panel.items.length} 条目 × ${pfPanel.panel.voters.length} 投票者`);

  // ── Langfuse ──
  const lfDoc = loadJson('langfuse-scores.json');
  const lf = adapt(lfDoc, { voterPath: 'metadata.judge_model' });
  console.log(` Langfuse：${lf.meta.rowsUsed} 条 score → ${lf.voters.size} 个判定方` +
    `（${[...lf.voters.keys()].join(', ')}）`);

  check('自动识别为 langfuse', detectFormat(lfDoc) === 'langfuse');
  check('从 metadata 抽出 2 个判定方', lf.voters.size === 2,
    [...lf.voters.keys()].join(', '));
  check('没有把 2 个 judge 塌成 1 个', lf.records.length === 8);
}

/* ═══════════════ 场景 7：预算-独立证据曲线 ═══════════════ */
section('场景 7 · 预算曲线（钱花在哪最值，谁被淘汰）');
{
  const panel = load('panel-coalition');
  const truth = loadJson('panel-coalition.truth.json');
  const b = analyzeBudget(panel, { anchor: truth, permutations: 600 });

  const rec = b.recommendation;
  console.log(` 口径 ${rec.objectiveLabel} · 枚举 ${b.exhaustive ? '穷举' : '贪心'} · ` +
    `评估 ${b.combinationsConsidered} 个组合`);
  console.log(` 推荐组合：${rec.voters.join(' + ')}（成本 ${rec.cost.toFixed(2)} / 全量 ${b.totalCost.toFixed(2)}）`);
  console.log(` 归一化准确率 ${(rec.normalizedAccuracy * 100).toFixed(1)}% · ` +
    `独立证据 ${rec.nEffIndependent} 份 · 可省 ${(rec.savingsRatio * 100).toFixed(1)}%`);
  for (const x of b.redundant) {
    console.log(` 淘汰 ${x.voter}（成本 ${x.cost.toFixed(2)}）—— ${x.reasonDetail}`);
  }

  check('枚举是穷举（保证全局最优）', b.exhaustive === true);
  check('推荐组合成本低于全量面板', rec.cost < b.totalCost,
    `${rec.cost.toFixed(2)} < ${b.totalCost.toFixed(2)}`);
  check('推荐组合达到最高准确率', rec.normalizedAccuracy === 0.95,
    `${rec.normalizedAccuracy}`);
  check('推荐组合提供多份独立证据', rec.nEffIndependent >= 2, `${rec.nEffIndependent} 份`);
  check('识别出可替代冗余投票者', b.redundant.length > 0,
    b.redundant.map((x) => x.voter).join(','));
  check('冗余投票者不在推荐组合里',
    b.redundant.every((x) => !rec.voters.includes(x.voter)));
  check('冗余原因被判定（同源 / 更弱 / 等价）',
    b.redundant.every((x) => ['same-bloc', 'weaker', 'equivalent'].includes(x.reason)));
  check('★ 同源克隆被标为 same-bloc',
    b.redundant.some((x) => x.reason === 'same-bloc'),
    b.redundant.map((x) => `${x.voter}:${x.reason}`).join(' '));
}

/* ═══════════════ 场景 8：多种子稳定性自审 ═══════════════ */
section('场景 8 · 稳定性自审（工具审自己的结论）');
{
  // 8a：旗舰面板 —— 结论稳健
  const stable = analyzeStability(load('panel-coalition'), { seeds: 6, permutations: 600 });
  console.log(` 稳健面板：综合评分 ${stable.score.toFixed(3)} ${stable.level}` +
    ` · 独立证据 ${stable.nEff.min}~${stable.nEff.max} · 改判 ${stable.majorityFlips.min}~${stable.majorityFlips.max}`);
  check('旗舰面板结论稳定', stable.level === 'stable');
  check('独立证据数不随种子波动', stable.nEff.range === 0);
  check('无结论漂移条目', stable.labelDrift.count === 0);
  check('5 个分项全部满分（综合评分取短板）',
    Object.values(stable.components).every((v) => v === 1));

  // 8b：边界面板 —— 3 人面板，bloc 检出卡在阈值边缘，结论随种子漂移
  const unstable = analyzeStability(load('panel-borderline'), { seeds: 8, permutations: 400 });
  console.log(` 边界面板：综合评分 ${unstable.score.toFixed(3)} ${unstable.level}` +
    ` · 独立证据 ${unstable.nEff.values.join(',')}` +
    ` · 漂移条目 ${unstable.labelDrift.count} 个`);
  console.log(` 判定：${unstable.verdict}`);

  check('★ 边界面板被判定为不稳定', unstable.level === 'unstable', `level=${unstable.level}`);
  check('★ 独立证据数随种子波动（2~3）',
    unstable.nEff.min === 2 && unstable.nEff.max === 3,
    `min=${unstable.nEff.min} max=${unstable.nEff.max}`);
  check('★ 有条目结论漂移', unstable.labelDrift.count > 0,
    `${unstable.labelDrift.count} 个：${unstable.labelDrift.items.map((d) => d.item).join(', ')}`);
  check('★ 最坏情况被点名', typeof unstable.worstCase.seed === 'number');

  // 不稳定性并入主报告 → 触发 QS011 / QS012 / QS013
  const merged = arbitrate(load('panel-borderline'), { stability: unstable });
  const codes = merged.issues.map((i) => i.code);
  console.log(` 并入主报告后触发的规则：${codes.filter((c) => /^QS01[123]$/.test(c)).join(', ')}`);
  check('★ QS011 bloc 划分不稳定被触发', codes.includes('QS011'));
  check('★ QS012 独立证据数随种子波动被触发', codes.includes('QS012'));
  check('★ QS013 结论随种子漂移被触发', codes.includes('QS013'));

  // 反向：没传 stability 就不该产生这三条规则
  const plain = arbitrate(load('panel-borderline'));
  const plainCodes = plain.issues.map((i) => i.code);
  check('未测稳定性时不产生 QS011-013（没测过 ≠ 稳定）',
    !plainCodes.some((c) => ['QS011', 'QS012', 'QS013'].includes(c)));
}

/* ═══════════════ 完整文本报告示例 ═══════════════ */
section('附：完整文本报告（场景 1 真实输出）');
{
  const r = arbitrate(load('panel-coalition'));
  const text = renderText(r);
  const lines = text.split('\n');
  // 只展示头尾，中间省略，避免刷屏
  console.log(lines.slice(0, 14).join('\n'));
  console.log(`   …（省略 ${lines.length - 22} 行）…`);
  console.log(lines.slice(-8).join('\n'));
}

console.log(`\n${'═'.repeat(74)}`);
if (failures === 0) {
  console.log(' ✓ 全部断言通过');
  process.exitCode = 0;
} else {
  console.log(` ✗ ${failures} 条断言失败`);
  process.exitCode = 1;
}

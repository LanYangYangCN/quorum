/**
 * report.mjs — 报告渲染（text / json / markdown）
 */

import { RULES, diffSummary, confidenceComparison } from './arbitration.mjs';

const W = 74;
const RULE = '═'.repeat(W);

function pad(s, n) {
  const str = String(s);
  return str.length >= n ? str : str + ' '.repeat(n - str.length);
}
function padStart(s, n) {
  const str = String(s);
  return str.length >= n ? str : ' '.repeat(n - str.length) + str;
}
function pct(x) {
  return `${(x * 100).toFixed(1)}%`;
}

function statusBadge(status) {
  if (status === 'pass') return 'PASS';
  if (status === 'warn') return 'WARN';
  return 'UNTRUSTED';
}

/**
 * 文本报告。
 */
export function renderText(result) {
  const L = [];
  L.push(RULE);
  L.push(' quorum · 多投票者共识仲裁（相关性感知）');
  L.push(RULE);
  L.push(` 状态   ${statusBadge(result.status)}${result.trustworthy ? '' : '（证据不可信）'}`);
  L.push(` 面板   ${result.stats.itemCount} 条目 · ${result.stats.voterCount} 投票者 · ${result.stats.labelCount} 标签`);
  L.push(` 分歧   ${result.stats.contestedItems} 个条目存在分歧`);
  L.push('');

  // ── 一致性（描述性）──
  L.push('── 一致性（描述性 · 不用于 bloc 判定） ─────────────────────────────');
  if (result.agreement.pairs.length === 0) {
    L.push(' 投票者不足 2 个，无法计算两两一致性');
  } else {
    L.push(' 投票对                n   一致率   偶然一致      κ');
    for (const p of result.agreement.pairs) {
      L.push(
        ` ${pad(p.v1, 13)} ${pad(p.v2, 13)} ${padStart(p.n, 3)} ${padStart(pct(p.observed), 8)} ${padStart(pct(p.expected), 10)} ${padStart(p.kappa.toFixed(3), 8)}`,
      );
    }
    L.push(' ⚠ 一致率高只说明"这批题简单"，不说明"这两个人是一伙的"');
    L.push('   κ 不参与 bloc 判定 —— 判定改用枢轴一致性 + 条目内置换确认检验');
  }
  L.push('');

  // ── 枢轴剖面 ──
  L.push('── 枢轴剖面（移除该投票者后结论会变的条目） ─────────────────────────');
  L.push(' 投票者          枢轴数   支撑多数  异议   枢轴条目');
  for (const p of result.structure.profiles) {
    const items = p.pivotItems.length > 0 ? p.pivotItems.join(',') : '—';
    L.push(
      ` ${pad(p.voter, 13)} ${padStart(p.pivotCount, 6)} ${padStart(p.carriedCount, 9)} ${padStart(p.dissentCount, 5)}   ${items}`,
    );
  }
  L.push('');

  // ── bloc 划分 ──
  L.push('── bloc 划分（系统性地一起行动的投票者群） ──────────────────────────');
  L.push(' 确认检验零假设：投票者在条目内可交换（条目内置换）· 判据：组决定性条目数');
  for (const b of result.structure.blocs) {
    if (b.size === 1) {
      L.push(` bloc ${b.id}  ${pad(b.members.join(', '), 40)} 独立投票者`);
    } else {
      const ev = b.evidence;
      L.push(` bloc ${b.id}  ${pad(b.members.join(', '), 40)} 组决定性 ${ev.decisiveCount} 条 · 随机化 p=${ev.pValue.toExponential(2)}`);
      if (ev.decisiveItems.length > 0) {
        L.push(`         组决定性条目：${ev.decisiveItems.join(', ')}`);
      }
      L.push(`         零分布：中位数 ${ev.nullMedian} · p95 ${ev.nullP95} · 最大 ${ev.nullMax}`);
      if (ev.sharedBlindItems.length > 0) {
        L.push(`         共享盲区条目：${ev.sharedBlindItems.join(', ')}（${ev.sharedBlindCount} 条）`);
      }
    }
  }
  if (result.structure.rejected.length > 0) {
    L.push('');
    L.push(' 被否决的候选（统计检验不通过 → 视为独立投票者）');
    for (const r of result.structure.rejected) {
      L.push(`   ✗ [${r.members.join(', ')}] ${r.reason}`);
    }
  }
  L.push('');

  // ── 有效样本量 ──
  L.push('── 有效样本量 ─────────────────────────────────────────────────────────');
  L.push(` 投票者数        ${result.effective.rawVoters}`);
  L.push(` 独立单元数      ${result.effective.nEffIndependent}（bloc 数量）`);
  L.push(` 信息量折算 n_eff ${result.effective.nEff.toFixed(2)}`);
  L.push(` 冗余度          ${pct(result.effective.redundancy)}`);
  L.push('');

  // ── 投票者可靠度 ──
  L.push('── 投票者可靠度（DS 无金标估计） ─────────────────────────────────────');
  L.push(' 投票者          可靠度    作答数    有效权重');
  for (const r of result.reliability) {
    L.push(` ${pad(r.voter, 14)} ${padStart(pct(r.accuracy), 8)} ${padStart(r.answered, 8)} ${padStart(r.effectiveWeight.toFixed(4), 11)}`);
  }
  L.push('');

  // ── 多数票 vs 相关性修正 ──
  const cc = confidenceComparison(result);
  if (cc) {
    L.push('── 多数票 vs 相关性修正 ──────────────────────────────────────────────');
    L.push(` 两者结论一致    ${cc.agreement}/${cc.items} 条目（${pct(cc.agreementRate)}）`);
    L.push(` 多数票可决率    ${pct(cc.majorityDecisiveRate)}`);
    L.push(` 修正后可决率    ${pct(cc.normalizedDecisiveRate)}`);
    if (cc.overstatement > 0) {
      L.push(` ⚠ 多数票口径高估了 ${pct(cc.overstatement)} —— 同 bloc 堆叠出来的"多数"不是独立证据`);
    }
    L.push('');
  }

  // ── 改判清单 ──
  const diffs = diffSummary(result);
  if (diffs.length > 0) {
    L.push('── 改判清单（多数票 → 修正结论） ─────────────────────────────────────');
    for (const d of diffs) {
      L.push(` ✗ ${d.item}`);
      L.push(`     多数票 ${d.majorityLabel}（${d.majorityVotes} 票）→ 修正 ${d.normalizedLabel}`);
      L.push(`     独立支撑 ${d.supportBlocs}/${d.totalBlocs} 个 bloc · DS 后验 ${d.dsLabel}（${pct(d.dsConfidence)}）`);
      L.push(`     原因：${d.reason}`);
    }
    L.push('');
  }

  // ── 锚点判定 ──
  if (result.anchor) {
    const a = result.anchor;
    L.push('── 金标锚点判定（解决无金标时的可识别性边界） ───────────────────────');
    L.push(` 锚点条目 ${a.size} 条${a.sufficient ? '' : '（少于 5 条，判定仅供参考）'}`);
    L.push(` 多数票准确率    ${a.majorityCorrect}/${a.size}（${pct(a.majorityAccuracy)}）`);
    L.push(` bloc 归一化准确率 ${a.normalizedCorrect}/${a.size}（${pct(a.normalizedAccuracy)}）`);
    L.push(` DS 后验准确率    ${pct(a.dsAccuracy)}`);
    L.push('');
    L.push(' 每个 bloc 的锚点准确率（哪个 bloc 是瞎的 —— 有金标才可判定）');
    for (const b of a.perBloc) {
      if (b.answered === 0) continue;
      const mark = b.accuracy < 0.5 ? ' ← 系统性偏盲' : '';
      L.push(`   bloc ${b.bloc} [${b.members.join(', ')}] ${b.correct}/${b.answered}（${pct(b.accuracy)}）${mark}`);
    }
    L.push('');
  } else {
    L.push('── 金标锚点判定 ───────────────────────────────────────────────────────');
    L.push(' 未提供锚点（--anchor）：只能判定"结论靠几份独立证据"，');
    L.push(' 无法判定"哪一派是对的" —— 这是方法论边界，不是缺陷。');
    L.push('');
  }

  // ── 稳定性 ──
  if (result.stability) {
    const s = result.stability;
    L.push('── 稳定性（多种子自审） ─────────────────────────────────────────────');
    L.push(` 综合评分    ${s.score.toFixed(3)}  ${s.level}`);
    L.push(` 判定        ${s.verdict}`);
    L.push(` 种子数      ${s.seeds}`);
    L.push(` bloc 一致性 ${s.components.blocAgreement.toFixed(3)}`);
    L.push(` 改判一致性  ${s.components.flipStability.toFixed(3)}`);
    L.push(` 结论漂移    ${s.components.labelStability.toFixed(3)}`);
    L.push(` 独立证据数  ${s.nEff.min}–${s.nEff.max}（极差 ${s.nEff.range}）`);
    if (s.labelDrift.count > 0) {
      L.push(` ⚠ ${s.labelDrift.count} 个条目的结论随种子漂移 —— 该数字是随机变量的一个样本`);
    }
    L.push('');
  }

  // ── 问题清单 ──
  L.push('── 问题清单 ───────────────────────────────────────────────────────────');
  if (result.issues.length === 0) {
    L.push(' ✓ 未发现问题');
  } else {
    for (const i of result.issues) {
      const mark = i.level === 'error' ? '✗' : i.level === 'warn' ? '⚠' : '·';
      L.push(` ${mark} ${i.code} ${i.title}`);
      if (i.detail) L.push(`     ${i.detail}`);
    }
  }
  L.push(RULE);
  return L.join('\n');
}

/**
 * JSON 报告（给 CI 解析）。
 */
export function renderJson(result) {
  return JSON.stringify({
    status: result.status,
    trustworthy: result.trustworthy,
    stats: result.stats,
    structure: result.structure,
    agreement: result.agreement,
    effective: result.effective,
    reliability: result.reliability,
    fit: {
      converged: result.fit.converged,
      iterations: result.fit.iterations,
      logLikelihood: result.fit.logLikelihood,
    },
    anchor: result.anchor,
    stability: result.stability ?? null,
    items: result.items.map((it) => ({
      item: it.item,
      majorityLabel: it.majority.label,
      majorityVotes: it.majority.votes,
      normalizedLabel: it.normalized.label,
      supportBlocs: it.normalized.supportBlocs,
      totalBlocs: it.normalized.totalBlocs,
      dsLabel: it.ds.label,
      dsConfidence: it.ds.confidence,
      flags: it.flags,
    })),
    diffs: diffSummary(result),
    issues: result.issues.map((i) => ({
      code: i.code, level: i.level, title: i.title, desc: i.desc, detail: i.detail,
    })),
  }, null, 2);
}

/**
 * Markdown 报告。
 */
export function renderMarkdown(result) {
  const L = [];
  L.push('# quorum 共识仲裁报告');
  L.push('');
  L.push(`**状态**：\`${statusBadge(result.status)}\`${result.trustworthy ? '' : '（证据不可信）'}`);
  L.push('');
  L.push(`- 条目：${result.stats.itemCount}`);
  L.push(`- 投票者：${result.stats.voterCount}`);
  L.push(`- 标签：${result.stats.labelCount}`);
  L.push(`- 分歧条目：${result.stats.contestedItems}`);
  L.push('');

  L.push('## bloc 划分');
  L.push('');
  L.push('| bloc | 成员 | 规模 | 组决定性条目 | 共享盲区条目 | 随机化 p |');
  L.push('|---|---|---|---|---|---|');
  for (const b of result.structure.blocs) {
    const ev = b.evidence;
    L.push(`| ${b.id} | ${b.members.join(', ')} | ${b.size} | ${b.size > 1 ? ev.decisiveItems.join(', ') || '—' : '—'} | ${b.size > 1 ? ev.sharedBlindItems.join(', ') || '—' : '—'} | ${b.size > 1 ? ev.pValue.toExponential(2) : '—'} |`);
  }
  L.push('');

  L.push('## 枢轴剖面');
  L.push('');
  L.push('| 投票者 | 枢轴数 | 支撑多数 | 异议 | 枢轴条目 |');
  L.push('|---|---|---|---|---|');
  for (const p of result.structure.profiles) {
    L.push(`| ${p.voter} | ${p.pivotCount} | ${p.carriedCount} | ${p.dissentCount} | ${p.pivotItems.join(', ') || '—'} |`);
  }
  L.push('');

  L.push('## 有效样本量');
  L.push('');
  L.push('| 指标 | 值 |');
  L.push('|---|---|');
  L.push(`| 投票者数 | ${result.effective.rawVoters} |`);
  L.push(`| 独立单元数 | ${result.effective.nEffIndependent} |`);
  L.push(`| n_eff | ${result.effective.nEff.toFixed(2)} |`);
  L.push(`| 冗余度 | ${pct(result.effective.redundancy)} |`);
  L.push('');

  L.push('## 投票者可靠度');
  L.push('');
  L.push('| 投票者 | 可靠度 | 作答数 | 有效权重 |');
  L.push('|---|---|---|---|');
  for (const r of result.reliability) {
    L.push(`| ${r.voter} | ${pct(r.accuracy)} | ${r.answered} | ${r.effectiveWeight.toFixed(4)} |`);
  }
  L.push('');

  if (result.anchor) {
    const a = result.anchor;
    L.push('## 金标锚点判定');
    L.push('');
    L.push('| 口径 | 正确 | 总数 | 准确率 |');
    L.push('|---|---|---|---|');
    L.push(`| 多数票 | ${a.majorityCorrect} | ${a.size} | ${pct(a.majorityAccuracy)} |`);
    L.push(`| bloc 归一化 | ${a.normalizedCorrect} | ${a.size} | ${pct(a.normalizedAccuracy)} |`);
    L.push(`| DS 后验 | ${a.dsCorrect} | ${a.size} | ${pct(a.dsAccuracy)} |`);
    L.push('');
    L.push('| bloc | 成员 | 锚点准确率 |');
    L.push('|---|---|---|');
    for (const b of a.perBloc) {
      if (b.answered === 0) continue;
      L.push(`| ${b.bloc} | ${b.members.join(', ')} | ${b.correct}/${b.answered}（${pct(b.accuracy)}） |`);
    }
    L.push('');
  }

  const diffs = diffSummary(result);
  if (diffs.length > 0) {
    L.push('## 改判清单');
    L.push('');
    L.push('| 条目 | 多数票 | 修正 | 独立支撑 | DS 后验 |');
    L.push('|---|---|---|---|---|');
    for (const d of diffs) {
      L.push(`| ${d.item} | ${d.majorityLabel} (${d.majorityVotes}) | ${d.normalizedLabel} | ${d.supportBlocs}/${d.totalBlocs} | ${d.dsLabel} (${pct(d.dsConfidence)}) |`);
    }
    L.push('');
  }

  L.push('## 问题清单');
  L.push('');
  if (result.issues.length === 0) {
    L.push('未发现问题。');
  } else {
    for (const i of result.issues) {
      L.push(`- **${i.code}** \`${i.level}\` ${i.title} — ${i.detail || i.desc}`);
    }
  }
  L.push('');
  return L.join('\n');
}

/**
 * 预算-准确率曲线的文本报告。
 *
 * 关键：口径必须显式。无金标时纵轴是「独立证据单元数」，
 * 那是准确率的**上界代理**，不是准确率 —— 混着说就是骗人。
 */
export function renderBudget(result) {
  const L = [];
  const W = 74;
  L.push('═'.repeat(W));
  L.push(' quorum · 预算-独立证据曲线');
  L.push('═'.repeat(W));
  L.push(` 口径        ${result.hasAnchor ? '归一化准确率（基于金标锚点）' : '独立证据单元数（无金标 · 准确率上界代理）'}`);
  L.push(` 组合枚举    ${result.exhaustive ? '穷举（保证全局最优）' : '贪心前缀（启发式，非全局最优）'}`);
  L.push(` 已评估组合  ${result.combinationsConsidered}${result.exhaustive ? '' : ` / ${result.combinationsTotal}`}`);
  L.push('');

  L.push('── 单投票者画像 ─────────────────────────────────────────────────────');
  L.push(' 投票者          成本   独立证据  多数票准确  归一化准确');
  for (const v of result.voters) {
    L.push(` ${pad(v.voter, 14)} ${padStart(v.cost.toFixed(2), 7)} ${padStart(v.nEffIndependent ?? '—', 9)} ` +
      `${padStart(v.majorityAccuracy === null || v.majorityAccuracy === undefined ? '—' : pct(v.majorityAccuracy), 11)} ` +
      `${padStart(v.normalizedAccuracy === null || v.normalizedAccuracy === undefined ? '—' : pct(v.normalizedAccuracy), 11)}`);
  }
  L.push('');

  L.push('── 帕累托前沿（成本 → 目标口径，不可被支配的组合） ──────────────────');
  if (result.frontier.length === 0) {
    L.push(' 无可用组合');
  } else {
    L.push(' 成本   投票者数  独立证据  多数票准确  归一化准确  组合');
    for (const p of result.frontier) {
      L.push(` ${padStart(p.cost.toFixed(2), 6)} ${padStart(p.voters.length, 9)} ` +
        `${padStart(p.nEffIndependent ?? '—', 9)} ` +
        `${padStart(p.majorityAccuracy === null || p.majorityAccuracy === undefined ? '—' : pct(p.majorityAccuracy), 11)} ` +
        `${padStart(p.normalizedAccuracy === null || p.normalizedAccuracy === undefined ? '—' : pct(p.normalizedAccuracy), 11)}  ` +
        p.voters.join('+'));
    }
  }
  L.push('');

  L.push('── 推荐组合 ─────────────────────────────────────────────────────────');
  const rec = result.recommendation;
  if (!rec.voters) {
    L.push(` ${rec.reason}`);
  } else {
    L.push(` 组合        ${rec.voters.join(' + ')}`);
    L.push(` 成本        ${rec.cost.toFixed(2)}（全量面板 ${rec.fullPanel.cost.toFixed(2)}）`);
    L.push(` ${pad(rec.objectiveLabel, 12)} ${rec.objective}`);
    if (rec.majorityAccuracy !== null && rec.majorityAccuracy !== undefined) {
      L.push(` 多数票准确  ${pct(rec.majorityAccuracy)}`);
      L.push(` 归一化准确  ${pct(rec.normalizedAccuracy)}`);
    }
    if (rec.nEffIndependent !== null && rec.nEffIndependent !== undefined) {
      L.push(` 独立证据    ${rec.nEffIndependent} 份`);
    }
    if (rec.tiedWithBest !== undefined && rec.tiedWithBest > 1) {
      L.push(` 打平组合    ${rec.tiedWithBest} 个在统计上与最优打平 —— 差异在噪声内，非显著优劣`);
    }
    if (rec.savings > 0) {
      L.push(` 可省        ${rec.savings.toFixed(2)}（${pct(rec.savingsRatio)}）`);
    }
    L.push(` 依据        ${rec.rationale}`);
  }
  L.push('');

  if (result.zeroMarginal.length > 0) {
    L.push('── 零边际收益投票者（留一检验：从全量面板去掉它，结论口径不变） ───');
    for (const z of result.zeroMarginal) {
      L.push(` ✗ ${z.voter}（成本 ${z.cost.toFixed(2)}）`);
      L.push(`     全量面板 ${z.baselineObjective} → 去掉后 ${z.withoutObjective}（口径不变）`);
      if (z.nEffDelta !== 0 && z.nEffDelta !== undefined) {
        L.push(`     独立证据数 ${z.baselineEff} → ${z.withoutEff}（独立证据数 ${z.nEffDelta > 0 ? '上升' : '下降'}：` +
          '少一个同源投票者会让 bloc 检不出来，方向不可直接解读）');
      }
    }
    L.push('');
  }

  if (result.redundant && result.redundant.length > 0) {
    L.push('── 可替代冗余投票者（推荐方案淘汰了它们） ───────────────────────');
    L.push('   注：这不等于「它们对结论没有贡献」——它们可能正是当前面板里决定多数票的票。');
    L.push('      它说明的是：换成另一个方案，可以达到同样的效果而不必用它们。');
    for (const r of result.redundant) {
      L.push(` ⚠ ${r.voter}（成本 ${r.cost.toFixed(2)}）`);
      L.push(`     原因      ${r.reasonDetail}`);
      L.push(`     等价替代  ${r.alternative.join(' + ')}（成本 ${r.alternativeCost.toFixed(2)}，同样达到 ${r.alternativeObjective}）`);
    }
    const droppedCost = result.redundant.reduce((s, r) => s + r.cost, 0);
    L.push(` 合计      淘汰 ${result.redundant.length} 个投票者（成本 ${droppedCost.toFixed(2)}）`);
    L.push('');
  }

  L.push('═'.repeat(W));
  return L.join('\n');
}

/**
 * 稳定性分析的文本报告。
 */
export function renderStability(result) {
  const L = [];
  const W = 74;
  L.push('═'.repeat(W));
  L.push(' quorum · 多种子稳定性自审');
  L.push('═'.repeat(W));
  L.push(` 综合评分    ${result.score.toFixed(3)}  ${result.level}`);
  L.push(` 判定        ${result.verdict}`);
  L.push(` 种子数      ${result.seeds}`);
  L.push('');

  L.push('── 分项评分（取短板，非平均） ───────────────────────────────────────');
  L.push(` bloc 成对一致率  ${result.components.blocAgreement.toFixed(3)}`);
  L.push(` 改判清单 Jaccard ${result.components.flipStability.toFixed(3)}`);
  L.push(` 独立证据稳定性   ${result.components.effStability.toFixed(3)}`);
  L.push(` 条目标签稳定性   ${result.components.labelStability.toFixed(3)}`);
  L.push(` 结论一致性       ${result.components.statusConsistency.toFixed(3)}`);
  L.push('');

  L.push('── 各种子运行 ───────────────────────────────────────────────────────');
  L.push(' 种子          状态    bloc 数  独立证据  改判数  改判条目');
  for (const r of result.runs) {
    L.push(` ${padStart(r.seed, 11)} ${pad(r.status, 7)} ${padStart(r.blocCount, 7)} ` +
      `${padStart(r.nEffIndependent, 9)} ${padStart(r.majorityFlips, 7)}  ${r.flipItems.join(', ') || '—'}`);
  }
  L.push('');

  L.push('── 最坏情况 ─────────────────────────────────────────────────────────');
  L.push(` 种子 ${result.worstCase.seed}：独立证据 ${result.worstCase.nEffIndependent} · bloc ${result.worstCase.blocCount} 个`);
  L.push(` 改判条目 ${result.worstCase.flipItems.length > 0 ? result.worstCase.flipItems.join(', ') : '无'}`);
  L.push('');

  if (result.labelDrift.count > 0) {
    L.push(` ⚠ ${result.labelDrift.count} 个条目的结论在种子之间漂移（${(result.labelDrift.ratio * 100).toFixed(1)}%）`);
    for (const d of result.labelDrift.items.slice(0, 10)) {
      L.push(`   ${d.item}: ${d.values.join(' / ')}`);
    }
    L.push('');
  }

  L.push('═'.repeat(W));
  return L.join('\n');
}

/**
 * 规则表文本（供 `quorum rules` 子命令）。
 */
export function renderRules() {
  const L = [];
  L.push('quorum 规则表');
  L.push('');
  const layers = [
    ['QE', '证据层（面板本身可不可信）'],
    ['QS', '结构层（面板里有几份独立证据）'],
    ['QA', '仲裁层（结论是什么）'],
  ];
  for (const [prefix, title] of layers) {
    L.push(title);
    for (const [code, r] of Object.entries(RULES)) {
      if (!code.startsWith(prefix)) continue;
      L.push(`  ${code}  ${r.level.padEnd(5)} ${r.title}`);
      L.push(`         ${r.desc}`);
    }
    L.push('');
  }
  return L.join('\n');
}

export { RULES };

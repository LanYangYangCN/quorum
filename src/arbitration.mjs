/**
 * arbitration.mjs — 仲裁核心：把「多数票」升级为「相关性感知的共识仲裁」
 *
 * 三层结论模型（沿用前几天的纪律）：
 *   证据层（QE*）  → 面板本身可不可信？不可信就整体弃权，不装作没事
 *   结构层（QS*）  → 面板里有几份**独立**证据？谁在决定结论？
 *   仲裁层（QA*）  → 结论是什么？多数票与修正结论是否一致？
 *
 * 仲裁流程：
 *   1. 枢轴分析 → 每个投票者的"决定性条目"剖面
 *   2. bloc 检出 → 候选（枢轴交集 / 同向异议）→ 完整连接聚类 → 随机化确认
 *   3. bloc 归一化 → 同 bloc 成员共享 1 票权重（1/size 分摊）
 *   4. 三方对照 → 多数票 vs DS 后验 vs bloc 修正票
 *   5. 判定 → 若不一致，明确指出"多数票会把结论带偏"
 *
 * ── 可识别性边界（必须诚实说明） ────────────────────────────────────
 *
 * 无金标时，**任何**统计方法都无法判定"哪一派是对的"。
 * 能判定的是：**结论只靠几份独立证据支撑**、**结论由哪个 bloc 决定**。
 * 要判定"哪个 bloc 是瞎的"，需要**金标锚点**（少量人工标注条目）——
 * 本工具支持 `--anchor`，锚点一旦给出，QA005 就能给出确定结论。
 *
 * 这条边界是方法论的一部分，不是缺陷。假装能判定是更糟的错误。
 */

import { buildPanel, panelStats, majorityVote, contestedItems, normalizeLabel } from './panel.mjs';
import { fitDawidSkene, voterReliability, posteriorLabels } from './dawidSkene.mjs';
import {
  agreementMatrix, findBlocs, effectiveSampleSize, blocWeights,
  pivotProfiles, decisionOf,
} from './correlation.mjs';
import { wilsonInterval, clamp } from './stats.mjs';

/** 规则表（单一事实来源，README 与代码自动对账） */
export const RULES = {
  QE001: { level: 'error', title: '条目数不足', desc: '条目少于 3 条，无法拟合潜在真值模型' },
  QE002: { level: 'error', title: '投票者数不足', desc: '投票者少于 2 个，无法区分真值与投票者偏差' },
  QE003: { level: 'error', title: '面板退化', desc: '所有投票者在所有条目上完全一致，无分歧可分析' },
  QE004: { level: 'warn', title: '单投票者独大', desc: '某个投票者在 10% 以上的条目上是唯一作答者，其票权被系统性放大' },
  QE005: { level: 'warn', title: '标签无方差', desc: '某个标签在面板中从未出现或恒定出现' },
  QE010: { level: 'info', title: '证据层通过', desc: '面板结构正常，可作为仲裁依据' },

  QS001: { level: 'warn', title: '检出冗余投票', desc: '独立证据单元数少于投票者数，多数票的置信度被高估' },
  QS002: { level: 'error', title: '检出同源投票集团', desc: '某个 bloc 在同一批条目上整体决定了面板结论，条目内置换检验显著' },
  QS003: { level: 'error', title: '独立单元不足', desc: '归一化后独立证据单元少于 2，无法形成可靠多数' },
  QS010: { level: 'info', title: '独立单元充足', desc: '每个投票者都是一份独立证据，多数票口径成立' },
  QS011: { level: 'warn', title: 'bloc 划分不稳定', desc: '不同随机种子下投票者的同 bloc 关系不一致，bloc 边界不唯一' },
  QS012: { level: 'warn', title: '独立证据数随种子波动', desc: '不同随机种子下独立证据单元数不一致，对外数字存在随机性' },
  QS013: { level: 'warn', title: '结论随种子漂移', desc: '不同随机种子下条目的修正结论不一致，结论是随机变量的样本' },

  QA001: { level: 'error', title: '多数票被相关性推翻', desc: 'bloc 归一化后结论与多数票不一致，多数票高估了置信度' },
  QA002: { level: 'error', title: '单一 bloc 垄断结论', desc: '某个条目的多数票胜出标签全部来自同一个 bloc，实际只有 1 份独立证据' },
  QA003: { level: 'warn', title: '投票冗余过高', desc: '投票者高度相关，有效样本量远低于投票者总数' },
  QA004: { level: 'warn', title: 'DS 后验与多数票分歧', desc: '潜在真值模型与多数票给出不同标签' },
  QA005: { level: 'error', title: '锚点判定多数票错误', desc: '金标锚点上，多数票准确率低于 bloc 归一化准确率' },
  QA010: { level: 'info', title: '仲裁一致', desc: '多数票、DS 后验与 bloc 修正结论一致' },
};

/**
 * 归一化金标锚点：把 { item: label } 规范成面板标签索引。
 */
function buildAnchor(anchor, panel) {
  if (!anchor || typeof anchor !== 'object') return null;
  const map = new Map();
  for (const [item, raw] of Object.entries(anchor)) {
    const idx = panel.itemIndex.get(item);
    if (idx === undefined) continue;
    const { key, empty } = normalizeLabel(raw);
    if (empty) continue;
    const li = panel.labelIndex.get(key);
    if (li === undefined) continue;
    map.set(idx, { item, labelIndex: li, label: panel.labels[li] });
  }
  if (map.size === 0) return null;
  return { map, size: map.size };
}

/**
 * 主入口：对面板做相关性感知仲裁。
 *
 * @param {Array|Object} input 面板数据（长表或宽表）
 * @param {object} [opts]
 * @param {number} [opts.minItems=3] 最少条目数
 * @param {number} [opts.restarts=5] DS 多起点重启次数
 * @param {number} [opts.seed=12345] DS 随机种子
 * @param {number} [opts.analysisSeed=987654321] 随机化检验种子
 * @param {number} [opts.alpha=0.05] 显著性水平
 * @param {number} [opts.minSharedItems=2] 共享异常条目数下限
 * @param {number} [opts.minSharedPivots=2] 候选关系的枢轴交集下限
 * @param {number} [opts.minSharedDissent=3] 候选关系的同向异议数下限
 * @param {number} [opts.permutations=2000] 随机化检验重复次数
 * @param {string[]} [opts.labels] 期望标签集合
 * @param {object} [opts.anchor] 金标锚点 { item: label }
 * @param {object} [opts.stability] 稳定性分析结果（由 analyzeStability 产出）。
 *   传入后会把 QS011/QS012/QS013 三条规则并入 issues。
 *   不传则**不做**稳定性判定 —— 不是默认稳定，而是没测过。
 */
export function arbitrate(input, opts = {}) {
  const minItems = opts.minItems ?? 3;
  const restarts = opts.restarts ?? 5;
  const seed = opts.seed ?? 12345;
  const analysisSeed = opts.analysisSeed ?? 987654321;
  const alpha = opts.alpha ?? 0.05;
  const minSharedItems = opts.minSharedItems ?? 2;
  const permutations = opts.permutations ?? 2000;

  const panel = buildPanel(input, { labels: opts.labels });
  const stats = panelStats(panel);
  const issues = [];

  // ── 证据层 ─────────────────────────────────────────────
  if (stats.itemCount < minItems) {
    issues.push({ code: 'QE001', ...RULES.QE001, detail: `条目数 ${stats.itemCount} < ${minItems}` });
  }
  if (stats.voterCount < 2) {
    issues.push({ code: 'QE002', ...RULES.QE002, detail: `投票者数 ${stats.voterCount} < 2` });
  }

  // 退化检测：所有投票者所有条目完全一致
  let allSame = true;
  for (let i = 0; i < panel.items.length && allSame; i++) {
    let first = -1;
    let seen = false;
    for (let v = 0; v < panel.voters.length; v++) {
      const l = panel.votes[i][v];
      if (l < 0) continue;
      if (!seen) { first = l; seen = true; }
      else if (l !== first) { allSame = false; break; }
    }
  }
  if (allSame && stats.itemCount > 0) {
    issues.push({ code: 'QE003', ...RULES.QE003, detail: '所有投票者给出完全一致的标签' });
  }

  // 单投票者独大 —— 度量「独占作答」，而不是绝对覆盖率。
  //
  // 覆盖率判据（answers/itemCount > 0.9）是错的：完整面板里每个投票者都覆盖 100%，
  // 于是**所有人**都被误报成"独大"。真正的问题不是"它答得多"，
  // 而是"在某些条目上它是**唯一**的信息源" —— 那一票的权重被系统性放大。
  const exclusiveCounts = panel.voters.map(() => 0);
  for (let i = 0; i < panel.items.length; i++) {
    let answered = 0;
    let sole = -1;
    for (let v = 0; v < panel.voters.length; v++) {
      if (panel.votes[i][v] >= 0) { answered++; sole = v; }
    }
    if (answered === 1) exclusiveCounts[sole]++;
  }
  if (panel.voters.length > 1 && panel.items.length > 0) {
    for (let v = 0; v < panel.voters.length; v++) {
      const share = exclusiveCounts[v] / panel.items.length;
      if (share >= 0.1) {
        issues.push({
          code: 'QE004', ...RULES.QE004,
          detail: `投票者 ${panel.voters[v]} 在 ${exclusiveCounts[v]} 个条目上是唯一作答者（占 ${(share * 100).toFixed(1)}%），其余投票者全部弃答`,
          voter: panel.voters[v],
          count: exclusiveCounts[v],
        });
      }
    }
  }

  // 标签无方差
  for (let y = 0; y < panel.labels.length; y++) {
    if (stats.perLabelCounts[y] === 0) {
      issues.push({
        code: 'QE005', ...RULES.QE005,
        detail: `标签 ${panel.labels[y]} 在面板中从未出现`,
        label: panel.labels[y],
      });
    }
  }

  const evidenceFatal = issues.some((i) => i.code === 'QE001' || i.code === 'QE002' || i.code === 'QE003');

  // ── 相关性与 bloc ───────────────────────────────────────
  const { matrix: kappaMatrix, pairs } = agreementMatrix(panel);
  const blocResult = findBlocs(panel, {
    alpha,
    minSharedItems,
    minSharedPivots: opts.minSharedPivots ?? 2,
    minSharedDissent: opts.minSharedDissent ?? 3,
    permutations,
    seed: analysisSeed,
  });
  const blocs = blocResult.blocs;
  const ess = effectiveSampleSize(panel, blocs, blocResult.coherence);
  const { weights, perBloc } = blocWeights(panel, blocs);

  // ── DS 拟合 ────────────────────────────────────────────
  const fit = fitDawidSkene(panel, { maxIter: opts.maxIter ?? 200, tol: opts.tol ?? 1e-8, restarts, seed, minItems });
  const reliability = voterReliability(fit, panel);
  const posterior = posteriorLabels(fit, panel);

  // ── 逐条目三方对照 ─────────────────────────────────────
  const relWeight = reliability.map((r) => r.effectiveWeight);
  const blocOfVoter = new Map();
  for (const b of blocs) for (const v of b.members) blocOfVoter.set(v, b.id);

  const items = [];
  let majorityFlips = 0;
  let dsDisagreements = 0;

  for (let i = 0; i < panel.items.length; i++) {
    const maj = majorityVote(panel, i);

    const normCounts = new Map();
    const relCounts = new Map();
    const labelBlocs = new Map();
    for (let v = 0; v < panel.voters.length; v++) {
      const l = panel.votes[i][v];
      if (l < 0) continue;
      normCounts.set(l, (normCounts.get(l) || 0) + weights[v]);
      relCounts.set(l, (relCounts.get(l) || 0) + relWeight[v]);
      const bid = blocOfVoter.get(v) ?? v;
      if (!labelBlocs.has(l)) labelBlocs.set(l, new Set());
      labelBlocs.get(l).add(bid);
    }

    const pick = (counts) => {
      if (counts.size === 0) return { label: null, labelIndex: -1, weight: 0, tied: false };
      const sorted = [...counts.entries()].sort((a, b) => (b[1] - a[1]) || (a[0] - b[0]));
      const top = sorted[0];
      const tied = sorted.length > 1 && Math.abs(sorted[1][1] - top[1]) < 1e-12;
      return {
        label: tied ? null : panel.labels[top[0]],
        labelIndex: tied ? -1 : top[0],
        weight: top[1],
        tied,
      };
    };

    const norm = pick(normCounts);
    const rel = pick(relCounts);
    const post = posterior[i];

    const supportBlocs = norm.labelIndex >= 0
      ? (labelBlocs.get(norm.labelIndex) || new Set()).size
      : 0;
    const totalBlocs = blocs.length;
    const wilson = wilsonInterval(supportBlocs, totalBlocs);

    const majorityLabel = maj.label;
    const dsLabel = post.label;
    const normLabel = norm.label;

    // 多数票口径下，胜出标签的票是否**全部**来自同一个 bloc。
    // 这才是「多数票是同源投票者堆出来的」在单条目上的直接证据。
    //
    // 注意不能用归一化口径来判断：归一化后每个 bloc 只算 1 票，
    // 单一 bloc 的权重 ≤ 1，永远赢不过任何对手 → 那个条件在数学上不可达。
    const majorityBlocIds = new Set();
    if (maj.labelIndex >= 0) {
      for (let v = 0; v < panel.voters.length; v++) {
        if (panel.votes[i][v] !== maj.labelIndex) continue;
        majorityBlocIds.add(blocOfVoter.get(v) ?? v);
      }
    }
    let majoritySingleBloc = false;
    if (majorityBlocIds.size === 1 && blocs.length > 1) {
      const bid = [...majorityBlocIds][0];
      const bloc = blocs.find((b) => b.id === bid);
      majoritySingleBloc = !!bloc && bloc.size > 1;
    }

    const majorityFlip = majorityLabel !== null && normLabel !== null && majorityLabel !== normLabel;
    const dsDiff = dsLabel !== null && majorityLabel !== null && dsLabel !== majorityLabel;

    if (majorityFlip) majorityFlips++;
    if (dsDiff) dsDisagreements++;

    items.push({
      itemIndex: i,
      item: panel.items[i],
      majority: {
        label: majorityLabel,
        labelIndex: maj.labelIndex,
        votes: maj.votes,
        share: maj.share,
        tied: maj.tied,
        counts: maj.counts,
      },
      normalized: {
        label: normLabel,
        labelIndex: norm.labelIndex,
        weight: norm.weight,
        tied: norm.tied,
        supportBlocs,
        totalBlocs,
        blocShare: totalBlocs > 0 ? supportBlocs / totalBlocs : 0,
        wilsonLow: wilson.low,
        wilsonHigh: wilson.high,
      },
      ds: {
        label: dsLabel,
        labelIndex: post.labelIndex,
        confidence: post.confidence,
        margin: post.margin,
        posterior: post.posterior,
      },
      reliability: { label: rel.label, weight: rel.weight, tied: rel.tied },
      flags: {
        majorityFlip,
        dsDiff,
        majoritySingleBloc,
        insufficientIndependence: totalBlocs < 2,
      },
    });
  }

  // ── 结构层判定 ─────────────────────────────────────────
  if (ess.nEffIndependent < stats.voterCount && stats.voterCount > 1) {
    issues.push({
      code: 'QS001', ...RULES.QS001,
      detail: `${stats.voterCount} 个投票者只提供 ${ess.nEffIndependent} 份独立证据（冗余度 ${(ess.redundancy * 100).toFixed(1)}%）`,
      count: ess.nEffIndependent,
    });
  }
  for (const b of blocResult.confirmed) {
    const ev = b.evidence;
    if (ev.decisiveCount >= minSharedItems) {
      issues.push({
        code: 'QS002', ...RULES.QS002,
        detail: `bloc [${b.memberNames.join(', ')}] 在 ${ev.decisiveCount} 个条目上整体决定了面板结论（${ev.decisiveItems.join(', ')}），条目内置换检验 p=${ev.pValue.toExponential(2)}`,
        count: ev.decisiveCount,
        bloc: b.memberNames,
        items: ev.decisiveItems,
      });
    }
  }
  if (ess.nEffIndependent < 2 && stats.itemCount > 0) {
    issues.push({
      code: 'QS003', ...RULES.QS003,
      detail: `归一化后独立单元 ${ess.nEffIndependent} 个 < 2`,
      count: ess.nEffIndependent,
    });
  }
  if (ess.nEffIndependent >= 2 && ess.nEffIndependent === stats.voterCount) {
    issues.push({ code: 'QS010', ...RULES.QS010, detail: `${stats.voterCount} 个投票者均为独立证据单元` });
  }

  // ── 稳定性并入（可选阶段） ─────────────────────────────────────
  //
  // 注意语义：**不传 stability 就是「没测过」，不是「测过且稳定」**。
  // 所以这里只在传了结果时才生成规则，不传时不产生 QS011/012/013。
  const stability = opts.stability ?? null;
  if (stability) {
    if (stability.components.blocAgreement < 1) {
      const unstable = stability.pairDetail.filter((p) => !p.unanimous);
      issues.push({
        code: 'QS011', ...RULES.QS011,
        detail: `${stability.seeds} 个种子下有 ${unstable.length} 对投票者的同 bloc 关系不稳定` +
          `（最低一致率 ${(Math.min(...unstable.map((p) => p.agreeRatio)) * 100).toFixed(0)}%）`,
        count: unstable.length,
      });
    }
    if (stability.nEff.range > 0) {
      issues.push({
        code: 'QS012', ...RULES.QS012,
        detail: `独立证据单元数在 ${stability.nEff.min}–${stability.nEff.max} 之间波动（极差 ${stability.nEff.range}）`,
        count: stability.nEff.range,
      });
    }
    if (stability.labelDrift.count > 0) {
      issues.push({
        code: 'QS013', ...RULES.QS013,
        detail: `${stability.labelDrift.count} 个条目的修正结论随种子漂移（${(stability.labelDrift.ratio * 100).toFixed(1)}%）`,
        count: stability.labelDrift.count,
      });
    }
  }

  // ── 仲裁层判定 ─────────────────────────────────────────
  const contested = contestedItems(panel);
  const totalFlips = majorityFlips;

  if (totalFlips > 0) {
    issues.push({
      code: 'QA001', ...RULES.QA001,
      detail: `${totalFlips}/${panel.items.length} 个条目上，bloc 归一化结论与多数票不一致`,
      count: totalFlips,
    });
  }
  const singleBlocItems = items.filter((it) => it.flags.majoritySingleBloc).length;
  if (singleBlocItems > 0) {
    issues.push({
      code: 'QA002', ...RULES.QA002,
      detail: `${singleBlocItems} 个条目的多数票胜出标签全部来自同一个 bloc，实际只有 1 份独立证据`,
      count: singleBlocItems,
    });
  }
  if (ess.rawVoters >= 3 && ess.redundancy > 0.5) {
    issues.push({
      code: 'QA003', ...RULES.QA003,
      detail: `冗余度 ${(ess.redundancy * 100).toFixed(1)}%，有效样本量 ${ess.nEff.toFixed(2)} / ${ess.rawVoters}`,
      count: ess.redundancy,
    });
  }
  if (dsDisagreements > 0 && totalFlips === 0) {
    issues.push({
      code: 'QA004', ...RULES.QA004,
      detail: `${dsDisagreements} 个条目上 DS 后验与多数票不一致`,
      count: dsDisagreements,
    });
  }

  // ── 金标锚点判定（解决可识别性边界） ───────────────────
  const anchor = buildAnchor(opts.anchor, panel);
  let anchorVerdict = null;
  if (anchor) {
    const perVoter = panel.voters.map(() => ({ correct: 0, answered: 0 }));
    const perBloc = blocs.map(() => ({ correct: 0, answered: 0 }));
    let majCorrect = 0;
    let normCorrect = 0;
    let dsCorrect = 0;
    let judged = 0;
    const detail = [];

    for (const [i, gold] of anchor.map) {
      const it = items[i];
      const majOk = it.majority.labelIndex === gold.labelIndex;
      const normOk = it.normalized.labelIndex === gold.labelIndex;
      const dsOk = it.ds.labelIndex === gold.labelIndex;
      if (majOk) majCorrect++;
      if (normOk) normCorrect++;
      if (dsOk) dsCorrect++;
      if (it.majority.labelIndex >= 0 && it.normalized.labelIndex >= 0) judged++;
      detail.push({
        item: gold.item,
        gold: gold.label,
        majority: it.majority.label,
        normalized: it.normalized.label,
        ds: it.ds.label,
        majorityCorrect: majOk,
        normalizedCorrect: normOk,
      });
      for (let v = 0; v < panel.voters.length; v++) {
        const l = panel.votes[i][v];
        if (l < 0) continue;
        perVoter[v].answered++;
        if (l === gold.labelIndex) perVoter[v].correct++;
      }
      for (const b of blocs) {
        const counts = new Map();
        for (const v of b.members) {
          const l = panel.votes[i][v];
          if (l < 0) continue;
          counts.set(l, (counts.get(l) || 0) + 1);
        }
        if (counts.size === 0) continue;
        const sorted = [...counts.entries()].sort((x, y) => (y[1] - x[1]) || (x[0] - y[0]));
        perBloc[b.id].answered++;
        if (sorted[0][0] === gold.labelIndex) perBloc[b.id].correct++;
      }
    }

    const n = anchor.size;
    anchorVerdict = {
      size: n,
      judged,
      majorityAccuracy: n > 0 ? majCorrect / n : 0,
      normalizedAccuracy: n > 0 ? normCorrect / n : 0,
      dsAccuracy: n > 0 ? dsCorrect / n : 0,
      majorityCorrect: majCorrect,
      normalizedCorrect: normCorrect,
      dsCorrect: dsCorrect,
      sufficient: n >= 5,
      perVoter: perVoter.map((p, v) => ({
        voter: panel.voters[v],
        correct: p.correct,
        answered: p.answered,
        accuracy: p.answered > 0 ? p.correct / p.answered : 0,
      })),
      perBloc: perBloc.map((p, i) => ({
        bloc: i,
        members: blocs[i].memberNames,
        correct: p.correct,
        answered: p.answered,
        accuracy: p.answered > 0 ? p.correct / p.answered : 0,
      })),
      detail,
    };

    if (anchorVerdict.sufficient) {
      if (anchorVerdict.normalizedAccuracy > anchorVerdict.majorityAccuracy) {
        issues.push({
          code: 'QA005', ...RULES.QA005,
          detail: `${n} 条金标锚点上：多数票准确率 ${(anchorVerdict.majorityAccuracy * 100).toFixed(1)}%，bloc 归一化准确率 ${(anchorVerdict.normalizedAccuracy * 100).toFixed(1)}%`,
          count: n,
        });
      }
    }
  }

  if (totalFlips === 0 && dsDisagreements === 0 && !issues.some((i) => i.code === 'QA005')) {
    issues.push({ code: 'QA010', ...RULES.QA010, detail: '多数票、DS 后验与 bloc 修正结论一致' });
  }

  const status = evidenceFatal ? 'untrusted'
    : (issues.some((i) => i.level === 'error') ? 'warn'
      : (issues.some((i) => i.level === 'warn') ? 'warn' : 'pass'));

  return {
    status,
    trustworthy: !evidenceFatal,
    panel: { items: panel.items, voters: panel.voters, labels: panel.labels },
    stats: {
      ...stats,
      contestedItems: contested.length,
      majorityFlips: totalFlips,
      dsDisagreements,
    },
    structure: {
      alpha,
      minSharedItems,
      permutations,
      globalPValue: blocResult.globalPValue,
      nullDistribution: blocResult.nullDistribution,
      profiles: blocResult.profiles.map((p) => ({
        voter: p.voter,
        pivotCount: p.pivotCount,
        pivotItems: p.pivotItems,
        carriedCount: p.carriedItems.length,
        dissentCount: p.dissentItems.length,
      })),
      coherence: blocResult.coherence.map((c) => ({
        v1: panel.voters[c.v1],
        v2: panel.voters[c.v2],
        shared: c.shared,
        jaccard: c.jaccard,
        sharedItems: c.sharedItems,
      })),
      blocs: blocs.map((b) => ({
        id: b.id,
        size: b.size,
        members: b.memberNames,
        weightPerMember: perBloc.find((p) => p.id === b.id)?.weightPerMember ?? 0,
        evidence: b.evidence ? {
          decisiveItems: b.evidence.decisiveItems,
          decisiveCount: b.evidence.decisiveCount,
          globalPValue: b.evidence.globalPValue,
          nullMedian: b.evidence.nullMedian,
          nullP95: b.evidence.nullP95,
          nullMax: b.evidence.nullMax,
          sharedBlindItems: b.evidence.sharedBlindItems,
          sharedBlindCount: b.evidence.sharedBlindCount,
          oppositionPValue: b.evidence.oppositionPValue,
          oppositionPValueExchangeable: b.evidence.oppositionPValueExchangeable,
          coDissentItems: b.evidence.coDissentItems,
          coDissentCount: b.evidence.coDissentCount,
          dissentPValue: b.evidence.dissentPValue,
          sharedAnomalies: b.evidence.sharedAnomalies,
          pValue: b.evidence.pValue,
        } : null,
      })),
      rejected: blocResult.rejected.map((r) => ({
        members: r.members,
        sharedAnomalies: r.sharedAnomalies,
        decisiveCount: r.decisiveCount,
        pValue: r.pValue,
        reason: r.reason,
      })),
    },
    agreement: {
      matrix: kappaMatrix,
      pairs: pairs.map((p) => ({
        v1: panel.voters[p.v1],
        v2: panel.voters[p.v2],
        n: p.n,
        observed: p.observed,
        expected: p.expected,
        kappa: p.kappa,
      })),
    },
    effective: {
      rawVoters: ess.rawVoters,
      blocCount: ess.blocCount,
      nEff: ess.nEff,
      nEffIndependent: ess.nEffIndependent,
      redundancy: ess.redundancy,
    },
    reliability: reliability.map((r) => ({
      voter: r.voter,
      accuracy: r.accuracy,
      answered: r.answered,
      effectiveWeight: r.effectiveWeight,
      normalizedPredEntropy: r.normalizedPredEntropy,
    })),
    fit: {
      converged: fit.converged,
      iterations: fit.iterations,
      logLikelihood: fit.logLikelihood,
      prior: fit.prior,
    },
    anchor: anchorVerdict,
    stability: stability ? {
      seeds: stability.seeds,
      score: stability.score,
      level: stability.level,
      verdict: stability.verdict,
      components: stability.components,
      nEff: stability.nEff,
      blocCount: stability.blocCount,
      labelDrift: {
        count: stability.labelDrift.count,
        ratio: stability.labelDrift.ratio,
      },
      worstCase: stability.worstCase,
    } : null,
    items,
    issues,
  };
}

/**
 * 对比多数票与修正结论，给出「结论会怎么变」的清单。
 */
export function diffSummary(result) {
  const rows = [];
  for (const it of result.items) {
    const maj = it.majority.label;
    const norm = it.normalized.label;
    if (maj === norm) continue;
    rows.push({
      item: it.item,
      majorityLabel: maj,
      majorityVotes: it.majority.votes,
      normalizedLabel: norm,
      normalizedWeight: it.normalized.weight,
      supportBlocs: it.normalized.supportBlocs,
      totalBlocs: it.normalized.totalBlocs,
      dsLabel: it.ds.label,
      dsConfidence: it.ds.confidence,
      reason: it.flags.majoritySingleBloc
        ? '胜出票全部来自同一个 bloc，实际只有 1 份独立证据'
        : '多数票由冗余投票者堆叠而成',
    });
  }
  return rows;
}

/**
 * 计算置信区间的"诚实化"对比：多数票口径 vs 独立性口径。
 */
export function confidenceComparison(result) {
  const n = result.items.length;
  if (n === 0) return null;
  let majWins = 0;
  let normWins = 0;
  let agree = 0;
  for (const it of result.items) {
    if (it.majority.label === it.normalized.label) agree++;
    if (it.majority.label) majWins++;
    if (it.normalized.label) normWins++;
  }
  const majShare = majWins / n;
  const normShare = normWins / n;
  return {
    items: n,
    agreement: agree,
    agreementRate: agree / n,
    majorityDecisiveRate: majShare,
    normalizedDecisiveRate: normShare,
    overstatement: majShare - normShare,
  };
}

export { buildPanel, panelStats, majorityVote, contestedItems };
export { fitDawidSkene, voterReliability, posteriorLabels };
export { agreementMatrix, findBlocs, effectiveSampleSize, blocWeights, pivotProfiles, decisionOf };

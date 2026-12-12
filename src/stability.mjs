/**
 * stability.mjs — 多种子稳定性分析：quorum 对自己的结论有多确定？
 *
 * ── 为什么工具要审自己 ────────────────────────────────────────────
 *
 * quorum 的仲裁流程里有两处随机性：
 *   1. Dawid-Skene 的 EM 拟合用**多起点重启**（restartSeed 决定初始化的随机性）
 *   2. bloc 的随机化确认检验用**置换种子**（analysisSeed 决定置换序列）
 *
 * 这意味着：**同一个面板，换个种子可能得到不同的 bloc 划分。**
 *
 * 这不是 bug，是统计方法的固有性质。但它带来一个必须回答的问题：
 * > 当我告诉用户「这个结论只靠 2 份独立证据支撑」时，
 * > 这个「2」在 20 个不同种子下稳不稳定？
 *
 * 如果结论随种子摇摆，那用户拿到的就不是一个结论，而是一个**随机变量**。
 * 更糟的情况是：用户只跑了一次，恰好拿到个稳定的好结果，
 * 拿去汇报"我们的面板很可靠"—— 而实际上换个种子就翻。
 *
 * 本模块把这件事变成可测量的：
 *   - 跑 N 次（每个种子一次）完整仲裁
 *   - 比较每次的 bloc 划分、改判清单、nEffIndependent、结论标签
 *   - 给出**稳定性评分**与**最坏情况**
 *
 * ── 稳定性指标怎么定义 ────────────────────────────────────────────
 *
 * 1. **bloc 划分稳定性**：用「成对同 bloc 一致率」
 *    （pairwise co-clustering agreement）。对每一对投票者，
 *    在所有种子里是否都归到同一个 bloc。全部一致 = 1.0。
 *    这个指标比"bloc 数量是否相同"严格得多 —— 数量相同但成员换了，
 *    在本指标下会失分。
 *
 * 2. **改判清单稳定性**：Jaccard 相似度的两两最小值。
 *    用最小值而不是平均值，因为**最坏情况**才是用户会踩到的坑。
 *
 * 3. **nEffIndependent 的极差**：max - min。
 *    独立证据数是最关键的对外数字，它抖动就意味着结论会抖。
 *
 * 4. **结论一致性**：所有种子下 status（pass/warn/untrusted）是否相同。
 *
 * 综合评分取各项的**最小值**（短板决定上限），而不是平均值 ——
 * 一个指标崩了，整体就不稳定。
 */

import { arbitrate } from './arbitration.mjs';
import { buildPanel } from './panel.mjs';

/**
 * @param {object|Array} input 面板数据
 * @param {object} [opts]
 * @param {number} [opts.seeds=8] 跑多少个种子
 * @param {number} [opts.baseSeed=1] 种子基数
 * @param {number} [opts.alpha=0.05]
 * @param {number} [opts.minSharedItems=2]
 * @param {number} [opts.permutations=800] 每次仲裁的置换次数（比默认少，因为要跑很多次）
 * @param {number} [opts.restarts=5]
 * @param {object} [opts.anchor] 金标锚点
 * @param {boolean} [opts.varySeed=true] 是否同时变化 DS 种子与检验种子
 */
export function analyzeStability(input, opts = {}) {
  const {
    seeds = 8,
    baseSeed = 1,
    alpha = 0.05,
    minSharedItems = 2,
    permutations = 800,
    restarts = 5,
    anchor,
    varySeed = true,
  } = opts;

  if (!Number.isInteger(seeds) || seeds < 2) {
    throw new RangeError(`seeds 必须是 ≥ 2 的整数，实际 ${seeds}`);
  }

  const panel = buildPanel(input, { labels: opts.labels });
  const runs = [];

  for (let i = 0; i < seeds; i++) {
    const seed = baseSeed + i * 7919;      // 大质数步长，避免种子间相关
    const analysisSeed = baseSeed * 104729 + i * 15485863;

    const r = arbitrate(panel, {
      alpha,
      minSharedItems,
      permutations,
      restarts,
      seed: varySeed ? seed : 12345,
      analysisSeed: varySeed ? analysisSeed : 987654321,
      anchor,
    });

    // 改判条目集合（多数票 ≠ 修正结论）
    const flips = new Set(
      r.items.filter((it) => it.flags.majorityFlip).map((it) => it.item),
    );

    // bloc 划分 → 成对同 bloc 矩阵
    const pairMap = new Map();
    for (const b of r.structure.blocs) {
      for (let x = 0; x < b.members.length; x++) {
        for (let y = x + 1; y < b.members.length; y++) {
          const key = [b.members[x], b.members[y]].sort().join('\x00');
          pairMap.set(key, true);
        }
      }
    }

    // 每个条目的结论标签（用于检测结论漂移）
    const labels = new Map(r.items.map((it) => [it.item, it.normalized.label]));

    runs.push({
      seed,
      analysisSeed,
      status: r.status,
      trustworthy: r.trustworthy,
      blocCount: r.structure.blocs.length,
      blocMembers: r.structure.blocs.map((b) => [...b.members].sort()),
      nEffIndependent: r.effective.nEffIndependent,
      nEff: r.effective.nEff,
      redundancy: r.effective.redundancy,
      majorityFlips: r.stats.majorityFlips,
      flipItems: [...flips].sort(),
      pairMap,
      labels,
      issueCodes: r.issues.map((i) => i.code).sort(),
    });
  }

  // ── 指标 1：bloc 成对同簇一致率 ────────────────────────────────
  const voterNames = [...panel.voters];
  const allPairs = [];
  for (let x = 0; x < voterNames.length; x++) {
    for (let y = x + 1; y < voterNames.length; y++) {
      allPairs.push([voterNames[x], voterNames[y]].sort().join('\x00'));
    }
  }
  let pairAgreement = 1;
  const pairDetail = [];
  for (const key of allPairs) {
    const votes = runs.map((r) => r.pairMap.has(key));
    const agreeRatio = votes.filter(Boolean).length / runs.length;
    // 一对投票者在**所有**种子下都同 bloc（或都不同 bloc）才算完全稳定
    const unanimous = votes.every(Boolean) || votes.every((v) => !v);
    pairDetail.push({ pair: key.split('\x00'), agreeRatio, unanimous });
    if (!unanimous) pairAgreement = Math.min(pairAgreement, agreeRatio);
  }
  // 只有一对投票者时无法谈 bloc 稳定性 → 视为不适用
  if (allPairs.length === 0) pairAgreement = 1;

  // ── 指标 2：改判清单 Jaccard 两两最小值 ────────────────────────
  let flipStability = 1;
  for (let i = 0; i < runs.length; i++) {
    for (let j = i + 1; j < runs.length; j++) {
      const a = new Set(runs[i].flipItems);
      const b = new Set(runs[j].flipItems);
      const inter = [...a].filter((x) => b.has(x)).length;
      const union = new Set([...a, ...b]).size;
      // 注意：这里不能把变量也叫 j —— 外层 for (let j = ...) 已经在同一
      // 块级作用域里声明了 j，内层 const j 会触发 TDZ（Cannot access
      // 'j' before initialization）。node --check 查不出这类错误。
      const jac = union === 0 ? 1 : inter / union;
      if (jac < flipStability) flipStability = jac;
    }
  }

  // ── 指标 3：nEffIndependent 极差 ───────────────────────────────
  const effValues = runs.map((r) => r.nEffIndependent);
  const effRange = Math.max(...effValues) - Math.min(...effValues);

  // ── 指标 4：结论一致性 ─────────────────────────────────────────
  const statuses = new Set(runs.map((r) => r.status));
  const statusConsistent = statuses.size === 1;

  // ── 指标 5：条目结论标签一致性 ─────────────────────────────────
  const items = [...panel.items];
  let labelDrift = 0;
  const driftedItems = [];
  for (const item of items) {
    const vals = new Set(runs.map((r) => r.labels.get(item)));
    if (vals.size > 1) {
      labelDrift++;
      driftedItems.push({ item, values: [...vals].sort() });
    }
  }
  const labelStability = items.length === 0 ? 1 : 1 - labelDrift / items.length;

  // ── 综合评分：取短板 ───────────────────────────────────────────
  // 归一化到 [0,1]：nEff 极差按投票者数归一
  const voterCount = Math.max(1, panel.voters.length);
  const effScore = 1 - Math.min(1, effRange / voterCount);
  const components = {
    blocAgreement: pairAgreement,
    flipStability,
    effStability: effScore,
    labelStability,
    statusConsistency: statusConsistent ? 1 : 0,
  };
  const score = Math.min(...Object.values(components));

  // 等级：经验阈值
  //   ≥0.95 稳健 · ≥0.8 可用但需注意 · <0.8 不稳定
  let level;
  let verdict;
  if (score >= 0.95) {
    level = 'stable';
    verdict = '结论在所有种子下高度一致，可以放心当作确定结论使用';
  } else if (score >= 0.8) {
    level = 'mostly-stable';
    verdict = '结论大体稳定，但存在少数种子下的分歧 —— 报告结论时建议标注种子';
  } else {
    level = 'unstable';
    verdict = '结论随随机种子显著变化 —— 当前数字是随机变量的一个样本，不能当作确定结论';
  }

  // 最坏情况：独立证据数最少的种子
  const worst = runs.reduce((a, b) => (b.nEffIndependent < a.nEffIndependent ? b : a));
  const best = runs.reduce((a, b) => (b.nEffIndependent > a.nEffIndependent ? b : a));

  return {
    seeds: runs.length,
    score,
    level,
    verdict,
    components,
    statusConsistent,
    statuses: [...statuses].sort(),
    nEff: {
      min: Math.min(...effValues),
      max: Math.max(...effValues),
      range: effRange,
      values: effValues,
    },
    blocCount: {
      min: Math.min(...runs.map((r) => r.blocCount)),
      max: Math.max(...runs.map((r) => r.blocCount)),
    },
    majorityFlips: {
      min: Math.min(...runs.map((r) => r.majorityFlips)),
      max: Math.max(...runs.map((r) => r.majorityFlips)),
    },
    labelDrift: {
      count: labelDrift,
      ratio: items.length === 0 ? 0 : labelDrift / items.length,
      items: driftedItems,
    },
    pairDetail,
    worstCase: {
      seed: worst.seed,
      nEffIndependent: worst.nEffIndependent,
      blocCount: worst.blocCount,
      flipItems: worst.flipItems,
    },
    bestCase: {
      seed: best.seed,
      nEffIndependent: best.nEffIndependent,
      blocCount: best.blocCount,
      flipItems: best.flipItems,
    },
    runs: runs.map((r) => ({
      seed: r.seed,
      analysisSeed: r.analysisSeed,
      status: r.status,
      blocCount: r.blocCount,
      blocMembers: r.blocMembers,
      nEffIndependent: r.nEffIndependent,
      nEff: r.nEff,
      redundancy: r.redundancy,
      majorityFlips: r.majorityFlips,
      flipItems: r.flipItems,
      issueCodes: r.issueCodes,
    })),
  };
}

#!/usr/bin/env node
/**
 * fwer-audit.mjs —— 族错误率（FWER）实测
 *
 * 背景：
 *   bloc 候选群是从**观测数据**里筛出来的（"枢轴看起来相关"才入选）。
 *   对每个候选单独做检验会同时踩两个坑：
 *     (a) 选择偏差：入选的候选本来就更相关，统计量偏大，p 值系统性偏小
 *     (b) 多重比较：同时检验 C 个候选，FWER ≈ 1−(1−α)^C
 *
 *   本项目用 max 统计量 + 子集枢转解决，声称"族错误率 ≤ α"。
 *   这个声称必须能被**独立面板上的端到端假阳性率**验证：
 *   面板里所有投票者真的互相独立 → 不该检出任何 bloc → 假阳性率应 ≤ α。
 *
 * 这个脚本同时测量两种口径：
 *   - 受控口径（当前实现）：max 统计量 + 子集枢转
 *   - 未受控口径（朴素做法）：每个候选各自用自己的零分布单独检验
 *   用来量化"不做 FWER 控制"到底差多少。
 *
 * 运行：node scripts/fwer-audit.mjs [trials] [permutations]
 */

import { arbitrate } from '../src/arbitration.mjs';
import { candidateClusters, decisiveRandomizationTest } from '../src/correlation.mjs';
import { buildPanel } from '../src/panel.mjs';
import { xorshift32 } from '../src/stats.mjs';

/**
 * 生成一个**独立**面板：每个投票者的错误模式互不相关。
 *
 * @param {number} seed
 * @param {number} items 条目数
 * @param {number} voters 投票者数
 * @param {boolean} homogeneous true=平衡边际（每条目两标签各半），false=异质边际
 */
function makeIndependentPanel(seed, items, voters, homogeneous) {
  const rng = xorshift32(seed);
  const rows = [];
  for (let i = 1; i <= items; i++) {
    const item = `it-${i}`;
    // 真实标签：平衡边际时交替，异质边际时按 1/3 概率
    const truth = homogeneous
      ? (i % 2 === 0 ? 'a' : 'b')
      : (rng() < 0.33 ? 'a' : 'b');
    for (let v = 0; v < voters; v++) {
      // 每个投票者独立地以固定概率犯错 —— 错误之间不相关
      const wrong = rng() < 0.15;
      const label = wrong ? (truth === 'a' ? 'b' : 'a') : truth;
      rows.push({ item, voter: `v${v}`, label });
    }
  }
  return rows;
}

/**
 * 朴素口径：每个候选各自用自己的零分布做单独检验，不做 FWER 控制。
 *
 * 这正是"不做选择偏差修正 + 不做多重比较修正"的做法：
 * 候选群仍然是从观测数据筛出来的（选择偏差仍在），
 * 但每个候选用**自己条件下的**零分布做检验，于是多个候选里
 * 只要有一个偶然显著就会被报成 bloc。
 */
function naiveConfirm(panel, opts) {
  // candidateClusters / decisiveRandomizationTest 都要求**已构建的 panel 对象**，
  // 不是原始记录行。构造一次复用。
  const built = buildPanel(panel);
  const candidates = candidateClusters(built, opts.minSharedPivots, opts.minSharedDissent);
  if (candidates.length === 0) return { confirmed: 0, candidates: 0 };
  let confirmed = 0;
  for (const members of candidates) {
    // decisiveRandomizationTest 用的是**观测候选条件下的**零分布
    // （不重跑候选生成）—— 这就是朴素做法。
    const t = decisiveRandomizationTest(built, members, {
      permutations: opts.permutations,
      seed: opts.seed,
    });
    if (t.k >= opts.minSharedItems && t.pValue < opts.alpha) confirmed++;
  }
  return { confirmed, candidates: candidates.length };
}

function audit(label, trials, permutations, homogeneous, voters) {
  let fwerControlled = 0;
  let fwerNaive = 0;

  for (let t = 0; t < trials; t++) {
    const panel = makeIndependentPanel(1000 + t * 7919, 20, voters, homogeneous);
    const opts = {
      alpha: 0.05,
      minSharedItems: 2,
      minSharedPivots: 2,
      minSharedDissent: 3,
      permutations,
      seed: 987654321,
    };

    // 受控口径（真实实现）：跑完整 arbitrate，看是否报 QS002
    const r = arbitrate(panel, { ...opts, restarts: 1 });
    if (r.issues.some((i) => i.code === 'QS002')) fwerControlled++;

    // 未受控口径（朴素）：每个候选各自单独检验
    const naive = naiveConfirm(panel, opts);
    if (naive.confirmed > 0) fwerNaive++;
  }

  const rate = (n) => (n / trials) * 100;
  console.log(
    ` ${label.padEnd(22)} 受控 ${rate(fwerControlled).toFixed(1).padStart(5)}%` +
    `   未受控 ${rate(fwerNaive).toFixed(1).padStart(5)}%` +
    `   (α=5%, ${trials} 次试验)`,
  );
  return { controlled: fwerControlled / trials, naive: fwerNaive / trials };
}

const trials = Number(process.argv[2] || 120);
const permutations = Number(process.argv[3] || 500);

console.log('quorum · 族错误率（FWER）端到端实测');
console.log('面板：独立投票者（真值上不该检出任何 bloc）');
console.log('');
console.log(' 场景                    受控口径        未受控口径');
console.log(' ─────────────────────────────────────────────────────');

const hetero = audit('异质边际 5 投票者', trials, permutations, false, 5);
const homo = audit('平衡边际 5 投票者', trials, permutations, true, 5);
const many = audit('异质边际 8 投票者', trials, permutations, false, 8);

console.log('');
console.log(' 结论：');
console.log(`   受控口径在所有场景下假阳性率 ≤ α(5%)：` +
  [hetero, homo, many].every((r) => r.controlled <= 0.05) ? '✓ 通过' : '✗ 未通过');
console.log(`   未受控口径在异质边际下假阳性率 ${(hetero.naive * 100).toFixed(1)}%，` +
  `为名义水平的 ${(hetero.naive / 0.05).toFixed(1)} 倍`);

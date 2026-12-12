/**
 * dawidSkene.mjs — Dawid-Skene EM 的纯叶子实现（多类，无金标）
 *
 * 模型（无监督，无 ground truth）：
 *   - 每个条目 i 有隐含真值 z_i ∈ {0..K-1}
 *   - 投票者 v 对真值 z 给出标签 y，概率为混淆矩阵 θ_v[y][z]
 *   - 先验 π[z]
 *
 * E 步：用当前参数算每个条目的后验 p(z_i | votes)
 * M 步：用后验重估 π 与 θ
 * 迭代至对数似然收敛。
 *
 * 关键：这是「latent truth estimation」，**不需要金标**。
 * 与多数票的根本差别 —— 多数票假设每个投票者等权且互不相关；
 * DS 会学出每个投票者的可靠度，让"乱标的"投票者自动权重趋近 0。
 *
 * 本模块不 import 任何其它内部模块（只用 stats.mjs 的数值函数）。
 */

import { logSumExp, clamp } from './stats.mjs';

/**
 * 初始化混淆矩阵。做法：按投票者已有的标签分布做一个平滑的起点。
 * 用确定性的伪随机（基于 voter 索引），保证可复现。
 *
 * 布局约定：confusion[v][z][y] = P(投票者 v 给出标签 y | 真值为 z)
 */
function initConfusion(panel, rng) {
  const K = panel.labels.length;
  const V = panel.voters.length;
  const confusion = [];
  for (let v = 0; v < V; v++) {
    // 初始：每个真值下每个标签概率 1/K，再扰动对角线打破对称
    const m = [];
    for (let z = 0; z < K; z++) {
      const row = [];
      for (let y = 0; y < K; y++) row.push(1 / K);
      row[z] += 0.5 + rng() * 0.5;
      normalizeRow(row);
      m.push(row);
    }
    confusion.push(m);
  }
  return confusion;
}

/**
 * 归一化一行（真值固定时，各标签概率之和为 1）。
 */
function normalizeRow(row) {
  const K = row.length;
  let sum = 0;
  for (let y = 0; y < K; y++) sum += row[y];
  if (sum <= 0) {
    for (let y = 0; y < K; y++) row[y] = 1 / K;
  } else {
    for (let y = 0; y < K; y++) row[y] /= sum;
  }
}

/**
 * 计算条目的后验（E 步）。
 * @returns {{post: number[][], logLik: number}} post[i][z]
 */
function eStep(panel, prior, confusion) {
  const K = panel.labels.length;
  const post = [];
  let logLik = 0;
  for (let i = 0; i < panel.items.length; i++) {
    const row = panel.votes[i];
    const logp = new Array(K);
    for (let z = 0; z < K; z++) {
      let lp = Math.log(Math.max(prior[z], 1e-300));
      let any = false;
      for (let v = 0; v < row.length; v++) {
        const y = row[v];
        if (y < 0) continue;
        any = true;
        lp += Math.log(Math.max(confusion[v][z][y], 1e-300));
      }
      if (!any) lp = 0; // 无投票的条目 → 先验
      logp[z] = lp;
    }
    const lse = logSumExp(logp);
    logLik += lse;
    const p = new Array(K);
    for (let z = 0; z < K; z++) p[z] = Math.exp(logp[z] - lse);
    post.push(p);
  }
  return { post, logLik };
}

/**
 * 重估参数（M 步）。
 */
function mStep(panel, post) {
  const K = panel.labels.length;
  const V = panel.voters.length;
  const N = panel.items.length;

  // 先验
  const prior = new Array(K).fill(0);
  for (let i = 0; i < N; i++) for (let z = 0; z < K; z++) prior[z] += post[i][z];
  let psum = 0;
  for (let z = 0; z < K; z++) psum += prior[z];
  if (psum > 0) for (let z = 0; z < K; z++) prior[z] /= psum;
  else for (let z = 0; z < K; z++) prior[z] = 1 / K;

  // 混淆矩阵：confusion[v][z][y] = P(voter v 给 y | 真值 z)
  const confusion = [];
  for (let v = 0; v < V; v++) {
    const m = [];
    for (let z = 0; z < K; z++) {
      const row = new Array(K).fill(0);
      for (let i = 0; i < N; i++) {
        const y = panel.votes[i][v];
        if (y < 0) continue;
        row[y] += post[i][z];
      }
      normalizeRow(row);
      m.push(row);
    }
    confusion.push(m);
  }
  return { prior, confusion };
}

/** 确定性伪随机（xorshift32），保证同一输入永远得到同一结果 */
function makeRng(seed) {
  let s = (seed >>> 0) || 0x9e3779b9;
  return function rng() {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

/**
 * 拟合 Dawid-Skene。
 *
 * @param {object} panel
 * @param {object} [opts]
 * @param {number} [opts.maxIter=200]
 * @param {number} [opts.tol=1e-8] 对数似然收敛阈值
 * @param {number} [opts.restarts=5] 多起点重启次数（避免局部最优）
 * @param {number} [opts.seed=12345]
 * @param {number} [opts.minItems=3] 少于此条目数直接判定不可用
 */
export function fitDawidSkene(panel, opts = {}) {
  const maxIter = opts.maxIter ?? 200;
  const tol = opts.tol ?? 1e-8;
  const restarts = opts.restarts ?? 5;
  const seed = opts.seed ?? 12345;
  const minItems = opts.minItems ?? 3;

  const K = panel.labels.length;
  const V = panel.voters.length;

  if (panel.items.length < minItems) {
    return {
      ok: false,
      reason: `条目数 ${panel.items.length} < ${minItems}，无法估计模型`,
      converged: false,
      iterations: 0,
      logLikelihood: Number.NaN,
      prior: new Array(K).fill(1 / K),
      confusion: panel.voters.map(() => {
        const m = [];
        for (let z = 0; z < K; z++) m.push(new Array(K).fill(1 / K));
        return m;
      }),
      posteriors: panel.items.map(() => new Array(K).fill(1 / K)),
    };
  }
  if (V < 2) {
    return {
      ok: false,
      reason: `投票者数 ${V} < 2，无法区分真值与投票者偏差`,
      converged: false,
      iterations: 0,
      logLikelihood: Number.NaN,
      prior: new Array(K).fill(1 / K),
      confusion: panel.voters.map(() => {
        const m = [];
        for (let z = 0; z < K; z++) m.push(new Array(K).fill(1 / K));
        return m;
      }),
      posteriors: panel.items.map(() => new Array(K).fill(1 / K)),
    };
  }

  let best = null;
  for (let r = 0; r < Math.max(1, restarts); r++) {
    const rng = makeRng(seed + r * 7919);
    let prior = new Array(K).fill(1 / K);
    let confusion = initConfusion(panel, rng);
    let prevLL = Number.NEGATIVE_INFINITY;
    let post = null;
    let iterations = 0;
    let converged = false;

    for (let it = 0; it < maxIter; it++) {
      const e = eStep(panel, prior, confusion);
      post = e.post;
      iterations = it + 1;
      const ll = e.logLik;
      if (Number.isFinite(prevLL) && Math.abs(ll - prevLL) < tol * Math.max(1, Math.abs(prevLL))) {
        converged = true;
        prevLL = ll;
        break;
      }
      prevLL = ll;
      const m = mStep(panel, post);
      prior = m.prior;
      confusion = m.confusion;
    }

    const ll = Number.isFinite(prevLL) ? prevLL : Number.NEGATIVE_INFINITY;
    if (!best || ll > best.logLikelihood) {
      best = { logLikelihood: ll, prior, confusion, post, iterations, converged };
    }
  }

  // 用最优参数再跑一次 E 步，保证 posterior 与 confusion 一致
  const finalE = eStep(panel, best.prior, best.confusion);

  return {
    ok: true,
    reason: null,
    converged: best.converged,
    iterations: best.iterations,
    logLikelihood: finalE.logLik,
    prior: best.prior,
    confusion: best.confusion,
    posteriors: finalE.post,
  };
}

/**
 * 从拟合结果里抽取每个投票者的「可靠度」。
 *
 * 对二分类（K=2）：acc_v = θ_v[1][1]（把 z=1 说成 1 的概率）
 * 对多分类：acc_v = Σ_z π[z] · θ_v[z][z]  （在先验下的期望正确率）
 *
 * 返回按可靠度降序排列。
 */
export function voterReliability(fit, panel) {
  const K = panel.labels.length;
  const V = panel.voters.length;
  const out = [];
  for (let v = 0; v < V; v++) {
    let acc;
    if (K === 2) {
      acc = fit.confusion[v][1][1];
    } else {
      let s = 0;
      for (let z = 0; z < K; z++) s += fit.prior[z] * fit.confusion[v][z][z];
      acc = s;
    }
    // 困惑度：真值分布熵 vs 预测分布熵的差（归一化）
    let predEntropy = 0;
    const marginal = new Array(K).fill(0);
    let answered = 0;
    for (let i = 0; i < panel.items.length; i++) {
      const y = panel.votes[i][v];
      if (y < 0) continue;
      marginal[y]++;
      answered++;
    }
    for (let y = 0; y < K; y++) {
      const p = answered > 0 ? marginal[y] / answered : 1 / K;
      if (p > 0) predEntropy -= p * Math.log(p);
    }
    const maxEntropy = Math.log(K);
    const normalizedPredEntropy = maxEntropy > 0 ? predEntropy / maxEntropy : 0;

    out.push({
      voter: panel.voters[v],
      voterIndex: v,
      accuracy: clamp(acc, 0, 1),
      answered,
      marginal,
      normalizedPredEntropy,
      // 有效参与度：可靠度 × 参与度
      effectiveWeight: clamp(acc, 0, 1) * (answered / Math.max(1, panel.items.length)),
    });
  }
  out.sort((a, b) => (b.effectiveWeight - a.effectiveWeight) || (a.voterIndex - b.voterIndex));
  return out;
}

/**
 * 用后验做最终仲裁：每个条目取后验最大的标签。
 */
export function posteriorLabels(fit, panel) {
  const out = [];
  for (let i = 0; i < panel.items.length; i++) {
    const p = fit.posteriors[i] || [];
    let best = -1;
    let bestP = -1;
    let second = -1;
    let secondP = -1;
    for (let z = 0; z < p.length; z++) {
      if (p[z] > bestP) {
        secondP = bestP; second = best;
        bestP = p[z]; best = z;
      } else if (p[z] > secondP) {
        secondP = p[z]; second = z;
      }
    }
    out.push({
      itemIndex: i,
      item: panel.items[i],
      labelIndex: best,
      label: best >= 0 ? panel.labels[best] : null,
      confidence: bestP,
      margin: bestP - (secondP > 0 ? secondP : 0),
      posterior: p.slice(),
    });
  }
  return out;
}

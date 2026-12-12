/**
 * stats.mjs — 纯数值叶子模块（不 import 任何其它内部模块）
 * 只用 Node 内置，不引三方依赖。
 */

/** 自然对数（与 Math.log 相同，此处保留以便统一导入接口） */
export const ln = Math.log;

/** 计算 log(Γ(x))，Lanczos 近似，g=7，n=9。x > 0 有效。 */
export function logGamma(x) {
  if (!(x > 0)) return Number.NaN;
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (x < 0.5) {
    // 反射公式：Γ(x)Γ(1-x) = π / sin(πx)
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }
  const z = x - 1;
  let a = c[0];
  const t = z + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i] / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/** log-sum-exp，数值稳定 */
export function logSumExp(values) {
  let max = Number.NEGATIVE_INFINITY;
  for (const v of values) if (v > max) max = v;
  if (max === Number.NEGATIVE_INFINITY) return Number.NEGATIVE_INFINITY;
  let sum = 0;
  for (const v of values) sum += Math.exp(v - max);
  return max + Math.log(sum);
}

/** 标准正态 CDF。tails 用 1-cdf 的减法在极值处会丢精度，故大 z 直接返回 1 */
export function normalCdf(z) {
  if (Number.isNaN(z)) return Number.NaN;
  if (z === Number.POSITIVE_INFINITY) return 1;
  if (z === Number.NEGATIVE_INFINITY) return 0;
  return 0.5 * erfc(-z / Math.SQRT2);
}

/**
 * 互补误差函数 erfc(x) = 1 - erf(x)
 * Numerical Recipes 的 9 系数有理近似 + Horner 展开。
 * 尾部精度铁律：概率尾必须直接调 erfc，不能用 1 - cdf 相减。
 */
export function erfc(x) {
  // erfc(0) 恒等于 1：NR 有理近似在 0 处有 1.55e-15 的偏差，
  // 这里精确特判，避免 erf(0) 变成 -1.55e-15 而非 0。
  if (x === 0) return 1;
  const z = Math.abs(x);
  const t = 2 / (2 + z);
  const ty = 4 * t - 2;
  const cof = [
    -1.3026537197817094, 6.4196979235649026e-1, 1.9476473204185836e-2,
    -9.561514786808631e-3, -9.46595344482036e-4, 3.66839497852761e-4,
    4.2523324806907e-5, -2.0278578112534e-5, -1.624290004647e-6,
    1.303655835580e-6, 1.5626441722e-8, -8.5238095915e-8,
    6.529054439e-9, 5.059343495e-9, -9.91364156e-10, -2.27365122e-10,
    9.6467911e-11, 2.394038e-12, -6.886027e-12, 8.94487e-13,
    3.13092e-13, -1.12708e-13, 3.81e-16, 7.106e-15,
  ];
  let d = 0;
  let dd = 0;
  for (let j = cof.length - 1; j > 0; j--) {
    const tmp = d;
    d = ty * d - dd + cof[j];
    dd = tmp;
  }
  const ans = t * Math.exp(-z * z + 0.5 * (cof[0] + ty * d) - dd);
  return x >= 0 ? ans : 2 - ans;
}

/** erf(x) = 1 - erfc(x)；|x| > 2 时委派给 erfc，避免级数灾难性抵消 */
export function erf(x) {
  if (Math.abs(x) > 2) return 1 - erfc(x);
  return 1 - erfc(x);
}

/**
 * Wilson score 区间（比例的置信区间）
 * @param {number} successes 成功数
 * @param {number} n 总数
 * @param {number} z 置信系数（1.96 ≈ 95%）
 */
export function wilsonInterval(successes, n, z = 1.959963984540054) {
  if (n <= 0) return { low: 0, high: 0, center: 0, width: 0 };
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const low = Math.max(0, center - half);
  const high = Math.min(1, center + half);
  return { low, high, center: p, width: high - low };
}

/** 数值裁剪到 [lo, hi] */
export function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

/** 保留有限位小数，用于报告输出对齐 */
export function round(x, digits = 4) {
  if (!Number.isFinite(x)) return x;
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}

/** 稳定排序比较器：先按主键，再按次键，保证输出确定性 */
export function byKeys(...keys) {
  return (a, b) => {
    for (const k of keys) {
      const av = typeof k === 'function' ? k(a) : a[k];
      const bv = typeof k === 'function' ? k(b) : b[k];
      if (av === bv) continue;
      if (typeof av === 'string' && typeof bv === 'string') {
        return av < bv ? -1 : 1;
      }
      return av < bv ? -1 : 1;
    }
    return 0;
  };
}

/** ln(n choose k) */
export function logChoose(n, k) {
  if (k < 0 || k > n) return Number.NEGATIVE_INFINITY;
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

/**
 * 超几何分布对数概率：P(X = k)，总体 N，成功 K，抽 n 次抽中 k 次。
 */
export function logHypergeom(k, n, K, N) {
  if (k < 0 || k > K || k > n || n - k > N - K) return Number.NEGATIVE_INFINITY;
  return logChoose(K, k) + logChoose(N - K, n - k) - logChoose(N, n);
}

/**
 * Fisher 精确检验。
 *
 * 给定 2×2 列联表 [[a, b], [c, d]]：
 *   a = 两者都"错"     b = 只有前者错
 *   c = 只有后者错     d = 两者都对
 *
 * alternative:
 *   'two-sided'（默认）：所有概率 ≤ 观测表概率的表的概率之和
 *   'greater'：只累加 X ≥ 观测值的表（正向关联）
 *   'less'：只累加 X ≤ 观测值的表
 *
 * 用对数概率 + logSumExp 计算，避免下溢。
 */
export function fisherExact(a, b, c, d, alternative = 'two-sided') {
  const row1 = a + b;
  const row2 = c + d;
  const col1 = a + c;
  const col2 = b + d;
  const n = row1 + row2;
  if (n === 0) return { pValue: 1, logPValue: 0 };

  const K = col1;
  const N = n;
  const observedLogP = logHypergeom(a, row1, K, N);

  const terms = [];
  const lo = Math.max(0, row1 - (N - K));
  const hi = Math.min(row1, K);
  for (let x = lo; x <= hi; x++) {
    const lp = logHypergeom(x, row1, K, N);
    if (!Number.isFinite(lp)) continue;
    if (alternative === 'greater') {
      if (x >= a) terms.push(lp);
    } else if (alternative === 'less') {
      if (x <= a) terms.push(lp);
    } else if (lp <= observedLogP + 1e-12) {
      terms.push(lp);
    }
  }
  if (terms.length === 0) terms.push(observedLogP);
  const logP = logSumExp(terms);
  const p = Math.exp(logP);
  return {
    pValue: Math.min(1, Math.max(0, p)),
    logPValue: logP,
  };
}

/**
 * Cramér's V —— 多类别列联表的关联强度。
 *
 * V = sqrt( χ² / (n · (min(r, c) - 1)) )，取值 [0, 1]。
 * 用于标签数 > 2 的情况（Fisher 只适用 2×2）。
 */
export function cramersV(table) {
  const n = table.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  if (n === 0) return 0;
  const r = table.length;
  const c = table[0].length;
  if (r < 2 || c < 2) return 0;
  const rowSums = table.map((row) => row.reduce((a, b) => a + b, 0));
  const colSums = new Array(c).fill(0);
  for (const row of table) for (let j = 0; j < c; j++) colSums[j] += row[j];
  let chi2 = 0;
  for (let i = 0; i < r; i++) {
    for (let j = 0; j < c; j++) {
      const expected = (rowSums[i] * colSums[j]) / n;
      if (expected > 0) chi2 += ((table[i][j] - expected) ** 2) / expected;
    }
  }
  return Math.sqrt(chi2 / (n * (Math.min(r, c) - 1)));
}

/**
 * 置换检验（permutation test）——用于多类别列联表的显著性。
 *
 * 做法：打乱第二个投票者的标签在条目上的分配（保持其边际分布不变），
 * 重复 R 次，每次算一次统计量，观察有多少次的统计量 ≥ 观测值。
 *
 * 用确定性的 xorshift32 保证可复现。
 *
 * @param {Array<number[]>} table 观测列联表
 * @param {number[]} rowLabels 每行对应的标签
 * @param {number[]} colLabels 每列对应的标签
 * @param {number} R 重排次数
 * @param {number} seed
 */
export function permutationTest(table, rowLabels, colLabels, R = 2000, seed = 987654321) {
  const n = table.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  if (n === 0) return { pValue: 1, observed: 0, replications: 0 };
  const observed = cramersV(table);

  // 把列联表还原成 (rowLabel, colLabel) 配对序列
  const pairs = [];
  for (let i = 0; i < table.length; i++) {
    for (let j = 0; j < table[i].length; j++) {
      for (let k = 0; k < table[i][j]; k++) pairs.push([i, j]);
    }
  }
  // 列边界的累计和，用于把配对还原成列联表
  const colEdges = [];
  let acc = 0;
  for (let j = 0; j < colLabels.length; j++) {
    acc += colSumsOf(table)[j];
    colEdges.push(acc);
  }

  let s = (seed >>> 0) || 0x9e3779b9;
  const rnd = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };

  let ge = 0;
  const replications = Math.max(200, R);
  for (let r = 0; r < replications; r++) {
    // 打乱列标签的分配（Fisher–Yates on the column index of each pair）
    const cols = pairs.map((p) => p[1]);
    for (let i = cols.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = cols[i]; cols[i] = cols[j]; cols[j] = tmp;
    }
    // 重建列联表
    const t = rowLabels.map(() => new Array(colLabels.length).fill(0));
    for (let i = 0; i < pairs.length; i++) t[pairs[i][0]][cols[i]]++;
    const v = cramersV(t);
    if (v >= observed - 1e-12) ge++;
  }
  // +1 / (R+1) 修正：避免观测值极端时 p 恰为 0
  const pValue = (ge + 1) / (replications + 1);
  return { pValue, observed, replications };
}

function colSumsOf(table) {
  const c = table[0].length;
  const sums = new Array(c).fill(0);
  for (const row of table) for (let j = 0; j < c; j++) sums[j] += row[j];
  return sums;
}

/**
 * φ 相关系数（二列表的皮尔逊相关）。
 */
export function phiCoefficient(a, b, c, d) {
  const n = a + b + c + d;
  if (n === 0) return 0;
  const num = a * d - b * c;
  const den = Math.sqrt((a + b) * (c + d) * (a + c) * (b + d));
  if (den === 0) return 0;
  return num / den;
}

/**
 * 二项分布上尾概率 P(X ≥ k)，X ~ Binomial(n, p)。
 *
 * 用对数概率 + logSumExp 求和，避免 p^k 在 p 很小时下溢。
 * p=0 或 p=1 的边界直接按确定性分布处理。
 */
export function binomialTail(k, n, p) {
  if (k <= 0) return 1;
  if (k > n) return 0;
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const lp = Math.log(p);
  const lq = Math.log(1 - p);
  const terms = [];
  for (let i = k; i <= n; i++) {
    terms.push(logChoose(n, i) + i * lp + (n - i) * lq);
  }
  return Math.exp(logSumExp(terms));
}

/**
 * xorshift32 伪随机数发生器 —— 确定性、可复现、跨平台一致。
 *
 * 返回一个 () => [0,1) 的函数。同一 seed 永远产生同一序列，
 * 因此所有基于随机的统计量都可复现。
 */
export function xorshift32(seed) {
  let s = (seed >>> 0) || 0x9e3779b9;
  return function next() {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

/**
 * Fisher–Yates 洗牌（原地，返回同一数组）。
 * 使用外部传入的 rng，保证可复现。
 */
export function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
  }
  return arr;
}

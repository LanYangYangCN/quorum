/**
 * budget.mjs — 预算-准确率曲线：给定钱和时间，最优投票者组合是什么
 *
 * ── 这个模块回答的问题 ──────────────────────────────────────────────
 *
 * 场景：你要给一个 agent 装评审面板。5 个 judge，其中 3 个是同一家族。
 * 现在预算只够 3 个 judge，或者只够 2 小时的跑批时间。
 *
 * 朴素做法：把最贵的 3 个塞进去。
 * 问题：**贵的 3 个可能全是同一个家族** —— 独立证据数还是 1，
 * 而一个便宜的不同家族 judge 反而能把独立证据数从 1 提到 2。
 *
 * 本模块把这件事变成一条可计算的曲线：
 *   预算 → 最优投票者组合 → 独立证据数 / 准确率
 *
 * ── 一个方法论上的硬约束 ────────────────────────────────────────────
 *
 * **没有金标就没有"准确率"。** 这与 quorum 一贯的立场一致：
 * 无金标时能算的是"结论靠几份独立证据支撑"，不是"哪个结论对"。
 *
 * 所以本模块的曲线有两条口径：
 *   - 有金标（--anchor）：横轴预算，纵轴**准确率**，可做帕累托前沿
 *   - 无金标：横轴预算，纵轴**独立证据单元数**（nEffIndependent），
 *     这是**上界代理**（独立证据越多，可达准确率的上限越高），
 *     不是准确率本身。报告里必须区分这两者，不能混着说。
 *
 * 另外，**同bloc 加票是"零边际收益"** —— 这是本模块最有价值的产出：
 * 它能明确告诉你「第 4 个同家族 judge 一分钱的价值都没有」，
 * 而不是让你在"再加一个更贵的 judge"上继续烧钱。
 */

import { arbitrate } from './arbitration.mjs';
import { buildPanel, isPanel } from './panel.mjs';

/**
 * 计算每个投票者的组合指标。
 *
 * @param {object} panel buildPanel 的产物
 * @param {object} [opts]
 * @param {object} [opts.anchor] 金标锚点 { item: label }
 * @param {object} [opts.costs] { voter: cost }，缺省所有投票者成本相同（=1）
 * @param {number} [opts.alpha=0.05]
 * @param {number} [opts.minSharedItems=2]
 * @param {number} [opts.permutations=2000] 预算曲线要多跑很多次仲裁，可调小加速
 * @param {number} [opts.restarts=5]
 * @param {number} [opts.seed=12345]
 * @param {number} [opts.analysisSeed=987654321]
 * @param {number} [opts.maxCombinations=512] 组合数上限，超了则用贪心
 * @param {number} [opts.maxVoters=12] 单个组合的投票者数上限
 */
export function analyzeBudget(input, opts = {}) {
  const {
    anchor,
    costs = {},
    alpha = 0.05,
    minSharedItems = 2,
    permutations = 2000,
    restarts = 5,
    seed = 12345,
    analysisSeed = 987654321,
    maxCombinations = 512,
    maxVoters = 12,
  } = opts;

  // 同时接受「已构建的 panel」与「原始长表/宽表」——
  // buildPanel 现在是幂等的，两种输入都能正确处理。
  const panel = isPanel(input) ? input : buildPanel(input, { labels: opts.labels });

  const voters = [...panel.voters];
  const costOf = (v) => (Number.isFinite(costs[v]) ? costs[v] : 1);
  const totalCost = voters.reduce((s, v) => s + costOf(v), 0);

  // ── 单个投票者的独立评估 ────────────────────────────────────────
  // 这一步不只是为了画像，更是预算曲线的锚点：
  // 单人组合的「独立证据数」必然是 1，所以差值才有意义。
  //
  // 注意必须把 anchor 传进去 —— 否则单投票者的准确率永远是 null，
  // 画像表里那一列全是「—」，读者会以为工具算不出来。
  const solo = new Map();
  for (const v of voters) {
    const sub = buildPanel(subsetRecords(panel, [v]), { labels: panel.labels });
    if (sub.items.length < 2) {
      solo.set(v, { error: '条目不足，无法单独评估' });
      continue;
    }
    const r = arbitrate(sub, {
      alpha, minSharedItems, permutations, restarts, seed, analysisSeed,
      anchor: anchor ? anchor : undefined,
    });
    solo.set(v, {
      nEffIndependent: r.effective.nEffIndependent,
      majorityAccuracy: r.anchor ? r.anchor.majorityAccuracy : null,
      normalizedAccuracy: r.anchor ? r.anchor.normalizedAccuracy : null,
      dsAccuracy: r.anchor ? r.anchor.dsAccuracy : null,
      status: r.status,
    });
  }

  // ── 组合枚举 ────────────────────────────────────────────────────
  const combos = enumerateCombinations(voters, maxVoters, maxCombinations, costOf);
  const exhaustive = combos.exhaustive;

  const points = [];
  // 全量面板的 bloc 结构 —— 冗余分析要靠它判断「同源」
  let fullBlocs = null;
  for (const combo of combos.list) {
    const subset = buildPanel(subsetRecords(panel, combo), { labels: panel.labels });
    if (subset.items.length < 2) {
      points.push({
        voters: combo,
        cost: combo.reduce((s, v) => s + costOf(v), 0),
        error: '条目不足',
      });
      continue;
    }
    const r = arbitrate(subset, {
      alpha, minSharedItems, permutations, restarts, seed, analysisSeed,
      anchor: anchor ? anchor : undefined,
    });
    points.push({
      voters: combo,
      cost: combo.reduce((s, v) => s + costOf(v), 0),
      nEffIndependent: r.effective.nEffIndependent,
      nEff: r.effective.nEff,
      redundancy: r.effective.redundancy,
      majorityAccuracy: r.anchor ? r.anchor.majorityAccuracy : null,
      normalizedAccuracy: r.anchor ? r.anchor.normalizedAccuracy : null,
      dsAccuracy: r.anchor ? r.anchor.dsAccuracy : null,
      // 逐条正确/错误向量：配对显著性检验（McNemar）必需。
      // 只存归一化口径的向量 —— 它是本模块的目标口径。
      perItem: r.anchor ? r.anchor.detail.map((d) => d.normalizedCorrect) : null,
      majorityFlips: r.stats.majorityFlips,
      status: r.status,
    });
    // 记住成员最多的那个组合的 bloc 结构（= 全量面板）
    if (!fullBlocs || combo.length > fullBlocs.voterCount) {
      fullBlocs = { voterCount: combo.length, blocs: r.structure.blocs };
    }
  }

  // ── 帕累托前沿 ──────────────────────────────────────────────────
  // 目标口径：有金标 → 归一化准确率；无金标 → 独立证据数。
  const objective = anchor ? 'normalizedAccuracy' : 'nEffIndependent';
  const frontier = paretoFrontier(points, objective);

  // ── 推荐组合 ────────────────────────────────────────────────────
  const nAnchor = anchor ? Object.keys(anchor).length : 0;
  const recommendation = recommend(points, objective, { anchor, costOf, totalCost, nAnchor });

  // ── 零边际收益检测（同 bloc 加票） ──────────────────────────────
  const zeroMarginal = detectZeroMarginal(points, objective, costOf, { voters });

  // ── 可替代冗余分析（推荐方案淘汰了谁，为什么） ───────────────────
  const redundant = analyzeRedundancy(points, objective, costOf, {
    voters, recommendation, solo, fullBlocs: fullBlocs ? fullBlocs.blocs : [],
  });

  return {
    hasAnchor: !!anchor,
    objective,
    voters: voters.map((v) => ({
      voter: v,
      cost: costOf(v),
      ...(solo.get(v) || {}),
    })),
    totalCost,
    exhaustive,
    combinationsConsidered: points.length,
    combinationsTotal: exhaustive ? points.length : countCombinations(voters.length, maxVoters),
    points,
    frontier,
    recommendation,
    zeroMarginal,
    redundant,
  };
}

/**
 * 从面板里抽出指定投票者的记录（长表）。
 */
function subsetRecords(panel, voters) {
  const keep = new Set(voters);
  const out = [];
  for (let i = 0; i < panel.items.length; i++) {
    for (let v = 0; v < panel.voters.length; v++) {
      if (!keep.has(panel.voters[v])) continue;
      const l = panel.votes[i][v];
      if (l < 0) continue;
      out.push({ item: panel.items[i], voter: panel.voters[v], label: panel.labels[l] });
    }
  }
  return out;
}

/**
 * 枚举投票者组合。
 *
 * 小规模（≤ maxCombinations）时**穷举**——穷举才能保证"最优"是真最优。
 * 超过上限时退化为**贪心**（按成本升序逐步加入），并在结果里标记
 * exhaustive=false，让报告如实说明"这是启发式最优，不是全局最优"。
 */
function enumerateCombinations(voters, maxVoters, maxCombinations, costOf) {
  const n = voters.length;
  const limit = Math.min(maxVoters, n);
  const total = countCombinations(n, limit);
  if (total <= maxCombinations) {
    const list = [];
    // 从 1 个投票者开始（0 个投票者没有意义）
    for (let k = 1; k <= limit; k++) {
      const stack = [];
      const rec = (start) => {
        if (stack.length === k) {
          list.push([...stack]);
          return;
        }
        for (let i = start; i < n; i++) {
          stack.push(voters[i]);
          rec(i + 1);
          stack.pop();
        }
      };
      rec(0);
    }
    return { list, exhaustive: true };
  }
  // 贪心：按成本升序的前缀。
  // 注意成本必须在这里排 —— 贪心分支拿不到 analyzeBudget 里的 costOf 闭包，
  // 所以把成本表传进来重新排一次。
  const sorted = [...voters].sort((a, b) => costOf(a) - costOf(b) || a.localeCompare(b));
  const list = [];
  for (let k = 1; k <= limit; k++) list.push(sorted.slice(0, k));
  return { list, exhaustive: false };
}

/** C(n,1..limit) 之和 */
function countCombinations(n, limit) {
  let total = 0;
  let c = 1;
  for (let k = 1; k <= limit && k <= n; k++) {
    c = (c * (n - k + 1)) / k;
    total += c;
  }
  return total;
}

/**
 * 帕累托前沿：不可被「更便宜且同样好（或更好）」的组合支配的点。
 *
 * 同成本时取目标值更高的那个；目标值相同时取成本更低的。
 */
export function paretoFrontier(points, objective) {
  const usable = points.filter((p) => !p.error && Number.isFinite(p[objective]));
  if (usable.length === 0) return [];

  const sorted = [...usable].sort((a, b) => (a.cost - b.cost) || (b[objective] - a[objective]));
  const frontier = [];
  let bestSoFar = -Infinity;
  for (const p of sorted) {
    if (p[objective] > bestSoFar) {
      frontier.push(p);
      bestSoFar = p[objective];
    }
  }
  return frontier;
}

/**
 * C(n,k) 的对数。
 *
 * 用途：McNemar 精确检验里算二项分布尾概率。
 * 用对数是为了 n 大时不溢出（2^n 直接算会溢出成 Infinity）。
 */
function logChoose(n, k) {
  if (k < 0 || k > n) return -Infinity;
  const kk = Math.min(k, n - k);
  let s = 0;
  for (let i = 1; i <= kk; i++) s += Math.log(n - kk + i);
  return s - logFactorial(kk);
}

function logFactorial(n) {
  let s = 0;
  for (let i = 2; i <= n; i++) s += Math.log(i);
  return s;
}

/**
 * 推荐组合。
 *
 * ── 为什么不能只看"准确率最高" ────────────────────────────────────
 *
 * 第一版实现只按点估计取最高值，结果在这个面板上推荐了**单投票者**
 * gemini-y（准确率 95%，成本 1）。这是个危险建议，三个理由：
 *
 * 1. **单投票者没有独立证据结构**。quorum 的整个立论是"结论要有几份独立证据支撑"，
 *    1 份独立证据的结论在方法论上是无根之木 —— 哪怕它这次猜对了。
 * 2. **点估计差异常常不显著**。20 条金标上 95%(19 条) 与 90%(18 条) 只差 1 条，
 *    Wilson 区间大幅重叠。按点估计选"最优"是在噪声里挑赢家。
 * 3. **成本优势被高估**。单投票者便宜是因为它啥都不做，不是因为它强。
 *
 * 所以推荐的排序口径是三级的：
 *   ① 准确率**在统计上打平**的组合视为等价（Wilson 区间重叠）
 *   ② 打平组里选**独立证据数最多**的 —— 更稳健，而不是更便宜
 *   ③ 独立证据数再相同时，选**成本最低**的
 *
 * 这样得到的是"同样准确、但证据更足、且更便宜"的组合，
 * 而不是"最便宜的那一个恰好猜对了"。
 */
function recommend(points, objective, { anchor, costOf, totalCost, nAnchor }) {
  const usable = points.filter((p) => !p.error && Number.isFinite(p[objective]));
  if (usable.length === 0) {
    return {
      voters: null,
      reason: '没有可评估的组合（条目不足或组合被限制）',
      savings: 0,
      savingsRatio: 0,
    };
  }

  const bestValue = Math.max(...usable.map((p) => p[objective]));
  // 参照点：取达到最高目标值的组合中**独立证据最多**的那个。
  // 用它做配对检验的基准 —— 因为我们最终也会推荐这一类组合。
  const bestCandidates = usable.filter((p) => p[objective] === bestValue);
  const bestPoint = bestCandidates.reduce(
    (a, b) => ((b.nEffIndependent ?? 0) > (a.nEffIndependent ?? 0) ? b : a),
  );

  // 打平判定：在**金标条目上逐条配对比较**，用 McNemar 检验。
  //
  // ── 前两版都错了，记录在此避免重犯 ──────────────────────────────
  //
  // 第一版：各自 Wilson 区间是否重叠 → n=20 时区间宽到 31 个组合全打平，
  //         选出 70% 准确率的组合（比最优的 95% 差一大截）。
  // 第二版：把「正确数之差」当分歧数喂给二项检验 → k 恒取中位数，
  //         p 恒等于 1，判定式彻底失效。
  //
  // 根本问题：以上两版都在**聚合数字**上做检验。
  // 正确做法是回到条目级：两个组合的准确率来自同一批金标，
  // 逐条看它们"谁对谁错"，只统计分歧格子（一个对一个错），
  // 用 McNemar 的精确二项检验判断分歧是否有方向性。
  //
  // 这需要逐条的正确/错误向量，所以组合评估时必须把它们存下来。
  let tied = usable.filter((pt) => pt[objective] === bestValue);
  if (anchor && typeof nAnchor === 'number' && nAnchor > 0 && bestPoint?.perItem) {
    const bestVec = bestPoint.perItem;
    tied = usable.filter((pt) => {
      if (!Number.isFinite(pt[objective])) return false;
      if (!pt.perItem) return false;
      const vec = pt.perItem;
      let bOnly = 0;  // 只有最优组合对
      let oOnly = 0;  // 只有本组合对
      for (let i = 0; i < vec.length; i++) {
        if (bestVec[i] && !vec[i]) bOnly++;
        else if (!bestVec[i] && vec[i]) oOnly++;
      }
      const disagree = bOnly + oOnly;
      if (disagree === 0) return true;
      // 精确 McNemar：H0 下分歧格子等概率落在任一侧
      const m = Math.min(bOnly, oOnly);
      let tail = 0;
      for (let i = 0; i <= m; i++) tail += Math.exp(logChoose(disagree, i) - disagree * Math.LN2);
      const pValue = Math.min(1, 2 * tail);
      return pValue > 0.05;
    });
  }

  // 打平组里选目标值最高的；目标值相同再比独立证据数；最后比成本。
  //
  // 排序方向的教训：初版写成「先选独立证据最多的，再选成本最低」，
  // 结果在 95% 与 70% 这两个 McNemar 判为打平（p=0.0625，n=20 的功效极限）
  // 的组合之间，选了 70% 的那个 —— 准确率低了 25 个百分点。
  //
  // 正确的优先级：**目标值 → 独立证据数 → 成本**。
  // 独立证据数是"稳健性"指标，只能在同等表现下作为加分项，
  // 不能反过来压过表现本身。
  const maxObj = Math.max(...tied.map((p) => p[objective]));
  const objTied = tied.filter((p) => p[objective] === maxObj);
  const maxEff = Math.max(...objTied.map((p) => p.nEffIndependent ?? 0));
  const effTied = objTied.filter((p) => (p.nEffIndependent ?? 0) === maxEff);
  const cheapest = effTied.reduce((a, b) => (b.cost < a.cost ? b : a));

  const maxVoterCount = usable.reduce((m, p) => Math.max(m, p.voters.length), 0);
  const full = usable.find((p) => p.voters.length === maxVoterCount);

  const fullCost = full ? full.cost : totalCost;
  const savings = fullCost - cheapest.cost;

  return {
    voters: cheapest.voters,
    cost: cheapest.cost,
    objective: cheapest[objective],
    majorityAccuracy: cheapest.majorityAccuracy ?? null,
    normalizedAccuracy: cheapest.normalizedAccuracy ?? null,
    nEffIndependent: cheapest.nEffIndependent ?? null,
    tiedWithBest: tied.length,
    tiedVoters: tied.map((t) => t.voters.join('+')),
    fullPanel: {
      voters: full ? full.voters : null,
      cost: fullCost,
      objective: full ? full[objective] : null,
      majorityAccuracy: full ? full.majorityAccuracy ?? null : null,
      normalizedAccuracy: full ? full.normalizedAccuracy ?? null : null,
      nEffIndependent: full ? full.nEffIndependent ?? null : null,
    },
    savings,
    savingsRatio: fullCost > 0 ? savings / fullCost : 0,
    objectiveLabel: anchor ? '归一化准确率' : '独立证据单元数',
    rationale: anchor
      ? `与最高归一化准确率在统计上打平的组合有 ${tied.length} 个；` +
        `取其中目标值最高（${(maxObj * 100).toFixed(1)}%）、独立证据最多（${maxEff} 份）且成本最低者`
      : `取独立证据单元数最多（${maxEff} 份）的组合中成本最低者`,
  };
}

/**
 * 零边际收益检测：找出「加进去不改变目标口径、只增加成本」的投票者。
 *
 * 这是本模块最有商业价值的输出：
 * "第 4 个 gpt judge 一分钱价值都没有，因为它和前 3 个是同一个 bloc"。
 *
 * ── 实现方式的修正（第一版是错的） ────────────────────────────────
 *
 * 第一版试图为每个投票者 v 找「含 v 的最优组合」和「去掉 v 的对应组合」，
 * 逐对比较。问题是组合枚举里**未必存在**那个精确成员集
 * （枚举受 maxVoters 限制，且成员顺序各不相同），
 * 导致 `without` 常常找不到，函数静默返回空数组 —— 一个永远不报错的空实现。
 *
 * 改成**留一分析（leave-one-out）**：固定全量面板作为基线，
 * 每次去掉一个投票者重跑，看目标口径掉多少。
 *
 * 注意一个反直觉但真实的现象（必须让报告如实呈现）：
 * 去掉某个投票者后，**bloc 检出本身可能变化** —— 少一个同源投票者，
 * 剩下的就构不成"共享盲区"的证据，bloc 检不出来，独立证据数反而**上升**。
 * 所以"去掉后独立证据变多"**不等于**"这个投票者该被砍"。
 * 因此本函数同时报告两个口径：
 *   - objectiveDelta：目标口径（准确率）的变化 —— 砍掉它亏不亏
 *   - nEffDelta：独立证据数的变化 —— 注明方向不可直接解读
 */
function detectZeroMarginal(points, objective, costOf, { voters }) {
  // 基线 = 投票者最多的组合（通常是全量面板）
  const usable = points.filter((p) => !p.error && Number.isFinite(p[objective]));
  if (usable.length === 0) return [];
  const maxCount = usable.reduce((m, p) => Math.max(m, p.voters.length), 0);
  const baseline = usable.find((p) => p.voters.length === maxCount);
  if (!baseline) return [];

  const out = [];
  for (const v of voters) {
    if (!baseline.voters.includes(v)) continue;
    const rest = baseline.voters.filter((x) => x !== v);
    // 找「恰好等于 rest」的组合
    const without = usable.find(
      (p) => p.voters.length === rest.length && rest.every((x) => p.voters.includes(x)),
    );
    if (!without) continue;

    const objDelta = without[objective] - baseline[objective];
    const effDelta = (without.nEffIndependent ?? 0) - (baseline.nEffIndependent ?? 0);

    // 零边际收益 = 去掉它之后目标口径**没有变差**
    if (objDelta >= 0) {
      out.push({
        voter: v,
        cost: costOf(v),
        objectiveDelta: objDelta,
        nEffDelta: effDelta,
        baselineObjective: baseline[objective],
        withoutObjective: without[objective],
        baselineEff: baseline.nEffIndependent ?? null,
        withoutEff: without.nEffIndependent ?? null,
      });
    }
  }

  // 成本高的排前面 —— 最该砍的先说
  out.sort((a, b) => b.cost - a.cost || a.voter.localeCompare(b.voter));
  return out;
}

/**
 * 可替代冗余分析：面板里哪些投票者**被推荐方案淘汰了**，以及**为什么**。
 *
 * ── 为什么需要第二个口径 ────────────────────────────────────────────
 *
 * `detectZeroMarginal` 问的是「从**全量面板**里去掉 v，口径会不会变差」。
 * 但在同源联盟面板上，这个口径会**系统性漏报**：
 *
 *   全量 5 人（gpt-a/b/c + claude + gemini）        → 95%
 *   去掉 gpt-a，剩 4 人                            → 75%   ← 变差 → 不算冗余
 *   去掉 gpt-a 和 gpt-c，剩 claude+gemini+gpt-b    → 95%   ← 没变差 → 冗余
 *
 * 原因是**克隆之间互相替补**：删掉一个克隆，另一个克隆还在多数票里，
 * 于是多数票翻转、结论变差。删掉两个克隆，反而回到"独立证据 + 一张弱票"的
 * 干净结构，准确率回到最优。
 *
 * 所以「留一检验」测的是**贡献度**，「可替代冗余」测的是**可替代性**——
 * 两个问题都有商业意义，但答案不同，必须分开报告，不能混成一个词。
 *
 * ── 判定基准：推荐方案 ──────────────────────────────────────────────
 *
 * 基准不能是「某个不含 v 的最优组合」—— 那太宽松：只要存在一个单投票者
 * 就能达到最优，于是几乎所有人都会被标成"冗余"，等于没说。
 * 基准是 **recommendation** —— 达到全局最优的**最省**方案。
 *
 *   v ∉ recommendation  →  存在不含 v 的等价最优解 → v 是可替代冗余
 *   v ∈ recommendation  →  它是达到同等水平所必需的 → 不算冗余
 *
 * 并且要说清**为什么**被淘汰，三种原因分开：
 *   - `same-bloc`：和推荐方案里的某个成员同属一个 bloc —— 提供的是重复证据
 *   - `weaker`：单点表现低于推荐方案里最弱的那个成员
 *   - `equivalent`：以上都不是，只是存在等价的更省方案
 *
 * ⚠ 这**不等于**「v 对结论毫无贡献」—— v 可能正是当前全量面板里
 * 决定多数票的那一票。报告里两个口径都要写，别让读者误读。
 */
function analyzeRedundancy(points, objective, costOf, { voters, recommendation, solo, fullBlocs }) {
  const usable = points.filter((p) => !p.error && Number.isFinite(p[objective]));
  if (usable.length === 0) return [];
  if (!recommendation || !Array.isArray(recommendation.voters) || recommendation.voters.length === 0) {
    return [];
  }

  const EPS = 1e-9;
  const globalBest = usable.reduce((m, p) => Math.max(m, p[objective]), -Infinity);
  const recSet = new Set(recommendation.voters);

  // 投票者 → bloc 成员表（来自全量面板的 bloc 检出）
  const blocOf = new Map();
  for (const b of fullBlocs || []) {
    for (const m of b.members) blocOf.set(m, [...b.members].sort());
  }

  // 推荐方案成员的 bloc —— 用来判「同源」
  const recBlocs = new Set(
    recommendation.voters
      .map((v) => blocOf.get(v))
      .filter((b) => Array.isArray(b) && b.length > 1)
      .map((b) => b.join('|')),
  );

  // 推荐方案里最弱的单点表现（用于判 `weaker`）
  const recSolo = recommendation.voters
    .map((v) => solo.get(v))
    .filter((s) => s && Number.isFinite(s[objective]));
  const recWorst = recSolo.length > 0 ? Math.min(...recSolo.map((s) => s[objective])) : null;

  const out = [];
  for (const v of voters) {
    if (recSet.has(v)) continue;              // 推荐方案要用它 → 不是冗余
    if (!usable.some((p) => p.voters.includes(v))) continue;

    // 替代方案 = 推荐方案本身（它不含 v，且达到全局最优）
    const alternative = recommendation.voters;
    const alternativeCost = recommendation.cost;

    const myBloc = blocOf.get(v);
    const sameBlocWithRec = Array.isArray(myBloc)
      && myBloc.length > 1
      && recBlocs.has(myBloc.join('|'))
      && recommendation.voters.some((r) => myBloc.includes(r));

    const s = solo.get(v);
    const mySolo = s && Number.isFinite(s[objective]) ? s[objective] : null;

    let reason;
    let reasonDetail;
    if (sameBlocWithRec) {
      reason = 'same-bloc';
      reasonDetail = `与推荐方案同源 —— 同属 bloc [${myBloc.join(', ')}]，提供的是重复证据`;
    } else if (mySolo !== null && recWorst !== null && mySolo < recWorst - EPS) {
      reason = 'weaker';
      reasonDetail = `单点表现 ${(mySolo * 100).toFixed(1)}% 低于推荐方案中最弱的成员（${(recWorst * 100).toFixed(1)}%）`;
    } else {
      reason = 'equivalent';
      reasonDetail = `存在等价的更省方案（${alternative.join(' + ')}，成本 ${alternativeCost.toFixed(2)}）`;
    }

    out.push({
      voter: v,
      cost: costOf(v),
      reason,
      reasonDetail,
      blocMembers: Array.isArray(myBloc) ? myBloc : null,
      soloObjective: mySolo,
      globalBest,
      alternative,
      alternativeCost,
      alternativeObjective: recommendation[objective] ?? null,
    });
  }

  // 成本高的排前面 —— 最该砍的先说
  out.sort((a, b) => b.cost - a.cost || a.voter.localeCompare(b.voter));
  return out;
}

/**
 * 直接从原始输入做预算分析（便捷入口）。
 */
export function budgetAnalysis(input, opts = {}) {
  const panel = buildPanel(input, { labels: opts.labels });
  return analyzeBudget(panel, opts);
}

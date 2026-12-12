/**
 * correlation.mjs — 投票者相关性分析（本项目存在的核心理由）
 *
 * 多数票（majority vote）隐含一个假设：**投票者互相独立**。
 * 现实里这个假设经常不成立：
 *   - 同一个模型采样 5 次（self-consistency）→ 5 票其实是 1 票
 *   - 同一个模型的"分身"（不同温度 / 不同 prompt 模板）→ 高度相关
 *   - 同一个厂商的模型（共享训练数据与偏好）→ 中度相关
 *   - 复制粘贴的评审器 → 完全相同
 *
 * 结果是**置信度被系统性高估**：3 个同源模型一致，不等于 3 份独立证据。
 *
 * ── 设计一：为什么一致率（Cohen's kappa）不能用来找同源投票者 ─────────
 *
 * 直觉上应该用一致性。实测（examples/fixtures/panel-coalition.jsonl）：
 *   claude-x vs gemini-y  一致率 95%，κ=0.900
 *   gpt-a    vs gpt-b      一致率 90%，κ=0.765
 * 真正共享盲区的是 gpt 联盟，κ 反而**更低**。
 *
 * 原因：κ 衡量的是"两人是否常给出同一答案"，而共享盲区衡量的是
 * "两人是否在**同一批条目**上一起错"。任务简单时所有投票者 κ 都高，
 * 包括互相独立的投票者 —— κ 完全没有区分力。
 *
 * → 一致率只作为**描述性指标**输出，**不参与 bloc 判定**。
 *
 * ── 设计二：枢轴分析（pivot analysis）—— 找"决定结论的那些票" ───────
 *
 * 对每个条目，定义面板的**决定**：得票最多的标签（平票则无决定）。
 * 然后逐个把投票者**移出**面板，看决定是否改变（标签变了 / 平票 ↔ 非平票）。
 * 称该投票者在这个条目上是**枢轴票（pivot）**。
 *
 * 枢轴剖面 = 该投票者所有枢轴条目的集合。
 *
 * 关键性质：**同源投票者会共享同一套枢轴条目**。
 * 因为它们在关键条目上总是站在同一边，去掉其中任何一个都会让结论塌掉。
 *
 * 实测（panel-coalition.jsonl，20 条目 5 投票者）：
 *   gpt-a  枢轴 {item-07, item-08, item-13, item-19}
 *   gpt-b  枢轴 {item-03, item-07, item-08, item-11, item-13, item-19}
 *   gpt-c  枢轴 {item-03, item-07, item-08, item-13, item-19}
 *   → 两两交集 4 / 4 / 5
 *   claude-x vs gemini-y 交集仅 1（都是 item-11）
 *
 * ── 设计三：组决定性（group decisive）—— 用随机化检验做确认 ──────────
 *
 * 枢轴交集只是**候选**。独立投票者也可能因为条目难度的巧合而共享枢轴条目
 * （实测 panel-independent.jsonl 里 gemini-y 与 gpt-b 的枢轴集合完全相同，
 *  Jaccard=1.0 —— 纯属巧合）。
 *
 * 所以候选必须过**确认检验**。判据是**组决定性**：
 * 某个条目上，这个群体
 *   (1) 全体一致投票，
 *   (2) 移除组内**任意一个**成员，面板结论都会改变，
 *   (3) 移除任意成员得到的结论**彼此相同**。
 * 三条合起来 = "这个群体的存在直接决定了这些条目上的结论"。
 *
 * ── 关键：零假设必须是「条目内可交换」，不能是「跨条目独立」 ─────────
 *
 * 随机化检验的零分布怎么生成，决定了这个检验有没有功效。
 *
 * **错误做法**（本项目第一版就是这么写的）：把每个投票者的标签在**条目之间**打乱，
 * 保留每个人的标签多重集。这条件在**边际分布**上。
 * 而边际分布本身可能高度不平衡 —— panel-coalition.jsonl 里 gpt 三派约 70% 投
 * "clean"，重排之后它们**依然彼此高度一致**，零分布中位数 ≈ 观测值，
 * p = 0.505 / 0.719 —— 真 bloc 一个都检不出来，检出的全是噪声。
 *
 * **正确做法**：在**每个条目内部**打乱各投票者的标签（保留每条目的票型分布，
 * 只破坏"谁拿到了哪个票"的对齐关系）。这就是"投票者在条目内可交换"这一
 * 零假设的精确实现，边际不平衡不再污染零分布。
 *
 * 实测修复前后（panel-coalition.jsonl，gpt 三派）：
 *   修复前  p = 0.505  → 检不出（该检出的没检出）
 *   修复后  p = 0.0025 → 正确检出，落在 item-07/08/13/19
 * 独立面板对照组修复后 p = 1，异质边际面板 60 次试验假阳性率 0.0%。
 *
 * 不 import 任何其它内部模块（只用 stats.mjs）。
 */

import { binomialTail, byKeys, xorshift32, shuffleInPlace } from './stats.mjs';

/* ───────────────────────── 决策原语 ───────────────────────── */

/**
 * 某个条目的面板决定。
 *
 * @param {object} panel
 * @param {number} itemIndex
 * @param {number} [skipVoter=-1] 移除某个投票者后重新计算
 * @returns {{labelIndex:number,label:string|null,tied:boolean,answered:number,votes:number,counts:Array}}
 */
export function decisionOf(panel, itemIndex, skipVoter = -1) {
  const counts = new Map();
  let answered = 0;
  for (let v = 0; v < panel.voters.length; v++) {
    if (v === skipVoter) continue;
    const l = panel.votes[itemIndex][v];
    if (l < 0) continue;
    answered++;
    counts.set(l, (counts.get(l) || 0) + 1);
  }
  if (answered === 0) {
    return { labelIndex: -1, label: null, tied: false, answered: 0, votes: 0, counts: [] };
  }
  const sorted = [...counts.entries()].sort((a, b) => (b[1] - a[1]) || (a[0] - b[0]));
  const top = sorted[0];
  const tied = sorted.length > 1 && sorted[1][1] === top[1];
  return {
    labelIndex: tied ? -1 : top[0],
    label: tied ? null : panel.labels[top[0]],
    tied,
    answered,
    votes: top[1],
    counts: sorted.map(([li, n]) => ({ label: panel.labels[li], labelIndex: li, votes: n })),
  };
}

/**
 * 找出有分歧的条目索引（至少两个投票者给出不同标签）。
 */
export function contestedIndices(panel) {
  const out = [];
  for (let i = 0; i < panel.items.length; i++) {
    const labels = new Set();
    for (let v = 0; v < panel.voters.length; v++) {
      const l = panel.votes[i][v];
      if (l >= 0) labels.add(l);
    }
    if (labels.size > 1) out.push(i);
  }
  return out;
}

/* ───────────────────── 一致性（描述性，不参与判定） ───────────────────── */

/**
 * 两个投票者的成对一致性统计。
 *
 * observed: 共同作答条目上的实际一致率
 * expected: 两者标签边际分布下的偶然一致率 = Σ_y P_v(y)·P_w(y)
 * kappa = (observed - expected) / (1 - expected)
 *
 * ⚠️ 本项目**不用 κ 判定 bloc**，只作描述性输出。理由见文件头「设计一」。
 */
export function pairwiseAgreement(panel, v1, v2) {
  const both = [];
  let agree = 0;
  for (let i = 0; i < panel.items.length; i++) {
    const a = panel.votes[i][v1];
    const b = panel.votes[i][v2];
    if (a < 0 || b < 0) continue;
    both.push(i);
    if (a === b) agree++;
  }
  const n = both.length;
  if (n === 0) {
    return { v1, v2, n: 0, observed: 0, expected: 0, kappa: 0, agree: 0 };
  }
  const observed = agree / n;
  const m1 = new Array(panel.labels.length).fill(0);
  const m2 = new Array(panel.labels.length).fill(0);
  for (const i of both) {
    m1[panel.votes[i][v1]]++;
    m2[panel.votes[i][v2]]++;
  }
  let expected = 0;
  for (let y = 0; y < m1.length; y++) expected += (m1[y] / n) * (m2[y] / n);
  const denom = 1 - expected;
  const kappa = denom > 1e-12 ? (observed - expected) / denom : 0;
  return { v1, v2, n, observed, expected, kappa, agree };
}

/**
 * 所有投票者两两的一致性矩阵（描述性）。
 */
export function agreementMatrix(panel) {
  const V = panel.voters.length;
  const matrix = Array.from({ length: V }, () => new Array(V).fill(null));
  const pairs = [];
  for (let a = 0; a < V; a++) {
    for (let b = a + 1; b < V; b++) {
      const r = pairwiseAgreement(panel, a, b);
      pairs.push(r);
      matrix[a][b] = r.kappa;
      matrix[b][a] = r.kappa;
    }
  }
  for (let a = 0; a < V; a++) matrix[a][a] = 1;
  return { matrix, pairs };
}

/* ───────────────────────── 枢轴分析 ───────────────────────── */

/**
 * 枢轴剖面：每个投票者的枢轴条目集合。
 *
 * pivot —— 移除该投票者后，条目的面板决定发生改变（标签变化或平票状态变化）
 * carried —— 该投票者与面板多数派同侧（它在"支撑"当前结论）
 * dissent —— 该投票者与面板多数派异侧
 */
export function pivotProfiles(panel) {
  const profiles = panel.voters.map((name, v) => ({
    voterIndex: v,
    voter: name,
    pivotItems: [],
    pivotCount: 0,
    carriedItems: [],
    dissentItems: [],
  }));

  for (let i = 0; i < panel.items.length; i++) {
    const full = decisionOf(panel, i);
    for (let v = 0; v < panel.voters.length; v++) {
      if (panel.votes[i][v] < 0) continue;
      const reduced = decisionOf(panel, i, v);
      const changed = reduced.labelIndex !== full.labelIndex || reduced.tied !== full.tied;
      if (changed) {
        profiles[v].pivotItems.push(panel.items[i]);
        profiles[v].pivotCount++;
      }
      if (!full.tied) {
        if (panel.votes[i][v] === full.labelIndex) profiles[v].carriedItems.push(panel.items[i]);
        else profiles[v].dissentItems.push(panel.items[i]);
      }
    }
  }
  return profiles;
}

/**
 * 两两枢轴一致性（Jaccard）。
 *
 * shared ≥ 2 的投票对是**候选**同 bloc 关系 —— 但仍需随机化检验确认。
 */
export function pivotCoherence(panel, profiles) {
  const pairs = [];
  for (let a = 0; a < panel.voters.length; a++) {
    for (let b = a + 1; b < panel.voters.length; b++) {
      const A = new Set(profiles[a].pivotItems);
      const B = new Set(profiles[b].pivotItems);
      const sharedItems = [...A].filter((x) => B.has(x));
      const union = new Set([...A, ...B]);
      pairs.push({
        v1: a,
        v2: b,
        shared: sharedItems.length,
        sharedItems,
        union: union.size,
        jaccard: union.size > 0 ? sharedItems.length / union.size : 0,
        pivotA: A.size,
        pivotB: B.size,
      });
    }
  }
  return pairs;
}

/**
 * 同向异议（co-dissent）：两个投票者是否在**同一批条目**上一起偏离面板多数派，
 * 且偏离方向相同。
 *
 * 这是**少数派 bloc** 的信号 —— 少数派 bloc 永远不会成为枢轴票，
 * 但它们同样会污染"少数派异议"的解读。
 */
export function coDissentPairs(panel) {
  const V = panel.voters.length;
  const pairs = [];
  for (let a = 0; a < V; a++) {
    for (let b = a + 1; b < V; b++) {
      const items = [];
      for (let i = 0; i < panel.items.length; i++) {
        const full = decisionOf(panel, i);
        if (full.tied) continue;
        const la = panel.votes[i][a];
        const lb = panel.votes[i][b];
        if (la < 0 || lb < 0) continue;
        if (la === full.labelIndex || lb === full.labelIndex) continue;
        if (la !== lb) continue;
        items.push(panel.items[i]);
      }
      pairs.push({ v1: a, v2: b, count: items.length, items });
    }
  }
  return pairs;
}

/* ─────────────────── 共享异常与随机化确认检验 ─────────────────── */

/**
 * 面板标签边际分布 p_y。
 */
export function labelMarginal(panel) {
  const counts = new Array(panel.labels.length).fill(0);
  let total = 0;
  for (let i = 0; i < panel.items.length; i++) {
    for (let v = 0; v < panel.voters.length; v++) {
      const l = panel.votes[i][v];
      if (l >= 0) { counts[l]++; total++; }
    }
  }
  return counts.map((c) => (total > 0 ? c / total : 0));
}

/**
 * 可交换性零假设下，"s 人的群体全体投 L、其余 V−s 人全体投 L'≠L"的单条目概率。
 * P = Σ_{L≠L'} p_L^s · p_{L'}^{V−s}
 */
export function exchangeableOppositionProb(marginal, s, V) {
  let p = 0;
  for (let L = 0; L < marginal.length; L++) {
    for (let L2 = 0; L2 < marginal.length; L2++) {
      if (L === L2) continue;
      p += marginal[L] ** s * marginal[L2] ** (V - s);
    }
  }
  return p;
}

/**
 * 统计某群体的"共享盲区条目"（opposition items）：
 * 群体内全体投同一标签 L，群体外全体投另一标签 L'≠L。
 */
export function countOppositionItems(panel, members, overrides = null) {
  const mset = new Set(members);
  const out = [];
  for (let i = 0; i < panel.items.length; i++) {
    let mLabel = -1;
    let ok = true;
    for (const v of members) {
      const l = overrides && overrides.has(v) ? overrides.get(v)[i] : panel.votes[i][v];
      if (l < 0) { ok = false; break; }
      if (mLabel < 0) mLabel = l;
      else if (l !== mLabel) { ok = false; break; }
    }
    if (!ok || members.length === 0) continue;

    let oLabel = -1;
    let oCount = 0;
    let oOk = true;
    for (let v = 0; v < panel.voters.length; v++) {
      if (mset.has(v)) continue;
      const l = panel.votes[i][v];
      if (l < 0) continue;
      oCount++;
      if (oLabel < 0) oLabel = l;
      else if (l !== oLabel) { oOk = false; break; }
    }
    if (!oOk || oCount === 0 || oLabel === mLabel) continue;
    out.push({
      item: panel.items[i],
      itemIndex: i,
      blocLabel: panel.labels[mLabel],
      otherLabel: panel.labels[oLabel],
    });
  }
  return out;
}

/**
 * 统计某群体的"同向异议条目"：群体内全体与面板多数派异侧且方向相同。
 */
export function countCoDissentItems(panel, members, overrides = null) {
  const out = [];
  for (let i = 0; i < panel.items.length; i++) {
    let mLabel = -1;
    let ok = true;
    for (const v of members) {
      const l = overrides && overrides.has(v) ? overrides.get(v)[i] : panel.votes[i][v];
      if (l < 0) { ok = false; break; }
      if (mLabel < 0) mLabel = l;
      else if (l !== mLabel) { ok = false; break; }
    }
    if (!ok || members.length === 0) continue;

    // 面板多数派需要用**重排后**的全票重算（成员票也变了）
    const counts = new Map();
    let answered = 0;
    for (let v = 0; v < panel.voters.length; v++) {
      const l = overrides && overrides.has(v) ? overrides.get(v)[i] : panel.votes[i][v];
      if (l < 0) continue;
      answered++;
      counts.set(l, (counts.get(l) || 0) + 1);
    }
    if (answered === 0) continue;
    const sorted = [...counts.entries()].sort((x, y) => (y[1] - x[1]) || (x[0] - y[0]));
    if (sorted.length > 1 && sorted[1][1] === sorted[0][1]) continue; // 平票 → 无多数派
    const plurality = sorted[0][0];
    if (mLabel === plurality) continue; // 与多数派同侧 → 不算异议
    out.push({
      item: panel.items[i],
      itemIndex: i,
      dissentLabel: panel.labels[mLabel],
      pluralityLabel: panel.labels[plurality],
    });
  }
  return out;
}

/**
 * 条目内置换（within-item permutation）。
 *
 * 在**每个条目内部**随机重排各投票者的标签。
 *   保持不变：每个条目的标签多重集、每个投票者的缺失模式（谁没答还是谁没答）。
 *   被破坏的：「哪个投票者拿到了哪个标签」的对齐关系。
 *
 * 这就是「投票者在条目内可交换」这一零假设的精确实现：
 * 条件在「这个条目上的票是怎么分布的」之上，只问
 * 「同一批票会不会被系统性地派给了同一批人」。
 *
 * ── 为什么**不能**用「跨条目重排」──────────────────────────────────────
 *
 * 跨条目重排（把每个投票者的标签在条目之间打乱）保留的是**边际分布**，
 * 而边际分布本身可能高度不平衡。
 *
 * 实测 panel-coalition.jsonl：gpt 三派每个成员约 70% 投 "clean"。
 * 在跨条目零假设下，它们重排之后彼此**依然高度一致** ——
 * 零分布中位数 ≈ 观测值 4 → p = 0.505 / 0.719，**完全没有功效**，
 * 真 bloc 一个都检不出来，检出的全是噪声。
 *
 * 条目内置换则条件在条目级的票型分布上，边际不平衡不再污染零分布。
 * 实测同一 fixture：gpt 三派 p = 0.0025（正确检出），
 * 独立面板上的对照组 p = 1（无误报）。
 *
 * @param {object} panel
 * @param {function} rng 返回 [0,1) 的确定性随机源
 * @returns {object} 置换后的 panel 副本（votes 被替换，其余结构共享）
 */
export function withinItemPermutation(panel, rng) {
  const votes = panel.votes.map((row) => row.slice());
  for (let i = 0; i < votes.length; i++) {
    const idx = [];
    const labs = [];
    for (let v = 0; v < panel.voters.length; v++) {
      const l = votes[i][v];
      if (l >= 0) { idx.push(v); labs.push(l); }
    }
    if (labs.length < 2) continue;
    shuffleInPlace(labs, rng);
    for (let k = 0; k < idx.length; k++) votes[i][idx[k]] = labs[k];
  }
  return { ...panel, votes };
}

/**
 * 组决定性（group decisive）条目。
 *
 * 一个条目对某个群体是「决定性」的，当且仅当同时满足：
 *   1. 群体内**所有**成员都作答且**标签一致**；
 *   2. 把群体内**任意一个**成员移出面板，面板决定都会改变
 *      （标签变了，或平票 ↔ 非平票）；
 *   3. 移除任意成员得到的决定**彼此相同**
 *      —— 群体是**整体**在起作用，而不是几个成员各起各的作用。
 *
 * 这三条合起来刻画的是：**这个群体的存在直接决定了面板在这些条目上的结论**。
 *
 * 对照「共享盲区」：共享盲区要求群体外**全体**反对，条件过严
 * （外部只要有一个人跟群体同侧就不成立）；
 * 组决定性只要求「移除该群体就改结论」，直接对应"这个群体是结论的来源"。
 *
 * @param {object} panel
 * @param {number[]} members 群体成员（投票者索引）
 * @returns {Array} 决定性条目列表
 */
export function groupDecisiveItems(panel, members) {
  const out = [];
  if (!members || members.length === 0) return out;

  for (let i = 0; i < panel.items.length; i++) {
    // 条件 1：群体内全体一致且都作答
    let mLabel = -1;
    let unanimous = true;
    for (const v of members) {
      const l = panel.votes[i][v];
      if (l < 0) { unanimous = false; break; }
      if (mLabel < 0) mLabel = l;
      else if (l !== mLabel) { unanimous = false; break; }
    }
    if (!unanimous) continue;

    const full = decisionOf(panel, i);

    // 条件 2 + 3：移除任一成员都改变决定，且移除结果彼此相同
    let first = null;
    let decisive = true;
    for (const v of members) {
      const r = decisionOf(panel, i, v);
      const changed = r.labelIndex !== full.labelIndex || r.tied !== full.tied;
      if (!changed) { decisive = false; break; }
      if (first === null) {
        first = { labelIndex: r.labelIndex, tied: r.tied };
      } else if (r.labelIndex !== first.labelIndex || r.tied !== first.tied) {
        decisive = false; break;
      }
    }
    if (!decisive) continue;

    out.push({
      item: panel.items[i],
      itemIndex: i,
      groupLabel: panel.labels[mLabel],
      panelDecision: full.label,
      panelTied: full.tied,
      withoutOneMember: first.tied ? null : panel.labels[first.labelIndex],
      withoutOneMemberTied: first.tied,
    });
  }
  return out;
}

/**
 * 组决定性的随机化确认检验（本模块的主确认检验）。
 *
 * H0：投票者在条目内可交换 —— 不存在"同一批票被系统性地派给同一批人"。
 * 零分布由**条目内置换**生成（见 withinItemPermutation）。
 *
 * p 值用 (ge + 1) / (R + 1) 修正，避免零次重排时出现 p = 0。
 *
 * @returns {{k:number,pValue:number,replications:number,observedItems:Array,nullMedian:number,nullP95:number,nullMax:number}}
 */
export function decisiveRandomizationTest(panel, members, opts = {}) {
  const R = Math.max(100, opts.permutations ?? 2000);
  const seed = opts.seed ?? 987654321;
  const observed = groupDecisiveItems(panel, members);
  const k = observed.length;

  const rng = xorshift32(seed ^ 0x9e3779b9);
  let ge = 0;
  const nulls = [];
  for (let r = 0; r < R; r++) {
    const permuted = withinItemPermutation(panel, rng);
    const n = groupDecisiveItems(permuted, members).length;
    nulls.push(n);
    if (n >= k) ge++;
  }
  nulls.sort((a, b) => a - b);
  const quantile = (p) =>
    nulls.length === 0 ? 0 : nulls[Math.min(nulls.length - 1, Math.floor(p * nulls.length))];

  return {
    k,
    pValue: (ge + 1) / (R + 1),
    replications: R,
    observedItems: observed,
    nullMedian: quantile(0.5),
    nullP95: quantile(0.95),
    nullMax: nulls.length ? nulls[nulls.length - 1] : 0,
  };
}

/**
 * 共享盲区的随机化确认检验（支撑性证据）。
 *
 * H0：投票者在条目内可交换（群体没有共同盲区）。
 * 零分布同样由**条目内置换**生成 —— 与 decisiveRandomizationTest 用同一个零假设，
 * 只是统计量不同（共享盲区条目数 vs 组决定性条目数）。
 *
 * 另外附带一个**解析**的可交换性零假设 p 值（pValueExchangeable）：
 * 它完全不看面板结构，只看标签的边际分布。作为对照存在 ——
 * 当边际高度不平衡时它会明显偏保守，这正是条目内置换要修正的地方。
 *
 * @returns {{k:number, pValue:number, replications:number, observedItems:Array, perItemNull:number, pValueExchangeable:number}}
 */
export function oppositionRandomizationTest(panel, members, opts = {}) {
  const R = Math.max(100, opts.permutations ?? 2000);
  const seed = opts.seed ?? 987654321;
  const observed = countOppositionItems(panel, members);
  const k = observed.length;

  const rng = xorshift32(seed ^ 0x27d4eb2f);
  let ge = 0;
  for (let r = 0; r < R; r++) {
    const permuted = withinItemPermutation(panel, rng);
    if (countOppositionItems(permuted, members).length >= k) ge++;
  }
  const pValue = (ge + 1) / (R + 1);

  const marginal = labelMarginal(panel);
  const perItemNull = exchangeableOppositionProb(marginal, members.length, panel.voters.length);
  const pValueExchangeable = binomialTail(k, panel.items.length, perItemNull);

  return {
    k,
    pValue,
    pValueExchangeable,
    perItemNull,
    replications: R,
    observedItems: observed,
  };
}

/**
 * 同向异议的随机化确认检验（H0：投票者在条目内可交换）。
 */
export function dissentRandomizationTest(panel, members, opts = {}) {
  const R = Math.max(100, opts.permutations ?? 2000);
  const seed = opts.seed ?? 987654321;
  const observed = countCoDissentItems(panel, members);
  const d = observed.length;

  const rng = xorshift32(seed ^ 0x5bf03635);
  let ge = 0;
  for (let r = 0; r < R; r++) {
    const permuted = withinItemPermutation(panel, rng);
    if (countCoDissentItems(permuted, members).length >= d) ge++;
  }
  return { d, pValue: (ge + 1) / (R + 1), replications: R, observedItems: observed };
}

/* ───────────────────────── bloc 划分 ───────────────────────── */

/**
 * 完整连接（complete-linkage）凝聚聚类：
 * 只有当两个簇之间**每一对**投票者都被候选关系连接时才合并，
 * 避免"A~B、B~C ⇒ A,B,C 同组"的链式误合并。
 */
function completeLinkageClusters(V, linkedPairs) {
  const clusters = [];
  for (let v = 0; v < V; v++) clusters.push([v]);
  const isLinked = (a, b) => linkedPairs.has(`${Math.min(a, b)}:${Math.max(a, b)}`);

  let merged = true;
  while (merged) {
    merged = false;
    let bestA = -1;
    let bestB = -1;
    let bestSize = 0;
    for (let a = 0; a < clusters.length; a++) {
      for (let b = a + 1; b < clusters.length; b++) {
        let all = true;
        let count = 0;
        for (const x of clusters[a]) {
          for (const y of clusters[b]) {
            if (!isLinked(x, y)) { all = false; break; }
            count++;
          }
          if (!all) break;
        }
        if (all && count > bestSize) { bestSize = count; bestA = a; bestB = b; }
      }
    }
    if (bestA >= 0) {
      const mergedMembers = clusters[bestA].concat(clusters[bestB]).sort((x, y) => x - y);
      clusters.splice(bestB, 1);
      clusters.splice(bestA, 1);
      clusters.push(mergedMembers);
      merged = true;
    }
  }
  clusters.sort((x, y) => x[0] - y[0]);
  return clusters;
}

/**
 * 候选关系生成（抽成独立函数）。
 *
 * 之所以要抽出来：置换零分布下必须**重跑整条流水线**，
 * 候选生成这一步也要用完全相同的阈值重跑一次，
 * 这样零分布与观测统计量才严格同分布（见 findBlocs 的注释）。
 *
 * @returns {number[][]} 候选群（成员为投票者索引），每个至少 2 人
 */
export function candidateClusters(panel, minSharedPivots = 2, minSharedDissent = 3) {
  const profiles = pivotProfiles(panel);
  const coherence = pivotCoherence(panel, profiles);
  const dissentPairs = coDissentPairs(panel);

  const linkedPairs = new Set();
  for (const p of coherence) {
    if (p.shared >= minSharedPivots) {
      linkedPairs.add(`${Math.min(p.v1, p.v2)}:${Math.max(p.v1, p.v2)}`);
    }
  }
  for (const p of dissentPairs) {
    if (p.count >= minSharedDissent) {
      linkedPairs.add(`${Math.min(p.v1, p.v2)}:${Math.max(p.v1, p.v2)}`);
    }
  }
  const V = panel.voters.length;
  return completeLinkageClusters(V, linkedPairs).filter((c) => c.length >= 2);
}

/**
 * 找出投票者中的「 bloc」（系统性地一起行动的投票者群）。
 *
 * 三步：
 *   1. 候选生成 —— 枢轴交集 ≥ minSharedPivots，或同向异议数 ≥ minSharedDissent
 *   2. 完整连接聚类 —— 得到候选群体
 *   3. 随机化确认 —— 组决定性条目数 ≥ minSharedItems 且（族错误率受控的）p < alpha
 *
 * ── 第三步为什么不能"每个候选各做一次独立检验" ──────────────────────
 *
 * 候选群是从**观测数据**里筛出来的（"枢轴看起来相关"才入选）。
 * 于是直接对每个候选单独做检验会同时踩两个坑：
 *
 *   (a) **选择偏差**：入选的候选本来就更"相关"，其检验统计量偏大，
 *       p 值系统性偏小 —— 真·独立投票者也会被判成 bloc。
 *   (b) **多重比较**：同时检验 C 个候选，族错误率 ≈ 1−(1−α)^C，远超 α。
 *
 * 实测（未做修正时）：α=0.05 的名义水平，端到端假阳性率高达 **15.8%**
 * （异质边际独立面板，120 次试验），为名义水平的 3.2 倍。
 * 复现命令：`node scripts/fwer-audit.mjs 120 400`（受控口径 0.8%，未受控口径 15.8%）。
 *
 * ── 解法：max 统计量 + 子集枢转（subset pivoting） ────────────────────
 *
 * 定义一个**作用在数据上的统计量**：
 *
 *     T(data) = max { 组决定性条目数(c) : c ∈ 候选集(data) }
 *
 * 零分布由**条目内置换**生成，并且**每次置换都重跑整条流水线**
 * （候选生成也用同样的阈值）。这样 T(观测) 与 T(置换) 严格同分布，
 * 选择偏差 (a) 和多重比较 (b) 一次性解决。
 *
 *   p_c     = P( T(置换) ≥ obs_c )    ← 子集枢转：允许多个 bloc 同时被确认
 *   p_全局  = P( T(置换) ≥ T(观测) )  = min_c p_c
 *
 * 由于 p_全局 就是"至少误报一个 bloc"的概率，
 * 用 p_c < α 作为确认门槛 ⇒ **族错误率 ≤ α**。
 *
 * @param {object} panel
 * @param {object} [opts]
 * @param {number} [opts.alpha=0.05] 随机化检验显著性水平（族错误率受控）
 * @param {number} [opts.minSharedItems=2] 组决定性条目数下限
 * @param {number} [opts.minSharedPivots=2] 候选关系的枢轴交集下限
 * @param {number} [opts.minSharedDissent=3] 候选关系的同向异议数下限
 * @param {number} [opts.permutations=2000]
 * @param {number} [opts.seed=987654321]
 */
export function findBlocs(panel, opts = {}) {
  const alpha = opts.alpha ?? 0.05;
  const minSharedItems = opts.minSharedItems ?? 2;
  const minSharedPivots = opts.minSharedPivots ?? 2;
  const minSharedDissent = opts.minSharedDissent ?? 3;
  const permutations = Math.max(100, opts.permutations ?? 2000);
  const seed = opts.seed ?? 987654321;

  const profiles = pivotProfiles(panel);
  const coherence = pivotCoherence(panel, profiles);
  const dissentPairs = coDissentPairs(panel);

  // ── 1. 候选关系 ──
  const linkedPairs = new Set();
  const linkReasons = new Map();
  const addLink = (a, b, reason) => {
    const key = `${Math.min(a, b)}:${Math.max(a, b)}`;
    if (!linkedPairs.has(key)) {
      linkedPairs.add(key);
      linkReasons.set(key, reason);
    }
  };

  for (const p of coherence) {
    if (p.shared >= minSharedPivots) {
      addLink(p.v1, p.v2, `枢轴交集 ${p.shared} 条`);
    }
  }
  for (const p of dissentPairs) {
    if (p.count >= minSharedDissent) {
      addLink(p.v1, p.v2, `同向异议 ${p.count} 条`);
    }
  }

  // ── 2. 完整连接聚类 ──
  const V = panel.voters.length;
  const candidates = completeLinkageClusters(V, linkedPairs).filter((c) => c.length >= 2);

  // ── 3. 随机化确认（max 统计量 + 子集枢转） ──
  // 一次置换，四件事同时算完（共享同一批随机面板，省掉 3/4 的开销）：
  //   1) 置换面板上**重跑候选生成**得到的 max 组决定性条目数 → 主检验零分布
  //   2) 观测候选在置换面板上的共享盲区条目数 → 支撑证据零分布
  //   3) 观测候选在置换面板上的同向异议条目数 → 支撑证据零分布
  const observedDecisive = candidates.map((m) => groupDecisiveItems(panel, m));
  const maxObserved = observedDecisive.reduce((s, d) => Math.max(s, d.length), 0);

  const nullMax = [];
  const nullOpposition = candidates.map(() => []);
  const nullDissent = candidates.map(() => []);

  const rng = xorshift32(seed ^ 0x9e3779b9);
  for (let r = 0; r < permutations; r++) {
    const permuted = withinItemPermutation(panel, rng);
    const permutedCandidates = candidateClusters(permuted, minSharedPivots, minSharedDissent);
    let mx = 0;
    for (const c of permutedCandidates) {
      const n = groupDecisiveItems(permuted, c).length;
      if (n > mx) mx = n;
    }
    nullMax.push(mx);
    for (let ci = 0; ci < candidates.length; ci++) {
      nullOpposition[ci].push(countOppositionItems(permuted, candidates[ci]).length);
      nullDissent[ci].push(countCoDissentItems(permuted, candidates[ci]).length);
    }
  }
  nullMax.sort((a, b) => a - b);
  const geCount = (arr, x) => {
    let n = 0;
    for (const v of arr) if (v >= x) n++;
    return n;
  };
  const quantile = (arr, p) =>
    arr.length === 0 ? 0 : arr[Math.min(arr.length - 1, Math.floor(p * arr.length))];
  const globalPValue = (1 + geCount(nullMax, maxObserved)) / (permutations + 1);

  const blocs = [];
  const rejected = [];
  for (let ci = 0; ci < candidates.length; ci++) {
    const members = candidates[ci];
    const dec = observedDecisive[ci];
    const decisiveCount = dec.length;

    const oppObserved = countOppositionItems(panel, members);
    const disObserved = countCoDissentItems(panel, members);

    // 主检验 p 值：与 max 统计量的零分布比较（族错误率受控）
    const pValue = (1 + geCount(nullMax, decisiveCount)) / (permutations + 1);
    // 支撑证据 p 值：条件在**观测候选**上的条目内置换零分布
    const oppositionPValue = (1 + geCount(nullOpposition[ci], oppObserved.length)) / (permutations + 1);
    const dissentPValue = (1 + geCount(nullDissent[ci], disObserved.length)) / (permutations + 1);

    const marginal = labelMarginal(panel);
    const perItemNull = exchangeableOppositionProb(marginal, members.length, panel.voters.length);
    const oppositionPValueExchangeable = binomialTail(oppObserved.length, panel.items.length, perItemNull);

    const sharedAnomalies = oppObserved.length + disObserved.length;
    const evidence = {
      members: members.map((v) => panel.voters[v]),
      decisiveItems: dec.map((x) => x.item),
      decisiveCount,
      pValue,
      globalPValue,
      nullMedian: quantile(nullMax, 0.5),
      nullP95: quantile(nullMax, 0.95),
      nullMax: nullMax.length ? nullMax[nullMax.length - 1] : 0,
      sharedBlindItems: oppObserved.map((x) => x.item),
      sharedBlindCount: oppObserved.length,
      oppositionPValue,
      oppositionPValueExchangeable,
      perItemNull,
      coDissentItems: disObserved.map((x) => x.item),
      coDissentCount: disObserved.length,
      dissentPValue,
      sharedAnomalies,
      replications: permutations,
    };

    if (decisiveCount >= minSharedItems && pValue < alpha) {
      blocs.push({
        id: -1,
        members,
        size: members.length,
        memberNames: members.map((v) => panel.voters[v]),
        evidence,
        confirmed: true,
      });
    } else {
      rejected.push({
        members: members.map((v) => panel.voters[v]),
        sharedAnomalies,
        decisiveCount,
        pValue,
        reason: decisiveCount < minSharedItems
          ? `组决定性条目 ${decisiveCount} 条 < ${minSharedItems}`
          : `随机化检验未通过（p=${pValue.toExponential(2)} ≥ ${alpha}，族错误率受控）`,
        evidence,
      });
    }
  }

  // 未被确认的候选成员回到独立池
  const confirmedMembers = new Set();
  for (const b of blocs) for (const v of b.members) confirmedMembers.add(v);
  const rejectedMembers = new Set();
  for (const r of rejected) {
    for (const name of r.members) {
      const v = panel.voters.indexOf(name);
      if (v >= 0) rejectedMembers.add(v);
    }
  }

  const all = [];
  for (const b of blocs) all.push(b);
  for (let v = 0; v < V; v++) {
    if (!confirmedMembers.has(v) && !rejectedMembers.has(v)) {
      all.push({
        id: -1,
        members: [v],
        size: 1,
        memberNames: [panel.voters[v]],
        evidence: null,
        confirmed: true,
      });
    }
  }
  for (const r of rejected) {
    for (const name of r.members) {
      const v = panel.voters.indexOf(name);
      all.push({
        id: -1,
        members: [v],
        size: 1,
        memberNames: [panel.voters[v]],
        evidence: null,
        confirmed: true,
      });
    }
  }

  all.sort(byKeys((c) => -c.size, (c) => c.members[0]));
  all.forEach((c, i) => { c.id = i; });

  return {
    blocs: all,
    confirmed: all.filter((b) => b.size > 1),
    rejected,
    profiles,
    coherence,
    dissentPairs,
    globalPValue,
    maxObserved,
    nullDistribution: {
      median: quantile(nullMax, 0.5),
      p95: quantile(nullMax, 0.95),
      max: nullMax.length ? nullMax[nullMax.length - 1] : 0,
      replications: permutations,
    },
    linkedPairs: [...linkedPairs].map((k) => {
      const [a, b] = k.split(':').map(Number);
      return { v1: panel.voters[a], v2: panel.voters[b], reason: linkReasons.get(k) };
    }),
  };
}

/* ───────────────────────── 有效样本量 ───────────────────────── */

/**
 * 有效样本量 n_eff。
 *
 * 一个 bloc 只算 **1 个独立单元** —— bloc 内的投票者提供的是同一份证据。
 * bloc 内部的额外成员贡献**部分冗余信息**：
 *
 *   contribution(bloc) = 1 + (size − 1) · ρ̄
 *
 * 其中 ρ̄ 是 bloc 内部两两**枢轴 Jaccard** 的均值（决策层面的同向程度，
 * 不是一致率 —— 一致率会被简单条目稀释，理由见文件头「设计一」）。
 *
 *   nEffIndependent = bloc 数量   ← 真正的"几份独立证据"
 *   nEff            = Σ contribution ← 信息量折算
 *   redundancy      = 1 − nEffIndependent / V
 */
export function effectiveSampleSize(panel, blocs, coherence = null) {
  const coh = coherence || pivotCoherence(panel, pivotProfiles(panel));
  const jaccardOf = (a, b) => {
    const p = coh.find((x) => x.v1 === Math.min(a, b) && x.v2 === Math.max(a, b));
    return p ? p.jaccard : 0;
  };

  const clusters = blocs.map((b) => {
    let rho = 0;
    if (b.size > 1) {
      let sum = 0;
      let cnt = 0;
      for (let i = 0; i < b.size; i++) {
        for (let j = i + 1; j < b.size; j++) {
          sum += jaccardOf(b.members[i], b.members[j]);
          cnt++;
        }
      }
      rho = cnt > 0 ? sum / cnt : 0;
    }
    return {
      ...b,
      rho,
      contribution: b.size === 1 ? 1 : 1 + (b.size - 1) * Math.max(0, rho),
      independentUnits: 1,
    };
  });

  const V = panel.voters.length;
  const nEff = clusters.reduce((s, c) => s + c.contribution, 0);
  const nEffIndependent = blocs.length;
  return {
    rawVoters: V,
    blocCount: blocs.length,
    nEff,
    nEffIndependent,
    redundancy: V > 0 ? 1 - nEffIndependent / V : 0,
    clusters,
  };
}

/**
 * 把投票者按 bloc 折算成"加权票"。
 * 同 bloc 的投票者共享 1 票权重（按 1/size 分摊），消除冗余投票的放大效应。
 */
export function blocWeights(panel, blocs) {
  const V = panel.voters.length;
  const weights = new Array(V).fill(0);
  const perBloc = [];
  for (const b of blocs) {
    const w = 1 / b.size;
    for (const v of b.members) weights[v] = w;
    perBloc.push({
      id: b.id,
      size: b.size,
      weightPerMember: w,
      totalWeight: 1,
      memberNames: b.memberNames,
    });
  }
  return { weights, perBloc };
}

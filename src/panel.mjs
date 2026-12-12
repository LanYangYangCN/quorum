/**
 * panel.mjs — 面板（panel）数据模型的纯叶子模块
 *
 * 面板 = 一组「投票者」（voter）对一批「条目」（item）给出的「标签」（label）。
 * 例：3 个 LLM judge 对 200 条轨迹各判 "faulty" / "clean"。
 *
 * 本模块只做数据规范化与合法性检查，不 import 任何其它内部模块。
 */

/**
 * 标签规范化：把用户输入的各种写法折叠成稳定的比较键。
 * " Yes " / "yes" / "YES" → "yes"
 * 但保留原样到 display，便于报告展示。
 */
export function normalizeLabel(raw) {
  if (raw === null || raw === undefined) return { key: '', display: '', empty: true };
  if (typeof raw === 'boolean') {
    const key = raw ? 'true' : 'false';
    return { key, display: key, empty: false };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { key: '', display: String(raw), empty: true };
    return { key: String(raw), display: String(raw), empty: false };
  }
  const s = String(raw);
  const key = s.trim().toLowerCase();
  return { key, display: s.trim(), empty: key.length === 0 };
}

/**
 * 判断一个对象是不是**已经构建好的 panel**。
 *
 * 为什么需要这个：
 *   buildPanel(panel) 会把 panel 的内部字段（items / voters / labels / votes …）
 *   当成"宽表"重新解析一遍 —— 因为宽表分支走的是 Object.entries(input)，
 *   而 panel.items 是一个数组，每个元素又被当成一行……
 *   结果是**每个条目变成一个投票者**：5 个投票者的面板会变成 20 个投票者。
 *   这个 bug 极隐蔽 —— 它不报错，只是让所有数字都变得毫无意义。
 *
 * 判据用 panel 独有的结构特征（votes 是二维数组 + labelIndex 是 Map），
 * 而不是加一个 isPanel 标记位 —— 标记位在跨模块传递时容易丢。
 */
export function isPanel(x) {
  return !!x
    && typeof x === 'object'
    && Array.isArray(x.items)
    && Array.isArray(x.voters)
    && Array.isArray(x.labels)
    && Array.isArray(x.votes)
    && x.labelIndex instanceof Map
    && x.itemIndex instanceof Map
    && x.voterIndex instanceof Map;
}

/**
 * 从原始对象构造面板。
 *
 * 支持两种输入形态：
 *  A) 长表（long）：[{ item, voter, label }, ...]
 *  B) 宽表（wide）：{ itemId: { voterId: label, ... }, ... }
 *  C) **已构建的 panel**：原样返回（幂等）
 *
 * @param {Array|Object} input
 * @param {object} [opts]
 * @param {string[]} [opts.labels] 期望的标签集合；不传则从数据推导
 * @returns {object} panel
 */
export function buildPanel(input, opts = {}) {
  // 幂等：已经是 panel 就原样返回，避免把内部结构当宽表重新解析
  if (isPanel(input)) {
    if (Array.isArray(opts.labels) && opts.labels.length > 0) {
      const want = opts.labels.map((l) => normalizeLabel(l).key).filter(Boolean);
      const have = input.labels;
      const same = want.length === have.length && want.every((l) => have.includes(l));
      if (!same) {
        throw new Error(
          `传入的 panel 标签集 [${have.join(', ')}] 与指定的 --labels [${want.join(', ')}] 不一致。` +
          '已构建的 panel 不能靠 --labels 改标签集 —— 请直接构造面板时指定。',
        );
      }
    }
    return input;
  }

  const records = [];
  if (Array.isArray(input)) {
    for (const r of input) records.push(r);
  } else if (input && typeof input === 'object') {
    for (const [itemId, row] of Object.entries(input)) {
      if (!row || typeof row !== 'object') continue;
      for (const [voterId, label] of Object.entries(row)) {
        records.push({ item: itemId, voter: voterId, label });
      }
    }
  } else {
    throw new TypeError('panel 输入必须是数组或对象');
  }

  const itemIds = new Set();
  const voterIds = new Set();
  const labelKeys = new Set();
  const displayByKey = new Map();
  const cells = [];

  for (const [idx, r] of records.entries()) {
    if (!r || typeof r !== 'object') {
      throw new TypeError(`第 ${idx + 1} 条记录不是对象`);
    }
    const item = r.item ?? r.itemId ?? r.item_id;
    const voter = r.voter ?? r.voterId ?? r.voter_id ?? r.judge;
    if (item === undefined || item === null || String(item).trim() === '') {
      throw new TypeError(`第 ${idx + 1} 条记录缺少 item 字段`);
    }
    if (voter === undefined || voter === null || String(voter).trim() === '') {
      throw new TypeError(`第 ${idx + 1} 条记录缺少 voter 字段`);
    }
    if (!('label' in r)) {
      throw new TypeError(`第 ${idx + 1} 条记录缺少 label 字段`);
    }
    const itemId = String(item);
    const voterId = String(voter);
    const { key, display, empty } = normalizeLabel(r.label);
    if (empty) {
      throw new TypeError(`第 ${idx + 1} 条记录的 label 为空`);
    }
    itemIds.add(itemId);
    voterIds.add(voterId);
    if (!labelKeys.has(key)) {
      labelKeys.add(key);
      displayByKey.set(key, display);
    }
    cells.push({ itemId, voterId, labelKey: key });
  }

  const items = [...itemIds].sort();
  const voters = [...voterIds].sort();
  const itemIndex = new Map(items.map((v, i) => [v, i]));
  const voterIndex = new Map(voters.map((v, i) => [v, i]));

  let labels;
  if (Array.isArray(opts.labels) && opts.labels.length > 0) {
    const seen = new Set();
    labels = [];
    for (const l of opts.labels) {
      const { key, display } = normalizeLabel(l);
      if (key === '' || seen.has(key)) continue;
      seen.add(key);
      labels.push(key);
      if (!displayByKey.has(key)) displayByKey.set(key, display);
    }
  } else {
    labels = [...labelKeys].sort();
  }
  const labelIndex = new Map(labels.map((v, i) => [v, i]));

  // 重复投票检测：同一 (item, voter) 出现多次 → 冲突
  const seenCell = new Map();
  const duplicates = [];
  for (const c of cells) {
    const key = `${c.itemId}\x00${c.voterId}`;
    if (seenCell.has(key)) {
      const prev = seenCell.get(key);
      if (prev !== c.labelKey) {
        duplicates.push({
          item: c.itemId,
          voter: c.voterId,
          first: prev,
          second: c.labelKey,
        });
      }
    }
    seenCell.set(key, c.labelKey);
  }

  // votes[itemIdx][voterIdx] = labelIdx，缺失为 -1
  const votes = items.map(() => voters.map(() => -1));
  for (const c of cells) {
    const li = labelIndex.get(c.labelKey);
    if (li === undefined) continue; // 不在期望标签集合内 → 视为未投票
    votes[itemIndex.get(c.itemId)][voterIndex.get(c.voterId)] = li;
  }

  return {
    items,
    voters,
    labels,
    labelIndex,
    itemIndex,
    voterIndex,
    displayByKey,
    votes,
    duplicates,
    cellCount: cells.length,
  };
}

/**
 * 面板基础统计。
 */
export function panelStats(panel) {
  const { items, voters, labels, votes } = panel;
  let answered = 0;
  const perVoter = voters.map(() => 0);
  const perItem = items.map(() => 0);
  const perLabel = labels.map(() => 0);
  for (let i = 0; i < items.length; i++) {
    for (let v = 0; v < voters.length; v++) {
      const l = votes[i][v];
      if (l >= 0) {
        answered++;
        perVoter[v]++;
        perItem[i]++;
        perLabel[l]++;
      }
    }
  }
  // 每个条目的投票数分布
  // 注意区分两个概念：
  //   fullyAnsweredItems —— 所有投票者都**作答**了（不代表答案一致）
  //   unanimousItems      —— 所有投票者都作答且给出**同一个标签**
  const fullyAnsweredItems = perItem.filter((n) => n === voters.length).length;
  const singleVoterItems = perItem.filter((n) => n === 1).length;
  let unanimousItems = 0;
  for (let i = 0; i < items.length; i++) {
    const row = votes[i];
    if (perItem[i] !== voters.length) continue;
    const first = row[0];
    if (row.every((l) => l === first)) unanimousItems++;
  }
  return {
    itemCount: items.length,
    voterCount: voters.length,
    labelCount: labels.length,
    cellCount: panel.cellCount,
    answeredCells: answered,
    density: items.length * voters.length === 0
      ? 0
      : answered / (items.length * voters.length),
    perVoterAnswers: perVoter,
    perItemAnswers: perItem,
    perLabelCounts: perLabel,
    fullyAnsweredItems,
    unanimousItems,
    singleVoterItems,
    duplicateConflicts: panel.duplicates.length,
  };
}

/**
 * 找出「有分歧」的条目（不同投票者给出不同标签）。
 */
export function contestedItems(panel) {
  const out = [];
  for (let i = 0; i < panel.items.length; i++) {
    const seen = new Set();
    let answered = 0;
    for (let v = 0; v < panel.voters.length; v++) {
      const l = panel.votes[i][v];
      if (l >= 0) {
        seen.add(l);
        answered++;
      }
    }
    if (seen.size > 1) {
      out.push({ item: panel.items[i], itemIndex: i, distinctLabels: seen.size, answered });
    }
  }
  return out;
}

/**
 * 面板的「多数票」基线聚合（不做任何相关性修正）。
 * 这是本项目要改进的基线。
 */
export function majorityVote(panel, itemIndex) {
  const counts = new Map();
  let answered = 0;
  for (let v = 0; v < panel.voters.length; v++) {
    const l = panel.votes[itemIndex][v];
    if (l < 0) continue;
    answered++;
    counts.set(l, (counts.get(l) || 0) + 1);
  }
  if (answered === 0) {
    return { label: null, labelIndex: -1, votes: 0, answered: 0, tied: false, share: 0, counts: [] };
  }
  const sorted = [...counts.entries()].sort((a, b) => (b[1] - a[1]) || (a[0] - b[0]));
  const top = sorted[0];
  const tied = sorted.length > 1 && sorted[1][1] === top[1];
  return {
    label: tied ? null : panel.labels[top[0]],
    labelIndex: tied ? -1 : top[0],
    votes: top[1],
    answered,
    tied,
    share: top[1] / answered,
    counts: sorted.map(([li, n]) => ({ label: panel.labels[li], labelIndex: li, votes: n })),
  };
}

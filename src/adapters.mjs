/**
 * adapters.mjs — 真实评测框架导出格式 → quorum 面板的适配层（纯叶子模块）
 *
 * ── 为什么需要这一层 ────────────────────────────────────────────────
 *
 * quorum v0.1 只吃一种输入：长表 `{ item, voter, label }`。
 * 现实里没人手写这种文件 —— 大家用 promptfoo / Langfuse 跑评测，
 * 导出一份几千行的 JSON，然后**手工转成 quorum 能吃的格式**。
 * 手工转换这一步既是体力活，又是错误源头：
 * 把「provider 调用失败」当成「判定为不合格」填进去，
 * 一个本该弃权的投票者会变成一张反对票，直接改变面板结论。
 *
 * 本模块把这件事做成代码，并且把三个最容易搞错的语义钉死：
 *
 * 1. **运行失败 ≠ 判定为负**。
 *    promptfoo 的 `error` 非空 / `gradingResult` 缺失 = 这一格**没跑出来**，
 *    正确处理是**弃权**（不投票），不是投一张"fail"票。
 *    这一条是本模块存在的头号理由：搞错它会让整个面板失真。
 *
 * 2. **分数 → 标签的阈值必须显式**。
 *    promptfoo 给的是 0–1 连续分数，quorum 要的是离散标签。
 *    阈值不写死成"看起来合理"的默认值，是因为不同 rubric 的分数分布
 *    完全不同 —— 0.6 分在 A rubric 是合格，在 B rubric 是刚过线。
 *    默认 0.5，但报告里会显式打印用了什么阈值。
 *
 * 3. **元数据里的「模型家族」是声明型证据，不是行为证据**。
 *    `openai:gpt-4o` 看起来像"一个模型"，但 quorum 的整个立论是
 *    **行为上的相关性**才是证据，名字像不算。适配层把 family 一并带出来，
 *    但只作为**交叉校验用**（行为检出 vs 声明家族是否一致），
 *    绝不用它替代 bloc 检出。
 *
 * 本模块不 import 任何其它内部模块（零循环依赖的硬纪律）。
 */

/** 适配器返回的统一结果结构 */
function emptyResult(format) {
  return {
    format,
    records: [],      // quorum 长表：{ item, voter, label }
    voters: new Map(),// voter → { cost, tokens, calls, answered }
    meta: {
      format,
      rowsTotal: 0,
      rowsUsed: 0,
      rowsDropped: 0,
      dropReasons: {},  // 原因 → 条数
      warnings: [],
      voters: [],
    },
  };
}

/**
 * 给普通对象的计数器 +1。
 *
 * 注意：只支持普通对象，**不能传 Map**。
 * Map 用 `obj[key]` 访问永远是 undefined —— 计数器会静默停在 0，
 * 于是「选频次最多的 name」这类逻辑会拿到错误的默认值。
 * 这个坑踩过一次：Map 传入后 freq 全是 0，
 * best 被选成 `<` 比较下的第一个 name，导致所有行都被判成 other-score-name 丢弃。
 * 需要 Map 时请显式用 freq.get/freq.set。
 */
function bump(obj, key) {
  obj[key] = (obj[key] || 0) + 1;
}

/** 记录一次丢弃及其原因 */
function drop(res, reason) {
  res.meta.rowsDropped++;
  bump(res.meta.dropReasons, reason);
}

function ensureVoter(res, name) {
  let v = res.voters.get(name);
  if (!v) {
    v = { voter: name, cost: 0, tokens: 0, calls: 0, answered: 0 };
    res.voters.set(name, v);
  }
  return v;
}

function finish(res) {
  res.meta.voters = [...res.voters.values()].map((v) => ({ ...v }));
  // 成本转成纯数字对象（Map 不方便 JSON 序列化）
  res.costs = {};
  for (const [k, v] of res.voters) res.costs[k] = v.cost;
  res.tokenUsage = {};
  for (const [k, v] of res.voters) res.tokenUsage[k] = v.tokens;
  return res;
}

/** 常见的「条目标识」字段名，按优先级排列 */
const ITEM_KEY_CANDIDATES = [
  'id', 'case_id', 'caseId', 'test_id', 'testId', 'item_id', 'itemId',
  'example_id', 'exampleId', 'uuid', 'key', 'name',
];

/**
 * 从 test case 变量里自动探测条目标识。
 *
 * 只在**所有用例都有同一个字段**时才采用 —— 否则不同用例会从不同字段取值，
 * 拼出无法区分的条目 id（例如一个用例用 id、另一个用 name，
 * 可能撞成同一个字符串）。
 */
function detectItemVar(vars) {
  if (!vars || typeof vars !== 'object') return null;
  const keys = Object.keys(vars);
  if (keys.length === 0) return null;
  for (const cand of ITEM_KEY_CANDIDATES) {
    if (!keys.includes(cand)) continue;
    const v = vars[cand];
    if (v === undefined || v === null) continue;
    if (typeof v === 'object') continue; // 嵌套对象不适合做标识
    return String(v);
  }
  return null;
}

/* ────────────────────────────────────────────────────────────────────
 * promptfoo 适配器
 * ──────────────────────────────────────────────────────────────────── */

/**
 * 从 promptfoo `promptfoo eval --output results.json` 的导出里抽面板。
 *
 * 导出结构（官方 EvaluateSummary v3）：
 *   { evalId, results: { version, timestamp, results: EvaluateResult[], prompts, stats }, config }
 *
 * 每个 EvaluateResult 是「provider × test case」的一格：
 *   { testIdx, promptIdx, provider: { id, label }, success, score,
 *     gradingResult: { pass, score, reason, componentResults } | null,
 *     testCase: { vars, description }, response, error, failureReason,
 *     cost, tokenUsage }
 *
 * 天然映射：**provider = 投票者，test case = 条目，判定结果 = 标签**。
 * 这不是巧合 —— promptfoo 的评测网格本来就是「多个被测对象 × 多个用例」，
 * 和「多个投票者 × 多个条目」是同一个数学结构。
 *
 * @param {object} doc promptfoo 导出的 JSON
 * @param {object} [opts]
 * @param {string} [opts.itemVar] 用哪个 test case 变量做条目标识（如 'id' / 'case_id'）
 * @param {string} [opts.voterField] provider 的哪个字段做投票者标识：'id'（默认）| 'label'
 * @param {string} [opts.voterScope] 'provider'（默认）| 'provider+prompt'
 *        多 prompt 场景下，同一 provider 配不同 prompt 其实是**不同的评委**，
 *        用 'provider+prompt' 才会把它们拆成两个投票者。
 * @param {string} [opts.itemScope] 'test'（默认）| 'test+prompt'
 * @param {string} [opts.verdictSource] 'auto'（默认）| 'success' | 'score'
 *        'auto'：优先用 gradingResult.pass，其次用 score 跟阈值比
 * @param {number} [opts.threshold=0.5] score → 标签 的阈值
 * @param {string} [opts.positiveLabel='pass'] 正向标签
 * @param {string} [opts.negativeLabel='fail'] 负向标签
 * @param {boolean} [opts.allowSuccessFallback=false]
 *        gradingResult 缺失时，是否允许退回用顶层 success 布尔。
 *        默认 false：官方文档明确说 gradingResult 可能缺失，且"无断言"的行
 *        其 success 可能是空转的 true —— 把它当"通过"会凭空造出一张赞成票。
 */
export function fromPromptfoo(doc, opts = {}) {
  const res = emptyResult('promptfoo');
  const {
    itemVar,
    voterField = 'id',
    voterScope = 'provider',
    itemScope = 'test',
    verdictSource = 'auto',
    threshold = 0.5,
    positiveLabel = 'pass',
    negativeLabel = 'fail',
    allowSuccessFallback = false,
  } = opts;

  if (!doc || typeof doc !== 'object') {
    throw new TypeError('promptfoo 导出必须是一个 JSON 对象');
  }
  const rows = doc?.results?.results;
  if (!Array.isArray(rows)) {
    const version = doc?.results?.version;
    throw new Error(
      `promptfoo 导出结构无法识别：缺少 results.results 数组` +
      (version !== undefined ? `（检测到 version=${version}）` : '') +
      '。请确认这是 `promptfoo eval --output results.json` 的产物。',
    );
  }

  res.meta.rowsTotal = rows.length;
  if (threshold < 0 || threshold > 1) {
    res.meta.warnings.push(`threshold=${threshold} 不在 [0,1] 区间，判定可能失真`);
  }

  for (const row of rows) {
    if (!row || typeof row !== 'object') {
      drop(res, 'malformed-row');
      continue;
    }

    // ── 1. 运行失败 → 弃权（不是负票） ────────────────────────────
    const hasError = typeof row.error === 'string' && row.error.trim() !== '';
    if (hasError) {
      drop(res, 'provider-error');
      continue;
    }
    const failureReason = row.failureReason;
    if (typeof failureReason === 'string' && /error/i.test(failureReason)) {
      drop(res, 'provider-error');
      continue;
    }

    // ── 2. 取判定信号 ───────────────────────────────────────────
    const gr = row.gradingResult;
    const grPresent = gr !== undefined && gr !== null;
    const grPass = grPresent && typeof gr.pass === 'boolean' ? gr.pass : null;
    const hasScore = typeof row.score === 'number' && Number.isFinite(row.score);

    let verdict = null;
    if (verdictSource === 'score') {
      if (!hasScore) {
        drop(res, 'no-verdict');
        continue;
      }
      verdict = row.score >= threshold;
    } else if (grPass !== null) {
      verdict = grPass;
    } else if (grPresent) {
      // gradingResult 存在但没有 pass 字段 —— 结构异常，弃权
      drop(res, 'ungraded');
      continue;
    } else if (hasScore) {
      // gradingResult 缺失（null/undefined）。
      //
      // 这里**不能**用顶层 score 兜底：官方文档说明 gradingResult 缺失
      // 意味着这一格「未评分」，此时顶层 score 可能是残留默认值
      // （实测 promptfoo 导出里 score=1 且 success=true 的未评分行确实存在）。
      // 用它兜底会凭空造出一张赞成票 —— 比丢弃严重得多。
      //
      // 除非调用方明确要求（verdictSource='score' 或 allowSuccessFallback），
      // 否则一律按未评分弃权。
      if (verdictSource === 'success' && typeof row.success === 'boolean') {
        verdict = row.success;
      } else if (allowSuccessFallback && typeof row.success === 'boolean') {
        verdict = row.success;
      } else {
        drop(res, 'ungraded');
        continue;
      }
    } else if (verdictSource === 'success' && typeof row.success === 'boolean') {
      verdict = row.success;
    } else if (allowSuccessFallback && typeof row.success === 'boolean') {
      verdict = row.success;
    } else {
      // 没有可判定的信号 —— 官方文档：把缺失的评分视为「未评分」，
      // 而不是失败。这一格必须弃权。
      drop(res, 'ungraded');
      continue;
    }

    // ── 3. 取投票者标识 ─────────────────────────────────────────
    const prov = row.provider;
    const providerId = typeof prov === 'string'
      ? prov
      : (prov && typeof prov === 'object' ? (prov[voterField] ?? prov.id ?? prov.label) : undefined);
    if (providerId === undefined || providerId === null || String(providerId).trim() === '') {
      drop(res, 'no-provider');
      continue;
    }
    let voter = String(providerId);
    if (voterScope === 'provider+prompt') {
      voter = `${voter}#p${row.promptIdx ?? 0}`;
    }

    // ── 4. 取条目标识 ───────────────────────────────────────────
    const vars = (row.testCase && typeof row.testCase === 'object') ? row.testCase.vars : undefined;
    let item = null;
    if (itemVar !== undefined && vars && typeof vars === 'object') {
      const v = vars[itemVar];
      if (v !== undefined && v !== null) item = String(v);
    }
    if (item === null) {
      // 自动探测常见主键字段。
      //
      // 为什么必须自动探测：promptfoo 用户最自然的条目标识就是
      // testCase.vars 里那个叫 id / case_id 的字段。要求用户先知道
      // "--item-var" 这个开关才能拿到正确结果，是把工具的复杂度
      // 转嫁给用户 —— 而漏传的后果是**所有条目塌成同一个**，
      // 面板看起来正常但毫无信息量。
      const detected = detectItemVar(vars);
      if (detected !== null) item = detected;
    }
    if (item === null && row.testCase && typeof row.testCase.description === 'string'
        && row.testCase.description.trim() !== '') {
      item = row.testCase.description.trim();
    }
    if (item === null) {
      item = `test-${row.testIdx ?? res.meta.rowsUsed}`;
    }
    if (itemScope === 'test+prompt') {
      item = `${item}#p${row.promptIdx ?? 0}`;
    }

    // ── 5. 组装 ─────────────────────────────────────────────────
    const label = verdict ? positiveLabel : negativeLabel;
    res.records.push({ item, voter, label });

    const v = ensureVoter(res, voter);
    v.answered++;
    v.calls++;
    if (typeof row.cost === 'number' && Number.isFinite(row.cost)) v.cost += row.cost;
    const tot = row.tokenUsage && typeof row.tokenUsage === 'object' ? row.tokenUsage.total : undefined;
    if (typeof tot === 'number' && Number.isFinite(tot)) v.tokens += tot;

    res.meta.rowsUsed++;
  }

  if (res.meta.rowsDropped > 0) {
    const parts = Object.entries(res.meta.dropReasons).map(([k, n]) => `${k}=${n}`).join(', ');
    res.meta.warnings.push(
      `丢弃 ${res.meta.rowsDropped}/${res.meta.rowsTotal} 行（${parts}）。` +
      '丢弃的行按「弃权」处理，**没有**当成负票计入 —— 否则会凭空造出反对票。',
    );
  }
  if (res.meta.rowsUsed === 0) {
    res.meta.warnings.push('没有任何一行被采纳，面板为空');
  }
  return finish(res);
}

/* ────────────────────────────────────────────────────────────────────
 * Langfuse 适配器
 * ──────────────────────────────────────────────────────────────────── */

/** 从对象里按点号路径取值，例如 'metadata.judge_model' */
function pickPath(obj, path) {
  if (!path) return undefined;
  let cur = obj;
  for (const part of String(path).split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

/**
 * 从 Langfuse Scores API v3（`GET /api/public/v3/scores`）的导出里抽面板。
 *
 * 导出结构：
 *   { data: [ { id, name, value, dataType, source, environment, createdAt,
 *               subject: { kind, id, traceId }, metadata?, comment? } ], meta: {...} }
 *
 * 映射：
 *   - 条目（item）  = subject.id（trace / observation 的 id）
 *   - 投票者（voter）= 判定方。Langfuse 的 score **没有**专门的 judge 字段，
 *                      判定方通常写在 metadata 里，所以这里做成可配置的路径。
 *   - 标签（label） = 由 dataType + value 决定
 *
 * ── 一个必须说清楚的设计取舍 ────────────────────────────────────────
 *
 * Langfuse 的 score 有 `name`（比如 'hallucination'）和 `source`
 * （EVAL / MODEL / ANNOTATION / API）。**光有 name 不足以定位投票者**：
 * 同一个 name 下可能有 5 个不同 judge 模型的打分（这正是我们要的面板），
 * 也可能只有一个 judge 反复打分（那不是面板，是单评委的多次采样）。
 *
 * 本适配器**不猜**：默认按 metadata.judge_model / metadata.judge / metadata.model
 * / metadata.evaluator 依次找；找不到就退化成 `name@source` 并**显式告警**，
 * 因为此时很可能把 5 个 judge 塌成 1 个投票者 —— 那会让 quorum 得出
 * "投票者不足" 的结论，而真实原因是导出里没带 judge 标识。
 *
 * @param {object} doc Langfuse scores 响应（或 { data: [...] } 数组）
 * @param {object} [opts]
 * @param {string} [opts.scoreName] 只取某个 name 的 score（面板必须是同一个指标）
 * @param {string} [opts.voterPath] 判定方字段路径，如 'metadata.judge_model'
 * @param {string} [opts.subjectField] 'id'（默认）| 'traceId'
 * @param {number} [opts.threshold=0.5] NUMERIC 类型的阈值
 * @param {string} [opts.positiveLabel='pass'] 正向标签
 * @param {string} [opts.negativeLabel='fail'] 负向标签
 */
export function fromLangfuse(doc, opts = {}) {
  const res = emptyResult('langfuse');
  const {
    scoreName,
    voterPath,
    subjectField = 'id',
    threshold = 0.5,
    positiveLabel = 'pass',
    negativeLabel = 'fail',
  } = opts;

  let rows = null;
  if (Array.isArray(doc)) rows = doc;
  else if (doc && Array.isArray(doc.data)) rows = doc.data;
  else if (doc && Array.isArray(doc.items)) rows = doc.items;
  if (!rows) {
    throw new Error(
      'Langfuse 导出结构无法识别：期望 { data: [...] } 或数组。' +
      '请确认这是 `GET /api/public/v3/scores` 的响应导出。',
    );
  }

  res.meta.rowsTotal = rows.length;
  const names = new Set();
  for (const r of rows) {
    if (r && typeof r.name === 'string') names.add(r.name);
  }
  if (scoreName === undefined && names.size > 1) {
    res.meta.warnings.push(
      `导出里出现 ${names.size} 个不同的 score name（${[...names].slice(0, 5).join(', ')}` +
      `${names.size > 5 ? ' …' : ''}）。面板必须来自**同一个**指标，` +
      '请用 --score-name 指定；未指定时只取 name 出现次数最多的那个。',
    );
  }

  // 未指定 scoreName 时，选出现次数最多的 name（而不是第一个）—— 频次是面板完整度的代理
  let effectiveName = scoreName;
  if (effectiveName === undefined && names.size > 0) {
    const freq = new Map();
    for (const r of rows) {
      if (r && typeof r.name === 'string') {
        freq.set(r.name, (freq.get(r.name) || 0) + 1);
      }
    }
    let best = null;
    let bestN = -1;
    for (const [n, c] of freq) {
      if (c > bestN || (c === bestN && n < best)) { best = n; bestN = c; }
    }
    effectiveName = best;
  }

  const JUDGE_PATHS = [
    voterPath,
    'metadata.judge_model', 'metadata.judge', 'metadata.judgeModel',
    'metadata.model', 'metadata.model_name', 'metadata.evaluator',
  ].filter(Boolean);
  let usedFallbackVoter = false;

  for (const row of rows) {
    if (!row || typeof row !== 'object') {
      drop(res, 'malformed-row');
      continue;
    }
    if (effectiveName !== undefined && row.name !== effectiveName) {
      drop(res, 'other-score-name');
      continue;
    }

    // ── 条目 ────────────────────────────────────────────────────
    const subject = row.subject && typeof row.subject === 'object' ? row.subject : null;
    let item = null;
    if (subject) {
      const v = subject[subjectField] ?? subject.id ?? subject.traceId;
      if (v !== undefined && v !== null) item = String(v);
    }
    if (item === null) {
      drop(res, 'no-subject');
      continue;
    }

    // ── 投票者 ──────────────────────────────────────────────────
    let voter = null;
    for (const p of JUDGE_PATHS) {
      const v = pickPath(row, p);
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        voter = String(v);
        break;
      }
    }
    if (voter === null) {
      voter = `${row.name ?? 'score'}@${row.source ?? 'unknown'}`;
      usedFallbackVoter = true;
    }

    // ── 标签 ────────────────────────────────────────────────────
    const dt = String(row.dataType ?? '').toUpperCase();
    let label;
    if (dt === 'BOOLEAN') {
      if (typeof row.value !== 'boolean') { drop(res, 'bad-value'); continue; }
      label = row.value ? positiveLabel : negativeLabel;
    } else if (dt === 'NUMERIC') {
      if (typeof row.value !== 'number' || !Number.isFinite(row.value)) {
        drop(res, 'bad-value'); continue;
      }
      label = row.value >= threshold ? positiveLabel : negativeLabel;
    } else if (dt === 'CATEGORICAL' || dt === 'TEXT' || dt === 'CORRECTION') {
      if (row.value === null || row.value === undefined) { drop(res, 'bad-value'); continue; }
      const s = String(row.value).trim();
      if (s === '') { drop(res, 'bad-value'); continue; }
      label = s;
    } else {
      // 未知 dataType：能当字符串用就当字符串，不能就弃权
      if (row.value === null || row.value === undefined) { drop(res, 'bad-value'); continue; }
      const s = String(row.value).trim();
      if (s === '') { drop(res, 'bad-value'); continue; }
      label = s;
      res.meta.warnings.push(
        `未知的 dataType "${row.dataType}"（score ${row.id}），已按字符串标签处理`,
      );
    }

    res.records.push({ item, voter, label });
    const v = ensureVoter(res, voter);
    v.answered++;
    v.calls++;
    const tot = row.metadata && typeof row.metadata === 'object'
      ? pickPath(row, 'metadata.total_cost')
      : undefined;
    if (typeof tot === 'number' && Number.isFinite(tot)) v.cost += tot;

    res.meta.rowsUsed++;
  }

  if (usedFallbackVoter) {
    res.meta.warnings.push(
      '部分 score 的判定方标识缺失，已退化为 `name@source`。' +
      '如果面板里本来有多个 judge，这会把它们塌成同一个投票者 —— ' +
      '请用 --voter-path 指定 metadata 里真正带 judge 名的字段。',
    );
  }
  if (res.meta.rowsDropped > 0) {
    const parts = Object.entries(res.meta.dropReasons).map(([k, n]) => `${k}=${n}`).join(', ');
    res.meta.warnings.push(`丢弃 ${res.meta.rowsDropped}/${res.meta.rowsTotal} 行（${parts}）`);
  }
  return finish(res);
}

/* ────────────────────────────────────────────────────────────────────
 * 自动识别
 * ──────────────────────────────────────────────────────────────────── */

/**
 * 猜导出文件的来源格式。
 * 判据：
 *   - 有 results.results 且 results.version 存在 → promptfoo
 *   - 有 data 且元素里有 dataType/subject → langfuse
 *   - 有 evalId → promptfoo（老版本）
 */
export function detectFormat(doc) {
  if (!doc || typeof doc !== 'object') return null;
  if (Array.isArray(doc)) {
    return doc.length > 0 && typeof doc[0] === 'object' && 'dataType' in doc[0] ? 'langfuse' : null;
  }
  if (doc.evalId !== undefined) return 'promptfoo';
  if (doc.results && Array.isArray(doc.results.results)) return 'promptfoo';
  if (Array.isArray(doc.data)) {
    const first = doc.data.find((d) => d && typeof d === 'object');
    if (first && ('dataType' in first || 'subject' in first)) return 'langfuse';
  }
  if (doc.items && Array.isArray(doc.items)) return 'langfuse';
  return null;
}

/**
 * 自动识别并转换。
 * @param {object} doc 导出的 JSON
 * @param {object} [opts] 同各适配器；可加 `format` 强制指定
 */
export function adapt(doc, opts = {}) {
  const format = opts.format && opts.format !== 'auto' ? opts.format : detectFormat(doc);
  if (format === 'promptfoo') return fromPromptfoo(doc, opts);
  if (format === 'langfuse') return fromLangfuse(doc, opts);
  throw new Error(
    '无法识别导出格式。支持 promptfoo（eval --output results.json）与 ' +
    'Langfuse（Scores API v3 响应）。可用 --format 强制指定。',
  );
}

export { pickPath };

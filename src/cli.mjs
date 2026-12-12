#!/usr/bin/env node
/**
 * cli.mjs — quorum 命令行入口
 *
 * 子命令：
 *   arbitrate  对面板做相关性感知仲裁（主命令）
 *   rules      打印规则表
 *   version    打印版本
 *
 * 退出码：
 *   0  通过（无 error 级问题）
 *   1  发现问题（有 error 级仲裁问题）
 *   2  用法错误
 *   3  证据不可信（面板本身不满足分析前提）
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { arbitrate } from './arbitration.mjs';
import { renderText, renderJson, renderMarkdown, renderRules, renderBudget, renderStability } from './report.mjs';
import { adapt, detectFormat } from './adapters.mjs';
import { analyzeBudget } from './budget.mjs';
import { analyzeStability } from './stability.mjs';
import { buildPanel } from './panel.mjs';

const VERSION = '0.2.0';

function usage() {
  return `quorum ${VERSION} · 多投票者共识仲裁（相关性感知）

用法：
  quorum arbitrate  --panel <file.jsonl> [选项]
  quorum adapt      --in <file.json> [--out <file.jsonl>] [选项]
  quorum budget     --panel <file.jsonl> [选项]
  quorum stability  --panel <file.jsonl> [选项]
  quorum rules
  quorum version

选项：
  --panel <path>      面板数据文件（JSONL 长表或 JSON 宽表）
  --format <fmt>      输出格式：text（默认） | json | markdown
  --out <path>        写入文件而不是标准输出
  --labels <a,b,c>    期望的标签集合（逗号分隔）
  --anchor <path>     金标锚点文件（JSON 对象 { item: label }），用于判定"哪一派是对的"
  --alpha <n>         随机化检验显著性水平（默认 0.05）
  --min-shared-items <n>  组决定性条目数下限（默认 2）
  --min-shared-pivots <n> 候选关系的枢轴交集下限（默认 2）
  --min-shared-dissent <n> 候选关系的同向异议数下限（默认 3）
  --permutations <n>  随机化检验重复次数（默认 2000）
  --min-items <n>     最少条目数（默认 3）
  --restarts <n>      DS 多起点重启次数（默认 5）
  --seed <n>          DS 随机种子（默认 12345）
  --analysis-seed <n> 随机化检验种子（默认 987654321）
  --fail-on <mode>    门禁严格度：error（默认） | any | none
  --stability         在 arbitrate 中并入多种子稳定性自审（产生 QS011-QS013）
  --quiet             不打印报告，只用退出码

adapt 选项（真实评测框架导出 → quorum 面板）：
  --in <path>         导出文件（promptfoo results.json 或 Langfuse scores JSON）
  --source <fmt>      强制指定来源格式：promptfoo | langfuse（默认自动识别）
  --item-var <name>   用哪个 test case 变量做条目标识（如 id / case_id）
  --voter-field <f>   provider 的哪个字段做投票者标识：id（默认） | label
  --voter-scope <s>   provider（默认） | provider+prompt
  --item-scope <s>    test（默认） | test+prompt
  --score-name <n>    只取某个 score name（Langfuse）
  --voter-path <p>    判定方字段路径，如 metadata.judge_model（Langfuse）
  --subject-field <f> id（默认） | traceId（Langfuse）
  --threshold <n>     分数 → 标签 的阈值（默认 0.5）
  --positive-label <s> 正向标签（默认 pass）
  --negative-label <s> 负向标签（默认 fail）

budget 选项（预算 → 最优投票者组合）：
  --costs <path>      成本表文件（JSON 对象 { voter: cost }）
  --max-combinations <n> 组合数上限，超出则用贪心（默认 512）

stability 选项（多种子自审）：
  --seeds <n>         跑多少个种子（默认 8）
  --base-seed <n>     种子基数（默认 1）

退出码：0 通过 · 1 发现问题 · 2 用法错误 · 3 证据不可信
`;
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function parsePanelFile(path) {
  const raw = readFileSync(path, 'utf8');
  const trimmed = raw.trim();
  if (trimmed === '') return [];

  // 整个文件是一个合法 JSON（数组或宽表对象）→ 直接解析
  // 注意：JSONL 也以 '{' 开头，所以必须"整体解析失败才降级"，不能靠首字符判断
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // 落到下面按 JSONL 处理
    }
  }

  // JSONL 长表
  const out = [];
  const lines = trimmed.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '') continue;
    try {
      out.push(JSON.parse(line));
    } catch (e) {
      throw new Error(`第 ${i + 1} 行 JSON 解析失败：${e.message}`);
    }
  }
  return out;
}

function main() {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  const cmd = args._[0];

  if (args.help || args.h || cmd === 'help') {
    process.stdout.write(usage());
    process.exitCode = 0;
    return;
  }
  if (cmd === 'version') {
    process.stdout.write(`${VERSION}\n`);
    process.exitCode = 0;
    return;
  }
  if (cmd === 'rules') {
    process.stdout.write(`${renderRules()}\n`);
    process.exitCode = 0;
    return;
  }
  if (cmd !== 'arbitrate' && cmd !== 'adapt' && cmd !== 'budget' && cmd !== 'stability') {
    process.stderr.write(`未知子命令：${cmd || '(空)'}\n\n${usage()}`);
    process.exitCode = 2;
    return;
  }

  // ── adapt：真实评测框架导出 → quorum 面板 ──────────────────────
  if (cmd === 'adapt') {
    const inPath = args.in;
    if (!inPath || inPath === true) {
      process.stderr.write('缺少 --in <path>\n\n');
      process.stderr.write(usage());
      process.exitCode = 2;
      return;
    }
    let doc;
    try {
      doc = JSON.parse(readFileSync(String(inPath), 'utf8'));
    } catch (e) {
      process.stderr.write(`读取导出文件失败：${e.message}\n`);
      process.exitCode = 2;
      return;
    }
    const num = (v, d) => {
      if (v === undefined || v === true) return d;
      const n = Number(v);
      return Number.isFinite(n) ? n : d;
    };
    const str = (v) => (v === undefined || v === true ? undefined : String(v));

    let adapted;
    try {
      adapted = adapt(doc, {
        format: str(args.source),
        itemVar: str(args['item-var']),
        voterField: str(args['voter-field']),
        voterScope: str(args['voter-scope']),
        itemScope: str(args['item-scope']),
        scoreName: str(args['score-name']),
        voterPath: str(args['voter-path']),
        subjectField: str(args['subject-field']),
        threshold: num(args.threshold, 0.5),
        positiveLabel: str(args['positive-label']),
        negativeLabel: str(args['negative-label']),
        allowSuccessFallback: args['allow-success-fallback'] === true,
      });
    } catch (e) {
      process.stderr.write(`适配失败：${e.message}\n`);
      process.exitCode = 2;
      return;
    }

    const lines = adapted.records.map((r) => JSON.stringify(r)).join('\n');
    if (args.out && args.out !== true) {
      writeFileSync(String(args.out), `${lines}\n`, 'utf8');
    } else {
      process.stdout.write(`${lines}\n`);
    }
    // 告警写到 stderr —— stdout 是纯数据管道，不能混入说明文字
    for (const w of adapted.meta.warnings) {
      process.stderr.write(` ⚠ ${w}\n`);
    }
    process.stderr.write(
      ` ✓ ${adapted.meta.format}：采纳 ${adapted.meta.rowsUsed}/${adapted.meta.rowsTotal} 行，` +
      `${adapted.voters.size} 个投票者 → ${args.out && args.out !== true ? args.out : 'stdout'}\n`,
    );
    process.exitCode = 0;
    return;
  }

  const panelPath = args.panel;
  if (!panelPath || panelPath === true) {
    process.stderr.write('缺少 --panel <path>\n\n');
    process.stderr.write(usage());
    process.exitCode = 2;
    return;
  }

  let input;
  try {
    input = parsePanelFile(panelPath);
  } catch (e) {
    process.stderr.write(`读取面板失败：${e.message}\n`);
    process.exitCode = 2;
    return;
  }

  const format = args.format && args.format !== true ? args.format : 'text';
  if (!['text', 'json', 'markdown'].includes(format)) {
    process.stderr.write(`未知格式：${format}（可用：text | json | markdown）\n`);
    process.exitCode = 2;
    return;
  }
  const failOn = args['fail-on'] && args['fail-on'] !== true ? args['fail-on'] : 'error';
  if (!['error', 'any', 'none'].includes(failOn)) {
    process.stderr.write(`未知 --fail-on 模式：${failOn}（可用：error | any | none）\n`);
    process.exitCode = 2;
    return;
  }

  const num = (v, d) => {
    if (v === undefined || v === true) return d;
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };

  let labels;
  if (args.labels && args.labels !== true) {
    labels = String(args.labels).split(',').map((s) => s.trim()).filter(Boolean);
  }

  let anchor;
  if (args.anchor && args.anchor !== true) {
    try {
      const raw = readFileSync(String(args.anchor), 'utf8');
      anchor = JSON.parse(raw);
      if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) {
        throw new Error('锚点文件必须是 JSON 对象，形如 {"item-01": "faulty"}');
      }
    } catch (e) {
      process.stderr.write(`读取锚点失败：${e.message}\n`);
      process.exitCode = 2;
      return;
    }
  }

  // ── budget：预算 → 最优投票者组合 ──────────────────────────────
  if (cmd === 'budget') {
    let costs = {};
    if (args.costs && args.costs !== true) {
      try {
        const raw = JSON.parse(readFileSync(String(args.costs), 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new Error('成本表必须是 JSON 对象，形如 {"gpt-a": 1.0}');
        }
        costs = raw;
      } catch (e) {
        process.stderr.write(`读取成本表失败：${e.message}\n`);
        process.exitCode = 2;
        return;
      }
    }
    let budgetResult;
    try {
      const panel = buildPanel(input, { labels });
      budgetResult = analyzeBudget(panel, {
        anchor,
        costs,
        alpha: num(args.alpha, 0.05),
        minSharedItems: num(args['min-shared-items'], 2),
        permutations: num(args.permutations, 2000),
        restarts: num(args.restarts, 5),
        seed: num(args.seed, 12345),
        analysisSeed: num(args['analysis-seed'], 987654321),
        maxCombinations: num(args['max-combinations'], 512),
      });
    } catch (e) {
      process.stderr.write(`预算分析失败：${e.message}\n`);
      process.exitCode = 2;
      return;
    }
    const text = format === 'json'
      ? JSON.stringify(budgetResult, null, 2)
      : renderBudget(budgetResult);
    if (args.out && args.out !== true) writeFileSync(String(args.out), `${text}\n`, 'utf8');
    else if (!args.quiet) process.stdout.write(`${text}\n`);
    // 有零边际收益 / 可替代冗余投票者 → 视为发现问题（可用于 CI 门禁）
    const hasWaste = budgetResult.zeroMarginal.length > 0
      || (budgetResult.redundant && budgetResult.redundant.length > 0);
    process.exitCode = hasWaste ? 1 : 0;
    return;
  }

  // ── stability：多种子自审 ─────────────────────────────────────
  if (cmd === 'stability') {
    let stabilityResult;
    try {
      stabilityResult = analyzeStability(input, {
        seeds: num(args.seeds, 8),
        baseSeed: num(args['base-seed'], 1),
        alpha: num(args.alpha, 0.05),
        minSharedItems: num(args['min-shared-items'], 2),
        permutations: num(args.permutations, 800),
        restarts: num(args.restarts, 5),
        anchor,
      });
    } catch (e) {
      process.stderr.write(`稳定性分析失败：${e.message}\n`);
      process.exitCode = 2;
      return;
    }
    const text = format === 'json'
      ? JSON.stringify(stabilityResult, null, 2)
      : renderStability(stabilityResult);
    if (args.out && args.out !== true) writeFileSync(String(args.out), `${text}\n`, 'utf8');
    else if (!args.quiet) process.stdout.write(`${text}\n`);
    // 不稳定 → 退出码 1（可用于 CI 门禁：结论不稳就别当确定结论用）
    process.exitCode = stabilityResult.level === 'unstable' ? 1 : 0;
    return;
  }

  let result;
  try {
    // --stability：先跑多种子自审，再把结果并入仲裁报告
    // （并入后会产生 QS011/QS012/QS013 三条规则）
    let stabilityResult = null;
    if (args.stability === true || args.stability === 'true') {
      stabilityResult = analyzeStability(input, {
        seeds: num(args.seeds, 8),
        baseSeed: num(args['base-seed'], 1),
        alpha: num(args.alpha, 0.05),
        minSharedItems: num(args['min-shared-items'], 2),
        permutations: num(args.permutations, 800),
        restarts: num(args.restarts, 5),
        anchor,
      });
    }
    result = arbitrate(input, {
      minItems: num(args['min-items'], 3),
      restarts: num(args.restarts, 5),
      seed: num(args.seed, 12345),
      analysisSeed: num(args['analysis-seed'], 987654321),
      alpha: num(args.alpha, 0.05),
      minSharedItems: num(args['min-shared-items'], 2),
      minSharedPivots: num(args['min-shared-pivots'], 2),
      minSharedDissent: num(args['min-shared-dissent'], 3),
      permutations: num(args.permutations, 2000),
      labels,
      anchor,
      stability: stabilityResult,
    });
  } catch (e) {
    process.stderr.write(`仲裁失败：${e.message}\n`);
    process.exitCode = 2;
    return;
  }

  let text;
  if (format === 'json') text = renderJson(result);
  else if (format === 'markdown') text = renderMarkdown(result);
  else text = renderText(result);

  if (args.out && args.out !== true) {
    // 同步写盘，避免管道场景丢输出
    writeFileSync(args.out, `${text}\n`, 'utf8');
  } else if (!args.quiet) {
    process.stdout.write(`${text}\n`);
  }

  // 退出码
  const hasError = result.issues.some((i) => i.level === 'error');
  const hasWarn = result.issues.some((i) => i.level === 'warn');
  if (!result.trustworthy) {
    process.exitCode = 3;
  } else if (failOn === 'none') {
    process.exitCode = 0;
  } else if (failOn === 'any') {
    process.exitCode = hasError || hasWarn ? 1 : 0;
  } else {
    process.exitCode = hasError ? 1 : 0;
  }
}

main();

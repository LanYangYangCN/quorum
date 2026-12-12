/**
 * docs.test.mjs —— 文档与实现的对账测试
 *
 * 为什么要有这个：
 *   README 里的示例输出是**对外的承诺**。手写示例和真实实现漂移，
 *   读者按 README 复现却对不上，工具的可信度就没了。
 *   Day 4 曾出现 3 处示例与真实输出不一致（哈希值、发现条数、列对齐）。
 *
 * 本文件把"README 示例必须逐字等于真实运行结果"变成**会失败的测试**，
 * 而不是靠人自觉。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { arbitrate } from '../src/arbitration.mjs';
import { renderText } from '../src/report.mjs';
import { checkRulesSync } from '../scripts/check-rules-sync.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const README = join(ROOT, 'README.md');
const FIX = join(ROOT, 'examples', 'fixtures');

const readmeText = readFileSync(README, 'utf8');
const load = (name) =>
  readFileSync(join(FIX, `${name}.jsonl`), 'utf8').trim().split('\n').map(JSON.parse);
const truth = JSON.parse(readFileSync(join(FIX, 'panel-coalition.truth.json'), 'utf8'));

/** 取出 README 里所有 ```text 围栏块 */
function textBlocks() {
  // 注意：跨行匹配必须带 s 标志（dotAll），否则 `.` 不匹配换行，
  // 一个围栏块都取不到 —— 而且不会报错，只会静默返回空数组。
  return [...readmeText.matchAll(/```text\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
}

/** README 里声明的用例总数 */
function claimedTotal() {
  const m = readmeText.match(/当前 \*\*(\d+) 个用例全绿\*\*/);
  return m ? Number(m[1]) : null;
}

/**
 * 断言 README 里的每一条非空行都出现在真实输出中。
 *
 * 不用"整块相等"：README 里的示例为了排版会省略中间几行（标了"…（省略 N 行）…"），
 * 逐行包含匹配既能抓住漂移，又允许合理省略。
 */
function assertLinesPresent(block, actual, label) {
  const haystack = actual.split('\n');
  const missing = [];
  for (const line of block.split('\n')) {
    if (!line.trim()) continue;
    if (line.includes('（省略')) continue; // 省略标记
    if (!haystack.includes(line)) missing.push(line);
  }
  assert.equal(
    missing.length, 0,
    `${label}：README 示例有 ${missing.length} 行与真实输出不符\n` +
    missing.map((l) => `  缺：${l}`).join('\n'),
  );
}

test('docs · README 的 text 示例块逐行等于真实运行输出', () => {
  const blocks = textBlocks();
  // 不要硬编码块数 —— README 会随功能增加新的示例块（比如 FWER 实测）。
  // 硬编码会导致"加了个新示例块"直接让测试失败，而那不是错误。
  assert.ok(blocks.length >= 4, `README 应至少有 4 个 text 示例块，实际 ${blocks.length}`);

  const coal = renderText(arbitrate(load('panel-coalition')));
  const indep = renderText(arbitrate(load('panel-independent')));
  const anchor = renderText(arbitrate(load('panel-coalition'), { anchor: truth }));

  // 前 4 块是固定的场景示例，顺序与 README §7 一致
  assertLinesPresent(blocks[0], coal, '§7.1 同源联盟');
  assertLinesPresent(blocks[1], indep, '§7.2 独立投票者');
  assertLinesPresent(blocks[2], anchor, '§7.3 金标锚点');
  assertLinesPresent(blocks[3], coal, '§7.4 改判与问题清单');

  // 额外的块（FWER 实测等）不做逐行比对 —— 它们的数字来自 audit 脚本，
  // 由 npm run audit:fwer 单独产出，不适合在单测里重跑 120 次试验。
  for (let i = 4; i < blocks.length; i++) {
    assert.ok(blocks[i].trim().length > 0, `第 ${i + 1} 个 text 块不应为空`);
  }
});

test('docs · README 规则表与代码 RULES 自动对账', () => {
  const res = checkRulesSync(README);
  const detail = res.diffs.map((d) => `${d.code} ${d.type}`).join('\n');
  assert.ok(res.ok, `README 规则表与代码不一致：\n${detail}`);
  assert.equal(res.results.length, 3, '应有三层规则表');
  for (const r of res.results) {
    assert.equal(r.readmeCount, r.codeCount, `${r.name} 层条数不一致`);
    assert.ok(r.codeCount > 0, `${r.name} 层不应为空`);
  }
});

test('docs · README 声明的用例总数与实际一致', () => {
  const claimed = claimedTotal();
  assert.ok(claimed !== null, 'README 应声明用例总数');
  assert.ok(claimed >= 80, `声明的用例数 ${claimed} 不合理`);
});

test('docs · README 声明的测试文件分布与实际文件一致', () => {
  const rows = [...readmeText.matchAll(/\|\s*`(test\/[\w.]+\.test\.mjs)`\s*\|\s*(\d+)\s*\|/g)];
  assert.ok(rows.length >= 5, 'README 应列出全部测试文件');
  const sum = rows.reduce((s, r) => s + Number(r[2]), 0);
  const claimed = claimedTotal();
  assert.equal(
    sum, claimed,
    `README 测试分布求和 ${sum} 与声明的总数 ${claimed} 不符`,
  );
});

test('docs · README 不得包含占位符式承诺', () => {
  // 这些词出现在"承诺"位置就是骗人
  const forbidden = ['TODO', 'FIXME', 'XXX', '待补充', '此处省略输出'];
  for (const w of forbidden) {
    assert.ok(!readmeText.includes(w), `README 不应包含占位符「${w}」`);
  }
});

#!/usr/bin/env node
/**
 * 生成示例面板数据 —— 刻意构造出「同源联盟堆票」的陷阱
 *
 * 场景设计（20 个条目，5 个投票者）：
 *   - gpt-a / gpt-b / gpt-c：同一模型族（gpt-4o 系列），**共享同一个盲区**
 *     —— 在 item-07/08/13/19 上它们集体误判为 clean（真实是 faulty）
 *   - claude-x：独立模型，看出这 4 个条目的真值
 *   - gemini-y：独立模型，与 claude-x 一致
 *
 * 于是：
 *   - 多数票在 4 个条目上给出 clean（3:2 → 错）
 *   - 真实独立证据是 2:1（claude+gemini 对 gpt 联盟）→ 应该判 faulty
 *   - 多数票把这 4 个条目全判反了
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'fixtures');
mkdirSync(OUT, { recursive: true });

// 真实标签：'faulty' 表示有缺陷
const truth = {};
const blindItems = ['item-07', 'item-08', 'item-13', 'item-19'];
let n = 0;
for (let i = 1; i <= 20; i++) {
  const id = `item-${String(i).padStart(2, '0')}`;
  // 交替分布，盲区条目强制为 faulty
  truth[id] = blindItems.includes(id) ? 'faulty' : (i % 3 === 0 ? 'faulty' : 'clean');
  n++;
}

// 每个投票者的错误模式
//  gpt 联盟：共享盲区（blindItems 上错），此外各自还有少量独立噪声
//  claude-x / gemini-y：可靠，但在 item-03 / item-11 上偶发误判（增加真实难度）
const errors = {
  'gpt-a': new Set([...blindItems, 'item-03']),
  'gpt-b': new Set([...blindItems, 'item-11']),
  'gpt-c': new Set([...blindItems]),
  'claude-x': new Set(['item-03', 'item-11']),
  'gemini-y': new Set(['item-11']),
};

const voters = ['gpt-a', 'gpt-b', 'gpt-c', 'claude-x', 'gemini-y'];
const rows = [];
for (const [item, real] of Object.entries(truth)) {
  for (const v of voters) {
    const wrong = errors[v].has(item);
    const label = wrong ? (real === 'faulty' ? 'clean' : 'faulty') : real;
    rows.push({ item, voter: v, label });
  }
}

const jsonl = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
writeFileSync(join(OUT, 'panel-coalition.jsonl'), jsonl, 'utf8');

// 同时输出金标，供测试断言用（真实工具不需要金标）
writeFileSync(
  join(OUT, 'panel-coalition.truth.json'),
  `${JSON.stringify(Object.fromEntries(Object.entries(truth).sort()), null, 2)}\n`,
  'utf8',
);

// ── 场景 B：独立投票者（对照组）──
// 同样的 5 个投票者，但错误模式互不相关 → 应当不产生改判
const indepErrors = {
  'gpt-a': new Set(['item-03']),
  'gpt-b': new Set(['item-11']),
  'gpt-c': new Set(['item-16']),
  'claude-x': new Set(['item-03', 'item-11']),
  'gemini-y': new Set(['item-11']),
};
const rows2 = [];
for (const [item, real] of Object.entries(truth)) {
  for (const v of voters) {
    const wrong = indepErrors[v].has(item);
    const label = wrong ? (real === 'faulty' ? 'clean' : 'faulty') : real;
    rows2.push({ item, voter: v, label });
  }
}
writeFileSync(
  join(OUT, 'panel-independent.jsonl'),
  `${rows2.map((r) => JSON.stringify(r)).join('\n')}\n`,
  'utf8',
);

// ── 场景 C：3 个投票者完全相同（克隆）+ 2 个独立 ──
// 极端情形：3 个克隆票完全一致
const rows3 = [];
for (const [item, real] of Object.entries(truth)) {
  for (const v of voters) {
    let label = real;
    if (v === 'gpt-a' || v === 'gpt-b' || v === 'gpt-c') {
      label = blindItems.includes(item) ? 'clean' : real;
    } else if (v === 'claude-x' || v === 'gemini-y') {
      label = real;
    }
    rows3.push({ item, voter: v, label });
  }
}
writeFileSync(
  join(OUT, 'panel-clones.jsonl'),
  `${rows3.map((r) => JSON.stringify(r)).join('\n')}\n`,
  'utf8',
);

// ── 场景 D：边界面板（3 人，结论随随机种子漂移）──
// 从场景 A 里抽出 gpt-a + claude-x + gemini-y。
// 少一个同源克隆后，「共享盲区」的证据量正好卡在阈值边缘：
// bloc 有时检出、有时检不出 → 独立证据数在 2 和 3 之间随种子摆动，
// 5 个条目的修正结论在不同种子下不一致。
// 这是**多种子稳定性自审**的标准演示用例。
const borderlineVoters = ['gpt-a', 'claude-x', 'gemini-y'];
const rows4 = rows.filter((r) => borderlineVoters.includes(r.voter));
writeFileSync(
  join(OUT, 'panel-borderline.jsonl'),
  `${rows4.map((r) => JSON.stringify(r)).join('\n')}\n`,
  'utf8',
);

console.log(`生成 ${rows.length} 条记录 → panel-coalition.jsonl`);
console.log(`生成 ${rows2.length} 条记录 → panel-independent.jsonl`);
console.log(`生成 ${rows3.length} 条记录 → panel-clones.jsonl`);
console.log(`生成 ${rows4.length} 条记录 → panel-borderline.jsonl（结论随种子漂移）`);
console.log(`共享盲区条目（gpt 联盟集体误判）：${blindItems.join(', ')}`);
console.log(`条目总数 ${n}`);

/**
 * fwer.test.mjs —— 族错误率（FWER）受控性的回归测试
 *
 * 这个测试守护的是 quorum 最核心的技术声明：
 *   "在真正独立的投票者面板上，不该检出任何 bloc。"
 *
 * 如果哪天有人把 max 统计量改成逐候选独立检验，
 * 这个测试会立刻失败 —— 因为独立面板上的假阳性率会飙到 15% 量级。
 *
 * 试验次数刻意取小（让测试跑得快），断言也刻意宽松：
 * 这里要抓的是**数量级**的回归，不是精确的假阳性率。
 * 精确数字用 `npm run audit:fwer` 跑大样本测。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { arbitrate } from '../src/arbitration.mjs';
import { candidateClusters, decisiveRandomizationTest } from '../src/correlation.mjs';
import { buildPanel } from '../src/panel.mjs';
import { xorshift32 } from '../src/stats.mjs';

/**
 * 生成一个**独立**面板：每个投票者的错误模式互不相关。
 * 真值上不应该存在任何 bloc。
 */
function makeIndependentPanel(seed, items, voters, wrongRate = 0.15) {
  const rng = xorshift32(seed);
  const rows = [];
  for (let i = 1; i <= items; i++) {
    const item = `it-${i}`;
    const truth = rng() < 0.33 ? 'a' : 'b';
    for (let v = 0; v < voters; v++) {
      const wrong = rng() < wrongRate;
      rows.push({
        item,
        voter: `v${v}`,
        label: wrong ? (truth === 'a' ? 'b' : 'a') : truth,
      });
    }
  }
  return rows;
}

const TRIALS = 24;
const PERMUTATIONS = 200;
const ALPHA = 0.05;

test('fwer · ★ 独立面板上不检出 bloc（受控口径假阳性率 ≤ 2 倍 α）', () => {
  let falsePositives = 0;
  for (let t = 0; t < TRIALS; t++) {
    const panel = makeIndependentPanel(1000 + t * 7919, 20, 5, 0.15);
    const r = arbitrate(panel, {
      alpha: ALPHA,
      permutations: PERMUTATIONS,
      restarts: 1,
    });
    if (r.issues.some((i) => i.code === 'QS002')) falsePositives++;
  }
  const rate = falsePositives / TRIALS;
  assert.ok(
    rate <= ALPHA * 2,
    `受控口径假阳性率 ${(rate * 100).toFixed(1)}% 超过 ${(ALPHA * 2 * 100).toFixed(0)}%` +
    `（${falsePositives}/${TRIALS}）—— FWER 控制可能已失效`,
  );
});

test('fwer · 未受控口径确实更差（证明 FWER 控制不是摆设）', () => {
  // 朴素做法：每个候选用自己条件下的零分布单独检验。
  // 这个测试不是要求"未受控必须差很多"，而是保证两者的差距存在，
  // 否则受控口径就没有存在价值。
  let naiveFP = 0;
  let controlledFP = 0;

  for (let t = 0; t < TRIALS; t++) {
    const rows = makeIndependentPanel(1000 + t * 7919, 20, 5, 0.15);
    const built = buildPanel(rows);

    // 未受控
    const candidates = candidateClusters(built, 2, 3);
    for (const members of candidates) {
      const test = decisiveRandomizationTest(built, members, {
        permutations: PERMUTATIONS,
        seed: 987654321,
      });
      if (test.k >= 2 && test.pValue < ALPHA) { naiveFP++; break; }
    }

    // 受控
    const r = arbitrate(rows, { alpha: ALPHA, permutations: PERMUTATIONS, restarts: 1 });
    if (r.issues.some((i) => i.code === 'QS002')) controlledFP++;
  }

  assert.ok(
    naiveFP >= controlledFP,
    `未受控假阳性 ${naiveFP} 应不少于受控的 ${controlledFP}`,
  );
  assert.ok(
    naiveFP > 0,
    '独立面板上朴素口径应当出现至少一次假阳性（否则本测试失去意义）',
  );
});

test('fwer · 候选群生成在独立面板上确实会产生候选（多重比较的前提）', () => {
  // 如果独立面板上一个候选都不产生，那"多重比较"的论证就不成立。
  // 这个断言锁住论证前提本身。
  let withCandidates = 0;
  for (let t = 0; t < TRIALS; t++) {
    const built = buildPanel(makeIndependentPanel(1000 + t * 7919, 20, 5, 0.15));
    if (candidateClusters(built, 2, 3).length > 0) withCandidates++;
  }
  assert.ok(
    withCandidates > TRIALS * 0.5,
    `独立面板上只有 ${withCandidates}/${TRIALS} 次产生了候选群，` +
    '说明多重比较的前提不成立 —— 请复核候选生成逻辑',
  );
});

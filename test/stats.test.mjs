/**
 * stats.test.mjs — 数值原语的契约测试
 *
 * 这些函数是整条统计链的地基：DS 的对数似然、随机化检验的 p 值、
 * Wilson 区间都建立在它们之上。任何一个漂移都会静默改变结论，
 * 所以这里逐个钉住**已知解析值**，而不是只测"不崩"。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  logGamma, logSumExp, normalCdf, erfc, erf, wilsonInterval,
  clamp, round, byKeys, logChoose, logHypergeom, fisherExact,
  cramersV, permutationTest, phiCoefficient, binomialTail,
  xorshift32, shuffleInPlace,
} from '../src/stats.mjs';

test('stats · logGamma：整数与半整数有解析值', () => {
  assert.ok(Math.abs(logGamma(1) - 0) < 1e-12);           // Γ(1)=1
  assert.ok(Math.abs(logGamma(2) - 0) < 1e-12);           // Γ(2)=1
  assert.ok(Math.abs(logGamma(3) - Math.log(2)) < 1e-12);  // Γ(3)=2
  assert.ok(Math.abs(logGamma(5) - Math.log(24)) < 1e-12); // Γ(5)=24
  assert.ok(Math.abs(logGamma(0.5) - Math.log(Math.sqrt(Math.PI))) < 1e-12);
  assert.ok(Number.isNaN(logGamma(0)), 'Γ(0) 无定义，应返回 NaN');
});

test('stats · logSumExp：数值稳定且等于 log(sum(exp))', () => {
  assert.ok(Math.abs(logSumExp([0, 0]) - Math.log(2)) < 1e-12);
  assert.ok(Math.abs(logSumExp([Math.log(3), Math.log(4)]) - Math.log(7)) < 1e-12);
  // 极大值不应溢出成 Infinity
  assert.ok(Number.isFinite(logSumExp([1000, 1001])));
  assert.ok(Math.abs(logSumExp([1000, 1001]) - (1001 + Math.log(1 + Math.exp(-1)))) < 1e-9);
});

test('stats · normalCdf：标准正态分布表值', () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-12);
  assert.ok(Math.abs(normalCdf(1.959963985) - 0.975) < 1e-9);
  assert.ok(Math.abs(normalCdf(-1.959963985) - 0.025) < 1e-9);
  assert.ok(Math.abs(normalCdf(1) - 0.8413447461) < 1e-9);
});

test('stats · erf / erfc：与 normalCdf 自洽', () => {
  // erfc 用的是 Numerical Recipes 有理近似，x=0 附近有 ~1e-15 的绝对误差
  assert.ok(Math.abs(erf(0)) < 1e-12);
  assert.ok(Math.abs(erf(1) - 0.8427007929) < 1e-9);
  assert.ok(Math.abs(erfc(0) - 1) < 1e-15);
  assert.ok(Math.abs(erf(1) + erfc(1) - 1) < 1e-12);
  // erf(x) = 2Φ(x√2) − 1
  for (const x of [0.3, 1.2, 2.5]) {
    assert.ok(Math.abs(erf(x) - (2 * normalCdf(x * Math.SQRT2) - 1)) < 1e-12);
  }
});

test('stats · wilsonInterval：Wilson 区间把 p 推向 0.5、n 大时趋近点估计', () => {
  const w = wilsonInterval(5, 10);
  assert.ok(w.low < 0.5 && w.high > 0.5, 'p=0.5 的 Wilson 区间应包含 0.5');
  assert.ok(w.low > 0 && w.high < 1);
  assert.ok(Math.abs(w.center - 0.5) < 1e-12);

  // n 极大时区间收紧到点估计附近
  const big = wilsonInterval(5000, 10000);
  assert.ok(Math.abs((big.low + big.high) / 2 - 0.5) < 0.02);
  assert.ok(big.high - big.low < 0.05);

  // 边界：n=0 时返回零区间而不是 NaN
  const empty = wilsonInterval(0, 0);
  assert.equal(empty.low, 0);
  assert.equal(empty.high, 0);
});

test('stats · clamp / round：边界与四舍五入', () => {
  assert.equal(clamp(5, 0, 1), 1);
  assert.equal(clamp(-5, 0, 1), 0);
  assert.equal(clamp(0.5, 0, 1), 0.5);
  assert.equal(round(1.2345, 2), 1.23);
  assert.equal(round(1.2355, 2), 1.24);
});

test('stats · byKeys：多键排序且稳定', () => {
  const rows = [
    { a: 2, b: 1, id: 'x' },
    { a: 1, b: 2, id: 'y' },
    { a: 1, b: 1, id: 'z' },
  ];
  const sorted = [...rows].sort(byKeys((r) => r.a, (r) => r.b));
  assert.deepEqual(sorted.map((r) => r.id), ['z', 'y', 'x']);
});

test('stats · logChoose / logHypergeom：与直接计算一致', () => {
  assert.ok(Math.abs(logChoose(5, 2) - Math.log(10)) < 1e-12);
  assert.ok(Math.abs(logChoose(0, 0)) < 1e-12);
  // 超几何：P(X=2) = C(4,2)·C(3,1)/C(7,3) = 18/35
  assert.ok(Math.abs(logHypergeom(2, 3, 4, 7) - Math.log(18 / 35)) < 1e-12);
});

test('stats · fisherExact：返回 pValue，极端分离时极小', () => {
  const r = fisherExact(12, 0, 0, 12);
  assert.ok(r.pValue >= 0 && r.pValue <= 1);
  assert.ok(r.pValue < 0.001, `完全分离应极显著，实际 p=${r.pValue}`);
  assert.ok(Number.isFinite(r.logPValue));

  // 完全独立 → p 接近 1
  const ind = fisherExact(10, 10, 10, 10);
  assert.ok(ind.pValue > 0.5, `独立表 p 应接近 1，实际 ${ind.pValue}`);
});

test('stats · cramersV：完全独立时接近 0，完全关联时接近 1', () => {
  const indep = cramersV([[10, 10], [10, 10]]);
  assert.ok(indep < 0.05, `独立时 V 应接近 0，实际 ${indep}`);

  const perfect = cramersV([[20, 0], [0, 20]]);
  assert.ok(perfect > 0.95, `完全关联时 V 应接近 1，实际 ${perfect}`);
});

test('stats · permutationTest：强关联表显著，独立表不显著', () => {
  const strong = permutationTest([[20, 0], [0, 20]], [0, 1], [0, 1], 500, 42);
  assert.ok(strong.observed > 0.95);
  assert.ok(strong.pValue < 0.05, `强关联应显著，实际 p=${strong.pValue}`);
  assert.ok(strong.pValue > 0, 'p 值不应为 0');

  const flat = permutationTest([[20, 20], [20, 20]], [0, 1], [0, 1], 500, 42);
  assert.ok(flat.pValue > 0.5, `独立表不应显著，实际 p=${flat.pValue}`);
});

test('stats · phiCoefficient：2×2 列联表的关联系数', () => {
  assert.ok(Math.abs(phiCoefficient(10, 0, 0, 10) - 1) < 1e-12);
  assert.ok(Math.abs(phiCoefficient(0, 10, 10, 0) + 1) < 1e-12);
  assert.ok(Math.abs(phiCoefficient(10, 10, 10, 10)) < 1e-12);
});

test('stats · binomialTail：与二项分布定义一致', () => {
  // P(X ≥ 0) = 1
  assert.ok(Math.abs(binomialTail(0, 10, 0.5) - 1) < 1e-12);
  // P(X ≥ 10 | n=10, p=0.5) = 1/1024
  assert.ok(Math.abs(binomialTail(10, 10, 0.5) - 1 / 1024) < 1e-12);
  // P(X ≥ 5 | n=10, p=0.5) = (252+210+120+45+10+1)/1024 = 638/1024
  assert.ok(Math.abs(binomialTail(5, 10, 0.5) - 638 / 1024) < 1e-9);
  // p=1 时 P(X ≥ n) = 1
  assert.ok(Math.abs(binomialTail(10, 10, 1) - 1) < 1e-12);
  // p=0 时 P(X ≥ k) = 0（k ≥ 1）
  assert.equal(binomialTail(1, 10, 0), 0);
});

test('stats · xorshift32：确定性、可复现、落在 [0,1)', () => {
  const a = xorshift32(12345);
  const b = xorshift32(12345);
  for (let i = 0; i < 100; i++) {
    const v = a();
    assert.equal(v, b(), '同种子必须产生同序列');
    assert.ok(v >= 0 && v < 1, `随机值应落在 [0,1)，实际 ${v}`);
  }
  const c = xorshift32(54321);
  assert.notEqual(xorshift32(1)(), xorshift32(2)());
});

test('stats · shuffleInPlace：保持多重集且可复现', () => {
  const arr = [1, 2, 3, 4, 5, 6, 7, 8];
  const copy = arr.slice();
  shuffleInPlace(arr, xorshift32(7));
  assert.deepEqual([...arr].sort((x, y) => x - y), copy);

  const a = [1, 2, 3, 4, 5];
  const b = [1, 2, 3, 4, 5];
  shuffleInPlace(a, xorshift32(99));
  shuffleInPlace(b, xorshift32(99));
  assert.deepEqual(a, b, '同种子必须洗出同一结果');
});

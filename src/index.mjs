/**
 * index.mjs — quorum 的公开 API
 *
 * 典型用法：
 *
 *   import { arbitrate, renderText } from 'quorum';
 *
 *   const panel = [
 *     { item: 'case-1', voter: 'gpt',   label: 'faulty' },
 *     { item: 'case-1', voter: 'claude', label: 'faulty' },
 *     { item: 'case-1', voter: 'gemini', label: 'clean'  },
 *   ];
 *   const result = arbitrate(panel, { threshold: 0.6 });
 *   console.log(result.status);           // 'pass' | 'warn' | 'untrusted'
 *   console.log(result.effective.nEffIndependent);
 *
 * 零运行时依赖，只用 Node 内置模块。
 */

export {
  arbitrate,
  diffSummary,
  confidenceComparison,
  RULES,
} from './arbitration.mjs';

export {
  buildPanel,
  panelStats,
  majorityVote,
  contestedItems,
  normalizeLabel,
  isPanel,
} from './panel.mjs';

export {
  fitDawidSkene,
  voterReliability,
  posteriorLabels,
} from './dawidSkene.mjs';

export {
  pairwiseAgreement,
  agreementMatrix,
  pivotProfiles,
  pivotCoherence,
  coDissentPairs,
  findBlocs,
  effectiveSampleSize,
  blocWeights,
  withinItemPermutation,
  groupDecisiveItems,
  decisiveRandomizationTest,
  oppositionRandomizationTest,
  dissentRandomizationTest,
  decisionOf,
} from './correlation.mjs';

export {
  renderText,
  renderJson,
  renderMarkdown,
  renderRules,
  renderBudget,
  renderStability,
} from './report.mjs';

export {
  adapt,
  fromPromptfoo,
  fromLangfuse,
  detectFormat,
} from './adapters.mjs';

export {
  analyzeBudget,
  budgetAnalysis,
  paretoFrontier,
} from './budget.mjs';

export {
  analyzeStability,
} from './stability.mjs';

// isPanel 在上面的 panel.mjs 导出块里已经导过了 ——
// 重复 export 同一个名字是语法错误（Duplicate export），不是警告。

export {
  wilsonInterval,
  erfc,
  erf,
  normalCdf,
  logGamma,
  logSumExp,
  binomialTail,
  xorshift32,
  clamp,
  round,
  byKeys,
} from './stats.mjs';

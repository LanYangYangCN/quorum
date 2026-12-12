# quorum

> **多投票者共识仲裁器** —— 算出「多数票是不是被同源投票者堆出来的幻觉」。
>
> 零运行时依赖 · 离线分析 · 可当 CI 门禁 · Node ≥ 20.6。

```bash
node src/cli.mjs arbitrate --panel examples/fixtures/panel-coalition.jsonl
```

---

## 一、它解决什么问题

你搭了一个 5 票的评审面板：3 个 `gpt-4o` 系列 judge + 1 个 Claude + 1 个 Gemini。
多数票在 20 条用例上判对了 15 条，看着挺稳。

**但真正独立的证据只有 2 份，不是 5 份。**

那 3 个 gpt judge 是同一个模型家族、同一套预训练数据、同一个供应商。
它们的错误不是独立的 —— 它们会在**同一批条目上犯同一个错**。
于是：

> 4 条用例上，gpt 联盟集体误判为 `clean`（真值是 `faulty`）。
> 3:2 的多数票站在了错误的一边。Claude 和 Gemini 两个**真正独立**的证据全都说 `faulty`，
> 但它们只有 2 票，够不上 3 票的多数。

**最危险的地方在于：没有任何报错。** 面板健康检查全绿，投票率 100%，
一致率甚至高达 95%（κ=0.9）—— 看起来这是个"非常可靠"的面板。
实际上那 95% 的部分一致，恰恰是**那 3 个克隆一起错**的证据。

现有工具的口径全都是"数人头"或"算一致率"：

- **数人头**（多数票）：把 3 份同源证据当成 3 份独立证据 → **系统性高估置信度**
- **算一致率**（κ / 一致率）：告诉你"这批题简单"，**不告诉你"这几个人是一伙的"**
- **DS / Dawid-Skene**（`bayesconsensus`）：给每个投票者估可靠度再加权。
  它自己 README 里写着这条边界："Dawid-Skene assumes agents err independently given the truth.
  Models that share training data make correlated mistakes, so a fleet of near-identical models
  can be confidently wrong together." —— **它知道这个边界，但不去处理它**

### quorum 的四层答案

| 问题 | quorum 的答案 |
|---|---|
| 有几份**真正独立**的证据？ | `nEffIndependent` —— bloc 数量，不是投票者数 |
| 谁在决定结论？ | bloc 划分 + **组决定性条目**（哪些条目上这一群整体决定了结果） |
| 结论会不会被推翻？ | bloc 归一化重算 → 逐条目的**改判清单** |
| 到底是哪一派错了？ | 需要**金标锚点**（`--anchor`）—— 无金标时**明确拒绝下这个结论** |

最后一条是本项目与所有现有工具最本质的差别：**不是它算得更准，是它知道自己算不出来什么。**

---

## 二、为什么现在做（调研实测）

GitHub Search API 实测（2026-12-11，见 [`research/2026-12-11-day7-quorum.md`](../research/2026-12-11-day7-quorum.md)）：

| 检索词 | 仓库数 | 头部星数 | 结论 |
|---|---|---|---|
| `dawid skene llm` | 4 | **1★** | 全部是 DS 变体，无一处理投票者相关性 |
| `llm judge panel agreement` | 3 | **0★** | 只有一致率统计，无 bloc 检测 |
| `shared blind spot llm judge` | 2 | **0★** | 学术向测量，且需要金标 |
| `correlated voters consensus` | **0** | — | 相关性投票者这个位置**完全空着** |
| `ensemble error correlation llm` | **0** | — | 同上 |
| `llm ensemble correlated errors` | **0** | — | 同上 |
| `vote correlation weighted voting` | **0** | — | 同上 |
| `llm ensemble voting` | 40 | 13★ | 全是「多模型投票」实现，不做相关性分析 |

**头部工具的星数对照**（说明需求真实存在，只是没人做细）：

| 项目 | Star | 定位 |
|---|---|---|
| langfuse | 38,494★ | AI 工程平台 |
| promptfoo | 28,260★ | Prompt / Agent 评测 |
| comet-ml/opik | 23,604★ | LLM 应用调试评测 |
| confident-ai/deepeval | 20,179★ | LLM 评测框架 |
| vibrantlabsai/ragas | 16,589★ | RAG 评测 |
| Giskard-AI/giskard-oss | 6,002★ | LLM Agent 评测 |
| huggingface/lighteval | 2,601★ | 评测工具包 |

评测框架是**几千到几万个星**的成熟赛道，但**没有一个人在做「投票者相关性」这一层**。

### 逐个读过的竞品（读 README 正文，不凭标题臆断）

| 项目 | Star | 它做什么 | **它明确不做什么** |
|---|---|---|---|
| [zensation-ai/voteworth](https://github.com/zensation-ai/voteworth) | 0★ | **最接近的竞品**。三件事：偏离多数时两人是否选同一答案、Kish 有效票数、面板最大来源占比 | **README 自承致命盲区**：「when one bloc holds the plurality, this method is blind」—— 大到**成为**多数的 bloc 永远不会"偏离多数"，因此永远测不出相关性。实测 20/20 次该 bloc 保持满权重 1.00，加权票与朴素票**完全相同** |
| [davccavalcante/bayesconsensus](https://github.com/davccavalcante/bayesconsensus) | 1★ | DS EM 估每 agent 混淆矩阵，按可靠度加权投票，SHA-256 审计链 | README 自陈 DS 假设"给定真值时 agent 错误独立"，共享训练数据的近同模型会**一起自信地错**；只给了建议（"去测 diversity"），没有相关性检出机制 |
| [Amna-Raheeba/vote-effective-sample-size](https://github.com/Amna-Raheeba/vote-effective-sample-size) | 0★ | 把样本一致率折成 n_eff，预测多数票准确率增益与**精度天花板** | 必须喂**带标注的小探针**；只处理**同模型多次采样**的自一致性场景，不处理**异构投票者面板**；自陈「does not measure any live LLM」 |
| [SergeiUstiugov/judge-blindspot](https://github.com/SergeiUstiugov/judge-blindspot) | 0★ | 测两个克隆 judge 的漏检向量 φ 系数（预注册、含 CI 与判定规则） | 需**金标 + 本地 Ollama 模型**；只测**两个**克隆；是测量研究不是工具 |
| [nathanaelhub/judge-audit](https://github.com/nathanaelhub/judge-audit) | 0★ | 已知正确答案上的准确率、自一致性、**误差 ICC**、k 票相当于几份独立票 | ICC 需**已知正解**才能算；无 bloc 检出、无改判清单、无 CI 门禁 |
| [theruviparambil/judgecheck](https://github.com/theruviparambil/judgecheck) | 0★ | 用机会校正一致率（κ）验证 judge 面板，394 测试 + 113 变异体门禁 | 只算一致率；明确说明不支持据此给 judge 排名、不支持解读 n_eff |
| [charlnoc/shared-blind-spot-vs-self-preference](https://github.com/charlnoc/shared-blind-spot-vs-self-preference) | 0★ | 在**错误步骤级别**区分"共享盲区"与"自我偏好"，机械式定位器 | 单模板域、每臂一对模型；是协议不是工具 |
| [raiyanyahya/ensemble](https://github.com/raiyanyahya/ensemble) | 13★ | 基于文件系统的多模型共识辩论：提案→互审→反驳→投票→综合 | 辩论流程编排，无相关性检出 |
| [sadrmanesh/llm-search-eval](https://github.com/sadrmanesh/llm-search-eval) | 4★ | 电商检索评测 + judge 面板 + 显著性检验 | judge 面板只是打分手段，不分析投票者结构 |

**差异化定位**：

> **quorum：不是算"大家有多一致"，而是算"结论背后有几份独立证据、是谁在决定、以及改判清单"。**

三个"没有"（**已按竞品实测逐条收紧**，不 overclaim）：

1. **没有工具在不用金标的前提下检出"同源投票集团"并给出改判清单。**
   `voteworth` 最接近，但它自己 README 承认对"当多数的 bloc"完全失明 ——
   而那恰恰是最危险的场景。
2. **没有工具对 bloc 检出做族错误率（FWER）控制。**
   候选群是从观测数据里筛出来的，直接逐个做检验会同时踩选择偏差和多重比较两个坑。
   本项目用 **max 统计量 + 子集枢转**解决（见 §3.3）。
3. **没有工具在无法判定"哪一派对"时明确拒绝下结论。**
   `judge-blindspot` / `judge-audit` / `vote-effective-sample-size` 都需要金标才能工作，
   但它们没把"没有金标"当成一个需要**显式声明**的状态。
   quorum 的 `--anchor` 是**可选**的：不提供时报告里明写"只能判定结论靠几份独立证据，
   无法判定哪一派是对的"。

> ⚠️ **一处过度声明的修正记录**：初版调研写过"没有工具计算投票者相关性"。
> 复核发现 `judge-blindspot` 与 `judge-audit` 都做了相关/ICC 测量，
> 该说法**不成立**。正确的空白是「**不依赖金标的 bloc 检出 + 改判清单 + FWER 控制**」。

---

## 三、核心机制

### 3.1 面板模型

面板 = 投票者（voter）× 条目（item）→ 标签（label）。两种输入形态都支持：

```jsonl
{"item": "case-01", "voter": "gpt-a", "label": "faulty"}
```

```json
{ "case-01": { "gpt-a": "faulty", "claude-x": "clean" } }
```

标签自动归一（`" Yes "` / `"yes"` / `"YES"` → 同一比较键），
缺失投票按**未作答**处理而不是按 0 票处理。

### 3.2 枢轴分析：一致性 ≠ 一伙

**关键设计**：不用一致率（κ）判 bloc，改用**枢轴（pivot）**。

> **枢轴条目** = 移除该投票者后，多数票结论会改变的条目。

理由很直接：一致率会被**简单条目稀释**。一批都很容易的题目，10 个投票者的一致率天然是 95%，
这跟"他们是不是一伙的"毫无关系。而枢轴条目问的是**决策层面**的同向性 ——
"在哪些题目上，你投了关键票"。

| 概念 | 度量什么 | 会不会被简单题目稀释 |
|---|---|---|
| 一致率 / κ | 答案是否相同 | **会** |
| 枢轴 Jaccard | 关键决策条目是否重叠 | 不会 |

三步检出流程：

1. **候选生成** —— 两个投票者若（枢轴交集 ≥ 2）或（同向异议 ≥ 3），建立候选关系
2. **完整连接聚类** —— 只有两簇之间**每一对**都相连才合并，
   避免"A~B、B~C ⇒ A,B,C 同组"的链式误合并
3. **随机化确认** —— 见 §3.3

### 3.3 FWER 控制：max 统计量 + 子集枢转

**这一步是 quorum 与所有竞品最本质的差别，也是最容易做错的地方。**

候选群是从**观测数据**里筛出来的（"枢轴看起来相关"才入选）。
如果对每个候选单独做检验，会同时踩两个坑：

- **(a) 选择偏差**：入选的候选本来就更"相关"，统计量偏大，p 值系统性偏小 → 真·独立投票者也会被判成 bloc
- **(b) 多重比较**：同时检验 C 个候选，族错误率 ≈ 1−(1−α)^C，远超 α

> **实测（未做修正时）**：α=0.05 的名义水平，端到端假阳性率高达 **15.8%**
> （异质边际独立面板，120 次试验），为名义水平的 3.2 倍。
> 也就是说，不做修正的工具，**每 6 次"检出 bloc"里就有 1 次是假的**。
> 复现命令：`npm run audit:fwer`（本项目受控口径下为 0.8%）。

**解法**：定义一个作用在数据上的统计量

```
T(data) = max { 组决定性条目数(c) : c ∈ 候选集(data) }
```

零分布由**条目内置换**生成，并且**每次置换都重跑整条流水线**（候选生成也用同样的阈值）。
这样 T(观测) 与 T(置换) 严格同分布，选择偏差 (a) 与多重比较 (b) 一次性解决。

```
p_c     = P( T(置换) ≥ obs_c )    ← 子集枢转：允许多个 bloc 同时被确认
p_全局  = P( T(置换) ≥ T(观测) )  = min_c p_c
```

用 `p_c < α` 作为确认门槛 ⇒ **族错误率 ≤ α**。

### 3.4 bloc 归一化：同 bloc 共享 1 票

```
权重(bloc 成员) = 1 / bloc 规模
```

同 bloc 的成员共享 1 票权重，消除冗余投票的放大效应。
归一化后重算每个条目的结论，与多数票对照 → **改判清单**。

改判分两种原因：

- **单一 bloc 垄断**：胜出票**全部**来自同一个 bloc → 实际只有 1 份独立证据
  （注意：必须用**多数票口径**判断，不能用归一化口径 ——
  归一化后单一 bloc 权重 ≤ 1，永远赢不过任何对手，那个条件在数学上不可达）
- **冗余堆叠**：多数票由高度相关的投票者堆叠而成

### 3.5 有效样本量

```
nEffIndependent = bloc 数量                              ← 真正的"几份独立证据"
nEff            = Σ [1 + (size − 1) · ρ̄]                 ← 信息量折算
                 （ρ̄ = bloc 内两两枢轴 Jaccard 均值）
redundancy      = 1 − nEffIndependent / V
```

`nEffIndependent` 是**整数**（几份证据），`nEff` 是**连续**（信息量）。
两者分开报，因为它们回答不同的问题。

### 3.6 三层结论模型

把"面板不可信"和"结论错了"混成一个红/绿，开发者会去修一个根本不存在的问题。

| 层 | 规则码 | 回答 |
|---|---|---|
| **证据层** | `QE001`–`QE010` | 面板本身能不能作为分析依据？不可信 → 整体 `UNTRUSTED`，弃权 |
| **结构层** | `QS001`–`QS013` | 面板里有几份独立证据？谁在决定结论？结论本身稳不稳？ |
| **仲裁层** | `QA001`–`QA010` | 结论是什么？多数票与修正结论是否一致？ |

### 3.7 可识别性边界（必须诚实说明）

> **无金标时，任何统计方法都无法判定"哪一派是对的"。**

能判定的是：**结论只靠几份独立证据支撑**、**结论由哪个 bloc 决定**。
要判定"哪个 bloc 是瞎的"，需要**金标锚点**（少量人工标注条目）。

quorum 支持 `--anchor`，锚点一旦给出（≥5 条），`QA005` 就能给出确定结论：

```
多数票准确率    15/20（75.0%）
bloc 归一化准确率 19/20（95.0%）
DS 后验准确率    15/20（75.0%）
```

**这条边界是方法论的一部分，不是缺陷。假装能判定是更糟的错误。**

### 3.8 退出码语义

| 码 | 含义 |
|---|---|
| `0` | 通过（无 error 级问题） |
| `1` | 发现问题（有 error 级仲裁问题） |
| `2` | 用法错误 |
| `3` | **证据不可信**（面板本身不满足分析前提）—— 与 1 分开，CI 才能区分"投票有问题"和"面板没数据" |

---

## 四、规则表

### 证据层

| 规则码 | 级别 | 含义 |
|---|---|---|
| `QE001` | error | 条目数不足 |
| `QE002` | error | 投票者数不足 |
| `QE003` | error | 面板退化 |
| `QE004` | warn | 单投票者独大 |
| `QE005` | warn | 标签无方差 |
| `QE010` | info | 证据层通过 |

### 结构层

| 规则码 | 级别 | 含义 |
|---|---|---|
| `QS001` | warn | 检出冗余投票 |
| `QS002` | error | 检出同源投票集团 |
| `QS003` | error | 独立单元不足 |
| `QS010` | info | 独立单元充足 |
| `QS011` | warn | bloc 划分不稳定 |
| `QS012` | warn | 独立证据数随种子波动 |
| `QS013` | warn | 结论随种子漂移 |

### 仲裁层

| 规则码 | 级别 | 含义 |
|---|---|---|
| `QA001` | error | 多数票被相关性推翻 |
| `QA002` | error | 单一 bloc 垄断结论 |
| `QA003` | warn | 投票冗余过高 |
| `QA004` | warn | DS 后验与多数票分歧 |
| `QA005` | error | 锚点判定多数票错误 |
| `QA010` | info | 仲裁一致 |

> 这张表由 `scripts/check-rules-sync.mjs` 与代码里的 `RULES` **自动对账**，
> 改了代码忘了改文档会被 `npm run check:rules` 直接判失败。

---

## 五、依赖清单

| 类型 | 内容 |
|---|---|
| 运行时依赖 | **无**（`dependencies: {}`） |
| 开发依赖 | **无**（`devDependencies: {}`） |
| Node.js | **≥ 20.6.0**（用 `node:test` / `node:assert/strict`） |
| 系统依赖 | 无。不连网、不起服务、不调模型、不写用户主目录 |

全部功能只用 Node.js 内置模块实现：
`node:fs`、`node:path`、`node:url`（CLI 与示例）、
`node:test` + `node:assert/strict`（测试）。

统计核心（`erfc` / `logGamma` / `logSumExp` / Wilson 区间 / Fisher 精确检验 /
Cramér's V / 二项尾）全部**手写**，不引任何统计库。

---

## 六、运行与部署

### 安装

```bash
git clone <this-repo> && cd quorum
npm link          # 可选：把 quorum 装到 PATH
```

不需要 `npm install`（无依赖）。

### 直接跑源码（最简）

```bash
node src/cli.mjs arbitrate --panel examples/fixtures/panel-coalition.jsonl
```

### 子命令

```bash
quorum arbitrate  --panel <file.jsonl> [选项]   # 仲裁（主命令）
quorum adapt      --in <file.json> [选项]       # 真实评测导出 → quorum 面板
quorum budget     --panel <file.jsonl> [选项]   # 预算 → 最优投票者组合
quorum stability  --panel <file.jsonl> [选项]   # 多种子自审
quorum rules
quorum version
```

三个新子命令的退出码都能用于 CI 门禁：

| 子命令 | 退出码 1 的条件 |
|---|---|
| `adapt` | 0（成功）；失败写 stderr 并返回 2 |
| `budget` | 检出**零边际收益投票者**（有投票者加了不改变结论口径） |
| `stability` | 综合评分 < 0.8（结论随种子显著变化，不可当确定结论用） |

| 选项 | 说明 |
|---|---|
| `--panel <path>` | 面板数据（JSONL 长表 或 JSON 宽表） |
| `--format <fmt>` | `text`（默认）/ `json` / `markdown` |
| `--out <path>` | 写到文件而不是标准输出 |
| `--labels <a,b,c>` | 期望的标签集合（逗号分隔） |
| `--anchor <path>` | 金标锚点文件（JSON 对象 `{ item: label }`），用于判定"哪一派是对的" |
| `--alpha <n>` | 随机化检验显著性水平（默认 0.05，族错误率受控） |
| `--min-shared-items <n>` | 组决定性条目数下限（默认 2） |
| `--min-shared-pivots <n>` | 候选关系的枢轴交集下限（默认 2） |
| `--min-shared-dissent <n>` | 候选关系的同向异议数下限（默认 3） |
| `--permutations <n>` | 随机化检验重复次数（默认 2000） |
| `--min-items <n>` | 最少条目数（默认 3） |
| `--restarts <n>` | DS 多起点重启次数（默认 5） |
| `--seed <n>` | DS 随机种子（默认 12345） |
| `--analysis-seed <n>` | 随机化检验种子（默认 987654321） |
| `--fail-on <mode>` | 门禁严格度：`error`（默认）/ `any` / `none` |
| `--quiet` | 不打印报告，只用退出码 |

### 离线演示

```bash
node examples/demo.mjs
```

8 个场景跑一遍并自带 **58 条断言**，不需要网络、不需要模型。

### 当 CI 门禁用

```yaml
# .github/workflows/quorum.yml
- name: 投票面板相关性审计
  run: |
    node quorum/src/cli.mjs arbitrate \
      --panel ./eval/judge-panel.jsonl \
      --anchor ./eval/gold-anchors.json \
      --format markdown \
      --out ./quorum-report.md
```

`--format json` 的输出可直接给 CI 解析
（`status` / `trustworthy` / `stats` / `structure` / `agreement` / `effective` /
`reliability` / `anchor` / `items` / `diffs` / `issues`）。

### 部署形态

纯 CLI，无服务、无数据库、无容器编排。CI 里 `checkout` 完直接 `node` 跑即可。

---

## 七、示例输出（真实运行结果，逐字复制）

### 7.1 同源联盟场景

```bash
$ node src/cli.mjs arbitrate --panel examples/fixtures/panel-coalition.jsonl
```

```text
══════════════════════════════════════════════════════════════════════════
 quorum · 多投票者共识仲裁（相关性感知）
══════════════════════════════════════════════════════════════════════════
 状态   WARN
 面板   20 条目 · 5 投票者 · 2 标签
 分歧   6 个条目存在分歧

── 一致性（描述性 · 不用于 bloc 判定） ─────────────────────────────
 投票对                n   一致率   偶然一致      κ
 claude-x      gemini-y       20    95.0%      50.0%    0.900
 claude-x      gpt-a          20    75.0%      50.0%    0.500
 claude-x      gpt-b          20    75.0%      50.0%    0.500
 claude-x      gpt-c          20    70.0%      50.0%    0.400
 gemini-y      gpt-a          20    70.0%      47.5%    0.429
 gemini-y      gpt-b          20    80.0%      48.5%    0.612
 gemini-y      gpt-c          20    75.0%      48.0%    0.519
 gpt-a         gpt-b          20    90.0%      57.5%    0.765
 gpt-a         gpt-c          20    95.0%      60.0%    0.875
 gpt-b         gpt-c          20    95.0%      56.0%    0.886
 ⚠ 一致率高只说明"这批题简单"，不说明"这两个人是一伙的"
   κ 不参与 bloc 判定 —— 判定改用枢轴一致性 + 条目内置换确认检验

── 枢轴剖面（移除该投票者后结论会变的条目） ─────────────────────────
 投票者          枢轴数   支撑多数  异议   枢轴条目
 claude-x           1        15     5   item-11
 gemini-y           2        16     4   item-03,item-11
 gpt-a              4        18     2   item-07,item-08,item-13,item-19
 gpt-b              6        20     0   item-03,item-07,item-08,item-11,item-13,item-19
 gpt-c              5        19     1   item-03,item-07,item-08,item-13,item-19

── bloc 划分（系统性地一起行动的投票者群） ──────────────────────────
 确认检验零假设：投票者在条目内可交换（条目内置换）· 判据：组决定性条目数
 bloc 0  gpt-a, gpt-b, gpt-c                      组决定性 4 条 · 随机化 p=2.70e-2
         组决定性条目：item-07, item-08, item-13, item-19
         零分布：中位数 2 · p95 3 · 最大 5
         共享盲区条目：item-07, item-08, item-13, item-19（4 条）
 bloc 1  claude-x                                 独立投票者
 bloc 2  gemini-y                                 独立投票者

 被否决的候选（统计检验不通过 → 视为独立投票者）
   ✗ [claude-x, gemini-y] 组决定性条目 1 条 < 2

── 有效样本量 ─────────────────────────────────────────────────────────
 投票者数        5
 独立单元数      3（bloc 数量）
 信息量折算 n_eff 4.53
 冗余度          40.0%
```

（后接「投票者可靠度」「多数票 vs 相关性修正」「改判清单」「问题清单」几节，
完整内容见 §7.4。）

退出码 `1`。

**这份输出讲的故事**：5 个投票者，**只提供 3 份独立证据**，冗余度 40%。
`gpt-a/b/c` 被检出为同源 bloc（随机化 p=2.7e-2，族错误率受控），
在 `item-07/08/13/19` 上集体决定了结论 —— 这 4 个条目的多数票被推翻。
`claude-x` 与 `gemini-y` 也被提议为候选，但**检验没通过**，于是正确地留在独立池里
（工具明确列出"被否决的候选"，而不是悄悄丢掉）。

### 7.2 独立投票者场景（对照组）

```bash
$ node src/cli.mjs arbitrate --panel examples/fixtures/panel-independent.jsonl
```

```text
── bloc 划分（系统性地一起行动的投票者群） ──────────────────────────
 确认检验零假设：投票者在条目内可交换（条目内置换）· 判据：组决定性条目数
 bloc 0  claude-x                                 独立投票者
 bloc 1  gemini-y                                 独立投票者
 bloc 2  gpt-a                                    独立投票者
 bloc 3  gpt-b                                    独立投票者
 bloc 4  gpt-c                                    独立投票者

── 有效样本量 ─────────────────────────────────────────────────────────
 投票者数        5
 独立单元数      5（bloc 数量）
 信息量折算 n_eff 5.00
 冗余度          0.0%
```

退出码 `0`。同样 5 个投票者，只是错误模式不相关 → **不产生任何改判**。
这是工具的**特异性检验**：不会因为"投票者多"就乱报警。

### 7.3 金标锚点判定

```bash
$ node src/cli.mjs arbitrate --panel examples/fixtures/panel-coalition.jsonl \
                              --anchor examples/fixtures/panel-coalition.truth.json
```

```text
── 金标锚点判定（解决无金标时的可识别性边界） ───────────────────────
 锚点条目 20 条
 多数票准确率    15/20（75.0%）
 bloc 归一化准确率 19/20（95.0%）
 DS 后验准确率    75.0%

 每个 bloc 的锚点准确率（哪个 bloc 是瞎的 —— 有金标才可判定）
   bloc 0 [gpt-a, gpt-b, gpt-c] 16/20（80.0%）
   bloc 1 [claude-x] 18/20（90.0%）
   bloc 2 [gemini-y] 19/20（95.0%）
```

退出码 `1`（触发 `QA005`）。

**这是本项目的核心价值**：有金标时，**多数票 75% 的准确率被证明是错的**，
修正口径是 95%。gpt bloc 是准确率最低的一组（80%）。

> 不给 `--anchor` 时，同一段落会变成：
> `未提供锚点（--anchor）：只能判定"结论靠几份独立证据"，无法判定"哪一派是对的" —— 这是方法论边界，不是缺陷。`

### 7.4 改判清单与问题清单

```text
── 多数票 vs 相关性修正 ──────────────────────────────────────────────
 两者结论一致    16/20 条目（80.0%）
 多数票可决率    100.0%
 修正后可决率    100.0%

── 改判清单（多数票 → 修正结论） ─────────────────────────────────────
 ✗ item-07
     多数票 clean（3 票）→ 修正 faulty
     独立支撑 2/3 个 bloc · DS 后验 clean（100.0%）
     原因：胜出票全部来自同一个 bloc，实际只有 1 份独立证据
 ✗ item-08
     多数票 clean（3 票）→ 修正 faulty
     独立支撑 2/3 个 bloc · DS 后验 clean（100.0%）
     原因：胜出票全部来自同一个 bloc，实际只有 1 份独立证据

── 问题清单 ───────────────────────────────────────────────────────────
 ⚠ QS001 检出冗余投票
     5 个投票者只提供 3 份独立证据（冗余度 40.0%）
 ✗ QS002 检出同源投票集团
     bloc [gpt-a, gpt-b, gpt-c] 在 4 个条目上整体决定了面板结论（item-07, item-08, item-13, item-19），条目内置换检验 p=2.70e-2
 ✗ QA001 多数票被相关性推翻
     4/20 个条目上，bloc 归一化结论与多数票不一致
```

### 7.5 JSON 输出（给 CI）

```bash
$ node src/cli.mjs arbitrate --panel examples/fixtures/panel-coalition.jsonl --format json
```

```json
{
  "status": "warn",
  "trustworthy": true,
  "stats": {
    "itemCount": 20,
    "voterCount": 5,
    "labelCount": 2,
    "cellCount": 100,
    "answeredCells": 100,
    "density": 1,
    "contestedItems": 6,
    "majorityFlips": 4,
    "dsDisagreements": 0
  },
  "effective": {
    "rawVoters": 5,
    "blocCount": 3,
    "nEff": 4.533333333333333,
    "nEffIndependent": 3,
    "redundancy": 0.4
  },
  "diffs": [
    {
      "item": "item-07",
      "majorityLabel": "clean",
      "majorityVotes": 3,
      "normalizedLabel": "faulty",
      "normalizedWeight": 2,
      "supportBlocs": 2,
      "totalBlocs": 3,
      "dsLabel": "clean",
      "dsConfidence": 0.9999999999999996,
      "reason": "胜出票全部来自同一个 bloc，实际只有 1 份独立证据"
    }
  ]
}
```

> `stats` 里还有 `perVoterAnswers` / `perItemAnswers` / `perLabelCounts` /
> `unanimousItems` / `duplicateConflicts` 等明细字段，这里省略。
> `dsConfidence` 是浮点精度尾数（0.9999999999999996），报告的文本口径会四舍五入成 `100.0%`。

---

## 八、第二周迭代（v0.1.0 → v0.2.0）

第一周交付的是**诊断工具**：给你一个面板，告诉你结论靠几份独立证据支撑。
第二周补上三件事，让它能进入真实工作流：

| 迭代 | 补的是什么 | 为什么第一周做不了 |
|---|---|---|
| **① 适配器层** | 从 promptfoo / Langfuse 导出直接读入 | 第一周只吃一种长表格式，真实用户第一道坎就是转换 |
| **② 预算-独立证据曲线** | 给定钱，最优投票者组合是什么 | 第一周只能事后诊断，不能事前决策 |
| **③ 多种子稳定性自审** | 工具审自己的结论 | 第一周不知道自己给出的数字是确定的还是随机的 |

### 8.1 适配器层：真实导出直接读入

```bash
# promptfoo: promptfoo eval --output results.json
quorum adapt --in results.json --out panel.jsonl

# Langfuse: GET /api/public/v3/scores 的响应导出
quorum adapt --in scores.json --voter-path metadata.judge_model --out panel.jsonl
```

**为什么 promptfoo 的导出能直接当面板用**：它的评测网格本来就是
「多个被测对象 × 多个用例」，和「多个投票者 × 多个条目」是同一个数学结构。
`provider` → 投票者，`testCase.vars` → 条目，判定结果 → 标签。

**这一层最重要的纪律**：**运行失败 ≠ 判定为负**。

```text
$ quorum adapt --in examples/fixtures/promptfoo-export.json
{"item":"case-01","voter":"openai:gpt-4o","label":"pass"}
{"item":"case-01","voter":"anthropic:claude","label":"pass"}
{"item":"case-01","voter":"google:gemini","label":"fail"}
...
{"item":"case-04","voter":"anthropic:claude","label":"pass"}
{"item":"case-04","voter":"google:gemini","label":"pass"}
{"item":"case-05","voter":"anthropic:claude","label":"pass"}
{"item":"case-05","voter":"google:gemini","label":"fail"}
...
 ⚠ 丢弃 2/18 行（provider-error=1, ungraded=1）。丢弃的行按「弃权」处理，**没有**当成负票计入 —— 否则会凭空造出反对票。
 ✓ promptfoo：采纳 16/18 行，3 个投票者 → stdout
```

注意 `case-04` 只有 2 票（gpt 那格调用失败被弃权）、`case-05` 只有 2 票（未评分被弃权）。
如果把失败行当成负票，这两行会凭空多出反对票，直接改变面板结论 ——
**而所有中间量看起来都正常**。

三条硬规则（都有回归测试钉住）：

1. **失败行 / 未评分行一律弃权**，不产生投票记录。官方文档明确说
   `gradingResult` 缺失意味着「未评分」，此时顶层 `score` 可能是残留默认值，
   拿它兜底会凭空造出一张赞成票。
2. **分数 → 标签的阈值必须显式可配**，默认 0.5。不同 rubric 的分数分布完全不同，
   0.6 分在 A rubric 是合格、在 B rubric 是刚过线。
3. **元数据里的「模型家族」是声明型证据，不是行为证据**。
   `openai:gpt-4o` 看起来像「一个模型」，但 quorum 的立论是**行为上的相关性**
   才是证据，名字像不算。适配层把家族信息带出来只作交叉校验，绝不替代 bloc 检出。

### 8.2 预算-独立证据曲线：从诊断到采购决策

```bash
quorum budget --panel panel.jsonl --anchor gold.json --costs costs.json
```

```text
 quorum · 预算-独立证据曲线
══════════════════════════════════════════════════════════════════════════
 口径        归一化准确率（基于金标锚点）
 组合枚举    穷举（保证全局最优）
 已评估组合  31

── 单投票者画像 ─────────────────────────────────────────────────────
 投票者          成本   独立证据  多数票准确  归一化准确
 claude-x          1.00         1       90.0%       90.0%
 gemini-y          1.00         1       95.0%       95.0%
 gpt-a             1.00         1       75.0%       75.0%
 gpt-b             1.00         1       75.0%       75.0%
 gpt-c             1.00         1       80.0%       80.0%

── 帕累托前沿（成本 → 目标口径，不可被支配的组合） ──────────────────
 成本   投票者数  独立证据  多数票准确  归一化准确  组合
   1.00         1         1       95.0%       95.0%  gemini-y

── 推荐组合 ─────────────────────────────────────────────────────────
 组合        claude-x + gemini-y + gpt-b
 成本        3.00（全量面板 5.00）
 归一化准确率       0.95
 多数票准确  95.0%
 归一化准确  95.0%
 独立证据    3 份
 打平组合    31 个在统计上与最优打平 —— 差异在噪声内，非显著优劣
 可省        2.00（40.0%）
 依据        与最高归一化准确率在统计上打平的组合有 31 个；取其中目标值最高（95.0%）、独立证据最多（3 份）且成本最低者

── 可替代冗余投票者（推荐方案淘汰了它们） ───────────────────────
   注：这不等于「它们对结论没有贡献」——它们可能正是当前面板里决定多数票的票。
      它说明的是：换成另一个方案，可以达到同样的效果而不必用它们。
 ⚠ gpt-a（成本 1.00）
     原因      与推荐方案同源 —— 同属 bloc [gpt-a, gpt-b, gpt-c]，提供的是重复证据
     等价替代  claude-x + gemini-y + gpt-b（成本 3.00，同样达到 0.95）
 ⚠ gpt-c（成本 1.00）
     原因      与推荐方案同源 —— 同属 bloc [gpt-a, gpt-b, gpt-c]，提供的是重复证据
     等价替代  claude-x + gemini-y + gpt-b（成本 3.00，同样达到 0.95）
 合计      淘汰 2 个投票者（成本 2.00）
```

**读法**：全量 5 个投票者要花 5 份成本，但只提供 3 份独立证据。
推荐组合 `claude-x + gemini-y + gpt-b` —— **砍掉 2 个同源克隆**，
成本降 40%，归一化准确率反而从多数票口径的 75% 提到 95%。

#### 两种"冗余"是两个不同的问题，必须分开说

工具会报两种看起来都像"这个 judge 可以砍"的结论，但它们测的是**不同的东西**：

| 口径 | 问的问题 | 在本面板上的结果 |
|---|---|---|
| **留一零边际** | 从**全量面板**里去掉它，目标口径会不会变差？ | `gpt-a` 去掉后 4 人面板掉到 75% → **不报** |
| **可替代冗余** | 是否存在**不含它**的等价最优解？ | `gpt-a` / `gpt-c` → **都报**，且给出淘汰原因 |

为什么留一口径会漏报？因为**克隆之间互相替补**：删掉一个克隆，另一个克隆还在多数票里，
多数票翻转、结论变差；删掉两个克隆，反而回到"两份独立证据 + 一张弱票"的干净结构，准确率回到最优。

所以报告里必须同时写清两件事：

- `gpt-a` 在**当前全量面板**里是**有贡献的**（它参与决定多数票）；
- 但它**不是达到最优水平所必需的**（`claude-x + gemini-y + gpt-b` 一样好，还便宜）。

淘汰原因分三类：`same-bloc`（与推荐方案同源，提供重复证据）、
`weaker`（单点表现低于推荐方案里最弱的成员）、`equivalent`（存在等价的更省方案）。

> **留一零边际的输出仍然保留** —— 它回答的是"这个 judge 的这一票真的在起作用吗"，
> 这是可替代冗余回答不了的问题。两个口径都报，但绝不混成一个词。

**没有金标时口径会切换**，纵轴变成「独立证据单元数」而不是准确率：

> 无金标时，任何统计方法都无法判定"哪一派是对的"。
> 能判定的是**结论靠几份独立证据支撑**。
> 所以预算曲线在无金标时给出的是**准确率的上界代理**，
> 报告里必须区分这两者，不能混着说。

**一个反直觉但真实的现象**（已写成回归测试）：独立证据数**不是**投票者数的单调递减函数。

```text
 gpt-a + gpt-b + gpt-c          → 独立证据 3   （共享盲区只有 3 条，bloc 检不出，各自算独立）
 + claude + gemini（5 人面板）  → 独立证据 3   （共享盲区证据充分，gpt 三兄弟塌成 1 个 bloc）
 4 人面板（3 gpt + 1 独立）      → 独立证据 4
```

少一个同源投票者，bloc 就可能检不出来，独立证据数反而"上升"。
所以**「去掉某个投票者让独立证据变多」不能作为砍掉它的理由** —— 报告里对此有明确标注。

### 8.3 多种子稳定性自审：工具审自己

quorum 的仲裁流程里有两处随机性：DS 的多起点重启、bloc 检验的置换序列。
**同一个面板换个种子可能得到不同结论。** 这不是 bug，是统计方法的固有性质。

```bash
quorum stability --panel panel.jsonl --seeds 8
```

```text
 quorum · 多种子稳定性自审
══════════════════════════════════════════════════════════════════════════
 综合评分    1.000  stable
 判定        结论在所有种子下高度一致，可以放心当作确定结论使用
 种子数      6

── 分项评分（取短板，非平均） ───────────────────────────────────────
 bloc 成对一致率  1.000
 改判清单 Jaccard 1.000
 独立证据稳定性   1.000
 条目标签稳定性   1.000
 结论一致性       1.000

── 各种子运行 ───────────────────────────────────────────────────────
 种子          状态    bloc 数  独立证据  改判数  改判条目
           1 warn          3         3       4  item-07, item-08, item-13, item-19
        7920 warn          3         3       4  item-07, item-08, item-13, item-19
       15839 warn          3         3       4  item-07, item-08, item-13, item-19
       23758 warn          3         3       4  item-07, item-08, item-13, item-19
       31677 warn          3         3       4  item-07, item-08, item-13, item-19
       39596 warn          3         3       4  item-07, item-08, item-13, item-19

── 最坏情况 ─────────────────────────────────────────────────────────
 种子 1：独立证据 3 · bloc 3 个
 改判条目 item-07, item-08, item-13, item-19
```

**为什么要做这件事**：当工具告诉用户「结论只靠 3 份独立证据支撑」时，
这个「3」在各种子下稳不稳定？如果不稳定，用户拿到的不是结论而是**一个随机变量** ——
而他很可能只跑了一次，恰好拿到个稳定的好结果就去汇报「我们的面板很可靠」。

四项指标：

| 指标 | 口径 | 为什么用这个 |
|---|---|---|
| bloc 成对一致率 | 每一对投票者是否在所有种子下都同 bloc | 比"bloc 数量是否相同"严格 —— 数量相同但成员换了会失分 |
| 改判清单 Jaccard | 两两相似度的**最小值** | 用最坏情况，不是平均值 —— 最坏情况才是用户会踩的坑 |
| 独立证据稳定性 | 极差按投票者数归一 | 这是最关键的对外数字，它抖结论就抖 |
| 条目标签稳定性 | 修正结论在各子下是否一致 | 结论漂移的条目必须点名 |

综合评分**取各项最小值**（短板决定上限），不取平均。

#### 什么时候会不稳定：一个真实的边界面板

上面那个 5 人面板是**稳健**的（各种子结论完全一致）。但工具必须能回答反面问题：
**什么时候不该相信自己的数字？**

`examples/fixtures/panel-borderline.jsonl` 就是这样的面板 —— 从旗舰面板里抽出
`gpt-a + claude-x + gemini-y` 三人。少了一个同源克隆之后，
「共享盲区」的证据量正好卡在检出阈值边缘：**bloc 有时检出、有时检不出**。

```bash
quorum stability --panel examples/fixtures/panel-borderline.jsonl --seeds 8
```

```text
 综合评分    0.000  unstable
 判定        结论随随机种子显著变化 —— 当前数字是随机变量的一个样本，不能当作确定结论
 种子数      8

── 分项评分（取短板，非平均） ───────────────────────────────────────
 bloc 成对一致率  0.500
 改判清单 Jaccard 1.000
 独立证据稳定性   0.667
 条目标签稳定性   0.750
 结论一致性       0.000

── 各种子运行 ───────────────────────────────────────────────────────
 种子          状态    bloc 数  独立证据  改判数  改判条目
           1 pass          3         3       0  —
        7920 pass          3         3       0  —
       15839 warn          2         2       0  —
       23758 pass          3         3       0  —
       31677 warn          2         2       0  —
       39596 pass          3         3       0  —
       47515 warn          2         2       0  —
       55434 warn          2         2       0  —

── 最坏情况 ─────────────────────────────────────────────────────────
 种子 15839：独立证据 2 · bloc 2 个
 改判条目 无

 ⚠ 5 个条目的结论在种子之间漂移（25.0%）
   item-07: faulty / 
   item-08: faulty / 
   item-11: faulty / 
   item-13: faulty / 
   item-19: faulty / 
```

**这才是最危险的情形**：8 次运行里，4 次 `pass`、4 次 `warn`，
**独立证据数在 2 和 3 之间来回摆**，5 个条目的结论时而 `faulty` 时而"无结论"。
用户如果只跑一次（默认种子），很可能恰好拿到 `pass` + 独立证据 3，
然后据此汇报"我们的三人面板有 3 份独立证据支撑"——**换个种子就翻**。

所以稳定性子命令的退出码是：`unstable` → 1（门禁应当阻断），
`stable` / `mostly-stable` → 0。

**稳定性可以并入主报告**，产生三条新规则：

```bash
quorum arbitrate --panel panel.jsonl --stability
```

| 规则码 | 级别 | 含义 |
|---|---|---|
| `QS011` | warn | bloc 划分不稳定 |
| `QS012` | warn | 独立证据数随种子波动 |
| `QS013` | warn | 结论随种子漂移 |

> ⚠ **语义要分清**：不传 `--stability` 是「**没测过**」，不是「测过且稳定」。
> 所以不传时不会产生这三条规则 —— 但也不会有任何"稳定"的保证。

### 8.4 优化前后对比

| 维度 | v0.1.0 | v0.2.0 |
|---|---|---|
| 输入格式 | 只吃长表 JSONL | **promptfoo / Langfuse 导出直读**，含失败行弃权处理 |
| 数据接入成本 | 手工转换（易把失败行变成负票） | **一条命令**，且转换语义有测试钉住 |
| 使用场景 | 事后诊断「我的面板可靠吗」 | **事前决策**「预算怎么分配」+ 事后诊断 + **自审** |
| 结论确定性 | 不报告（用户默认数字是确定的） | **多种子自审**，不稳定时显式报 QS011–QS013 |
| 规则码 | 13 条（QE 6 / QS 4 / QA 6） | **16 条**（QE 6 / QS 7 / QA 6） |
| 测试用例 | 88 | **145**（+57：适配器 23 / 预算 22 / 稳定性 12） |
| 模块数 | 7 | **10**（+ adapters / budget / stability） |
| CLI 子命令 | 3（arbitrate / rules / version） | **6**（+ adapt / budget / stability） |
| 演示场景 | 5 场景 22 条断言 | **8 场景 58 条断言** |
| 冗余口径 | 无 | **两种**（留一零边际 / 可替代冗余，附淘汰原因） |

**修掉的真 bug**（每个都有回归测试）：

1. **`buildPanel` 不幂等** —— 传已构建的 panel 会把它的内部字段当宽表重新解析，
   **5 个投票者的面板变成 20 个投票者**。不报错，只是所有数字失去意义。
2. **适配器把失败行当负票** —— 会凭空造出反对票，面板结论随之失真。
3. **`bump()` 混用对象与 Map 语义** —— 传 Map 时计数器静默停在 0，
   导致所有行被判成 `other-score-name` 丢弃。
4. **预算推荐选出单投票者** —— 点估计最高但没有独立证据结构。
5. **预算推荐在打平组里选了准确率低的** —— 排序优先级应为「目标值 → 独立证据 → 成本」。
6. **稳定性模块 TDZ 崩溃** —— 内层 `const j` 与外层循环变量 `j` 同名。
7. **留一零边际在同源面板上系统性漏报** —— "去掉一个克隆"会破坏多数票，
   于是所有克隆都"不可砍"，而组合层面明明能砍掉两个。
   补上**可替代冗余**口径（存在不含它的等价最优解）后才暴露出真相。
8. **源码里混进了裸 NUL 字节** —— `\x00` 转义序列被写成了真实的控制字符，
   文件被 grep / ripgrep 判定为二进制，搜索静默失效。已全部改回转义写法。

---

## 九、测试

```bash
npm test          # node --test
npm run demo      # 离线 8 场景演示 + 58 条断言
npm run lint      # node --check 各入口
npm run check:rules   # README 规则表 ↔ 代码 RULES 对账
npm run verify    # lint + check:rules + test
```

当前 **145 个用例全绿**，分布：

| 测试文件 | 用例数 | 覆盖 |
|---|---|---|
| `test/correlation.test.mjs` | 27 | 两两一致性、枢轴剖面、bloc 检出、置换检验、有效样本量 |
| `test/arbitration.test.mjs` | 21 | 三层判定、规则触发、锚点判定、改判清单 |
| `test/adapters.test.mjs` | 23 | **promptfoo / Langfuse 导出解析、失败行弃权、阈值与标签映射** |
| `test/budget.test.mjs` | 22 | **组合枚举、帕累托前沿、推荐优先级、零边际收益检测、可替代冗余分析** |
| `test/stability.test.mjs` | 12 | **多种子自审、分项指标口径、参数校验、结果可复现** |
| `test/stats.test.mjs` | 15 | `erfc` / `logGamma` / Wilson 区间 / Fisher / Cramér's V / 随机数 |
| `test/panel.test.mjs` | 9 | 面板构造、标签归一、重复投票、多数票基线 |
| `test/dawidskene.test.mjs` | 8 | DS EM 拟合、可靠度估计、后验标签 |
| `test/docs.test.mjs` | 5 | README 示例逐行对账、规则表对账、用例数自洽 |
| `test/fwer.test.mjs` | 3 | **族错误率受控性的回归护栏** |

### 族错误率实测（可复现）

```bash
$ npm run audit:fwer
```

```text
quorum · 族错误率（FWER）端到端实测
面板：独立投票者（真值上不该检出任何 bloc）

 场景                    受控口径        未受控口径
 ─────────────────────────────────────────────────────
 异质边际 5 投票者             受控   0.8%   未受控  15.8%   (α=5%, 120 次试验)
 平衡边际 5 投票者             受控   0.0%   未受控  12.5%   (α=5%, 120 次试验)
 异质边际 8 投票者             受控   0.0%   未受控   0.0%   (α=5%, 120 次试验)

 结论：
✓ 通过
   未受控口径在异质边际下假阳性率 15.8%，为名义水平的 3.2 倍
```

> **未受控口径** = 每个候选用自己条件下的零分布单独检验（朴素做法）。
> **受控口径** = 本项目的 max 统计量 + 子集枢转。
> 独立面板上真值上不该检出任何 bloc，所以面板里的假阳性率就是族错误率。
> `test/fwer.test.mjs` 把"受控口径假阳性率 ≤ 2α"锁成回归测试 ——
> 哪天有人把 max 统计量改回逐候选独立检验，这个测试立刻失败。

---

## 十、已知边界

诚实说明这个工具**做不到什么**：

1. **无金标时判不了"哪一派对"**。这是统计上的可识别性边界，不是实现缺陷。
   需要 `--anchor`（≥5 条人工标注）才能给出确定结论。
2. **相关不等于同源**。bloc 检出的证据是"在决策层面系统性地一起行动"，
   不能证明它们**因果上**来自同一个模型。工具报告的是统计事实，不解释成因。
3. **标签必须能对齐**。`normalizeLabel` 做大小写与空白归一，
   但 `"有缺陷"` 与 `"buggy"` 是两个标签 —— 跨语言/跨术语的标签需要你先映射。
4. **只分析你喂给它的投票**。工具不调用模型、不跑推理、不拉数据。
   它的输入是**已经产出的投票记录**。
5. **随机化检验的分辨率下限是 1/(permutations+1)**。默认 2000 次 → p 最小 4.98e-4。
   需要更小的 p 值就调大 `--permutations`（代价是线性变慢）。

---

## 十一、相关文档

- [`ARCHITECTURE.md`](./ARCHITECTURE.md) —— 模块划分、依赖图、9 条设计决策、"为什么不做的事"
- [`../research/2026-12-11-day7-quorum.md`](../research/2026-12-11-day7-quorum.md) —— Day 7 调研日报（原始检索数据、竞品逐个核验、痛点证据链）
- 规则表：`node src/cli.mjs rules`
- 示例面板：`node examples/make-fixtures.mjs`（可重新生成 fixtures）

## License

MIT

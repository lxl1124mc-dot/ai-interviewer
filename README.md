# AI 面试官 Agent · RAG + LoRA 微调赋能版

一个本地运行的网页版 AI 模拟面试系统：上传简历 → AI 定岗 → 三阶段面试 → 四维评分报告 → 历史纵向对比。

> 《大模型基础与提示词工程》实验一「AI Agent 开发」的升级版。
> 在原有 **传统 API 调用 Agent** 的基础上，接入 **本地 RAG 检索增强** 与 **真实 LoRA 参数微调实验**，把「只靠提示词驱动大模型」升级为「知识可追溯、能力可训练、效果可验证」的 Agent 工程实践。

---

## 一、这次升级到底做了什么

| 维度 | 实验一原型（传统 API Agent） | 本次升级版 |
| --- | --- | --- |
| 知识来源 | 简历 + 写死在提示词里的岗位描述 | **本地知识库 139 块**（7 份岗位 JD + 66 道结构化题库 + 139 词技能词典），实时检索后注入 |
| 岗位推荐依据 | 模型凭参数自由发挥 | 先检索 Top-4 JD 片段，要求模型引用来源编号作答 |
| 技术面出题 | 模型临场生成，易泛化、重复 | 按岗位检索 Top-8 题库，硬性要求 6 题中至少 4 题基于题库改写 |
| 结果可追溯 | 无 | 每条命中带 `source / job / section / score / hits`，前端展示检索面板 |
| 模型能力定制 | 仅提示词工程 | 增加 **Qwen3-0.6B + LoRA** 真实参数微调实验，含数据集、训练日志、基座/微调对照 |
| 工程完整性 | 单机演示 | 新增 `/api/retrieve` 检索接口、知识库生成脚本、可复现训练与评测脚本 |

**一句话概括赋能关系**：RAG 解决「Agent 说什么有依据」，LoRA 实验回答「不换大参数模型时，领域微调能做到什么、做不到什么」；两者一个进主链路，一个做独立验证与工程取舍，共同把传统 API Agent 扩展成可检索、可训练、可评估的系统。

---

## 二、可实现的功能

### 主链路（用户可用）

- **简历解析**：PDF / DOCX / 纯文本粘贴，浏览器本地解析，简历文件不上传服务端
- **AI 定岗（RAG 增强）**：检索 7 份岗位 JD，推荐 3 个匹配岗位并生成公司画像；界面展开「知识库检索来源」可看到命中的文件名、考察点与相关度
- **两种模式**：全真模拟（摄像头 + 麦克风检测）、文字练习
- **三阶段面试（RAG 增强）**：人事面 8 题 → 技术面 6 题 → 岗前提问 2 轮（到岗时间 / 地点 / 薪资三确认）；技术面启动时按岗位从题库检索并注入，阶段标注 `[人事面 2/8]` 由前端解析，保证进度条不跳变
- **评分诚实性**：未作答或过短回答按 0 分；有效回答不足一半时结论强制为「未完成」，四维分数不超过 40
- **报告可视化**：四维雷达图、逐题反馈脑图（人事面 / 技术面双中枢，点击展开）、分类学习建议
- **历史记录**：`localStorage` 保存最近 30 场，支持完整报告回看与上一次雷达图叠加对比；首页显示近 5 次维度均值虚线 + 最近一次实线
- **界面**：Canvas 2D 星海背景（粒子漂移 / 邻近连线 / 鼠标视差），桌面与手机自适应

### 离线实验链路（可复现）

- `/api/retrieve` 检索接口：按关键词、类型（`jd` / `question`）、岗位名过滤，返回带来源的 Top-K 片段
- `gen_security_kb.js`：从网安题库自动补生成安全方向 JD 与题目 CSV（修掉网安简历在通用 JD 中零命中的问题）
- `finetune/build_dataset.py`：把 66 道题转化为 132 条指令微调样本
- `finetune/train_lora.py`：在 Qwen3-0.6B 上做真实 LoRA 微调，输出 18MB adapter 与逐 epoch loss 日志
- `finetune/eval_compare.py`：同一提示词下基座模型 vs LoRA 模型贪心解码对照，输出 `compare.json`

---

## 三、RAG 技术细节

### 3.1 知识库构成

`knowledge/` 下全部为纯文本 / CSV，无外部向量数据库、无第三方依赖，启动即加载：

| 数据 | 数量 | 说明 |
| --- | --- | --- |
| `jd/知识库-01` ～ `06` | 6 份 | 前端、后端、算法、数据分析、产品、测试开发的岗位能力模型与「考察点」 |
| `jd/知识库-07-网络安全方向.txt` | 1 份 | 由 `gen_security_kb.js` 从 `data-sec.js` 生成，覆盖网安 4 个细分岗位 |
| `题库-全部题目.csv`、`题库-安全方向.csv` | 66 题 | 含题型、题干、作答提示、评分关键词(权重)、参考要点 |
| `岗位技能词典.csv` | 139 词 | 技能词及权重分级：核心 5 / 重要 4 / 一般 3 / 侧翼 2 |

切块策略：JD 按「岗位定位与技能分级」+ 每个「考察点 N」切成独立块，题库一行一块。启动时共构建 **139 块（JD 73 + 题目 66）、11 个岗位标签、139 个技能词**。

### 3.2 检索算法（`rag.js`）

不依赖 embedding 模型，采用可解释的倒排索引 + IDF 加权：

1. **分词**：英文 / 数字按整词 `[a-z][a-z0-9+.#-]{1,}` 提取；中文按 **2-gram** 切分并去停用词（无需中文分词器即可覆盖「幂等」「正则」「三次握手」等术语）
2. **技能词典加权**：命中词典的词按 `w *= (1 + 权重 / 3)` 放大，核心技能区分度高于普通虚词
3. **IDF 抑制高频词**：`IDF[t] = log(1 + N / (1 + df[t]))`，N 为总块数
4. **岗位强过滤与同源加权**：指定 `job` 时按岗位过滤，岗位名同时出现在查询中则权重 ×1.5
5. **长度归一化**：`score = score / sqrt(块 token 数)`，防止长块天然占优
6. **来源可追溯**：返回 `score / type / job / source / section / text / hits`，结果可逐条回查到具体文件与考察点

### 3.3 注入主链路的位置

```
简历文本 ──► retrieveKB(type='jd', topK=4) ──► POS_SYS + ragContext(jdHits)
                                                  └─► /api/chat 生成岗位推荐（要求体现引用了哪几条）

选定岗位 ──► retrieveKB(type='question', job, topK=8)
                                                  └─► 追加到面试 system prompt
                                                      「技术面 6 题至少 4 题基于题库改写，保留考察意图与评分关键词」
```

前端 `#iv-rag-state` 面板实时展示检索状态与命中来源；`prepareHistory()` 在 `beginInterview()` 中 `await`，保证检索完成后才发首条消息。

### 3.4 检索接口

```bash
curl "http://localhost:8787/api/retrieve?q=网络安全&type=jd&topK=5"
curl "http://localhost:8787/api/retrieve?q=React&type=question&topK=8"
```

服务端启动时打印知识库加载情况，例如：
`知识库：139 块（JD 73 / 题目 66），技能词 139`。

---

## 四、LoRA 微调技术细节

### 4.1 数据集构造

`finetune/build_dataset.py` 将 66 道结构化题目转成 **132 条样本**（66 × 2 类任务）：

- **任务一 · 按岗位与题型出题**：给定岗位、题型与面试官人设，输出带「追问方向 / 评分关键词(权重) / 优秀答案要点」的完整面试题
- **任务二 · 评分要点生成**：给定岗位、题干与考生回答，只输出评分关键词与优秀答案要点，不点评对错

### 4.2 训练配置

基座 `Qwen/Qwen3-0.6B`（CPU 版 `torch 2.10.0+cpu`，纯 `torch` Dataset/DataLoader，不依赖 `datasets`）：

| 参数 | 值 |
| --- | --- |
| LoRA rank / alpha / dropout | `r=16` / `lora_alpha=32` / `0.05` |
| 目标模块 | `q_proj`, `k_proj`, `v_proj`, `o_proj` |
| 可训练参数 | `4,587,520 / 600,637,440`（0.76%） |
| MAX_LEN / EPOCHS / BATCH / LR | `256` / `3` / `2` / `2e-4` |
| 产出 | `adapter_model.safetensors`（18MB）、`train_log.json` |

### 4.3 实测结果与诚实结论

逐 epoch Loss：**2.1058 → 1.0237 → 0.7657**（下降约 64%，CPU 训练约 2115 秒）。

但 `eval_compare.py` 用同一提示词、贪心解码对比 3 个岗位用例后，基座与 LoRA 输出几乎完全一致（详见 `finetune/compare.json`）。结论：

> **小样本 LoRA 的 Loss 收敛，不等于可观察的生成行为提升。**

因此主作品**没有**把微调权重接入在线面试链路，而是将微调作为独立实验保留：证明「跑通了真实参数微调」的同时，用对照测试说明工程取舍——真正让面试质量可感知提升的是 RAG 注入与结构化提示词。这种「做了、测了、没硬吹」的处理，比把 18MB adapter 挂在 README 上当卖点更可靠。

---

## 五、两个技术对 Agent 的赋能

| 赋能对象 | 具体机制 | 解决的问题 |
| --- | --- | --- |
| **岗位匹配** | 简历文本检索 Top-4 JD 注入 `POS_SYS` | 推荐不再凭模型印象，能说清依据哪份岗位能力模型 |
| **技术面出题** | 按岗位检索 Top-8 题库并设「至少 4 题改写」硬约束 | 避免题目泛化、重复、脱离岗位技能要求；评分关键词与题库对齐 |
| **知识库维护** | 新增 JD / 题目只需改 `knowledge/` 文本或 CSV | 不改模型、不改主流程即可扩展岗位；网安方向就是这样补上的 |
| **可解释性** | 命中结果带文件路径、考察点、score、hits 并在前端展示 | 老师 / 用户能验证「RAG 真的被检索和使用了」，而非一句自述 |
| **模型能力边界** | LoRA 132 样本 + 基座/LoRA 对照实验 | 用量化证据划定微调适用范围，避免把提示词/RAG 的收益错记到微调头上 |
| **职责边界** | 代码管流程、状态、解析、检索；模型管语义 | Agent 行为稳定，提示词长度可控，便于复现与排错 |

**项目亮点**：知识库零外部依赖、检索过程完全可追溯、RAG 与微调均有真实运行过程日志、对微调效果给出反面证据而不是粉饰、支持本地一键启动与完整复现。

---

## 六、运行

需要 Node.js 18+（仅用内置 `http`/`https`/`fs`；DOCX 解析用浏览器原生 `DecompressionStream`，建议新版 Chrome / Edge）。

```bash
# 方式一：Windows 双击 start.bat（自动查找 node、起服务并打开浏览器）

# 方式二：手动
node server.js
```

浏览器打开 <http://localhost:8787/>（默认进入 `index-agent.html`）。
只看界面、不调用模型：<http://localhost:8787/index-agent.html?demo=1>。

### 配置 API Key

Key 不入库，二选一：

1. 项目目录新建 `zhipu-key.local.js`：
   ```js
   module.exports = { key: '你的智谱APIKey' };
   ```
2. 或设置环境变量 `ZHIPU_API_KEY`（优先级更高）：
   ```bash
   set ZHIPU_API_KEY=你的智谱APIKey   # Windows CMD
   ```

启动日志打印 `API Key：已配置 / 未配置`。服务端是唯一接触 Key 的地方，浏览器端拿不到它。默认模型 `glm-4-air`（`glm-4-flash` 撑不住长规则，实测 `glm-4-air` 能正确引用简历并稳定推进面试）。

### 复现 RAG 与微调

```bash
# RAG：启动服务后直接验证知识库加载与检索
node server.js
curl "http://localhost:8787/api/retrieve?q=网络安全&type=jd&topK=5"

# 网安知识库重建（可选）
node gen_security_kb.js

# LoRA：构造数据集 → 训练 → 基座/微调对照
python finetune/build_dataset.py
python finetune/train_lora.py
python finetune/eval_compare.py
```

微调依赖：`torch 2.10.0+cpu`、`transformers`、`peft`（`Qwen/Qwen3-0.6B` 本地权重）。18MB adapter 与训练输出不含在仓库中，运行 `train_lora.py` 可生成。

---

## 七、架构

```
浏览器  index-agent.html + app-agent.js + resume.js + style.css
  │   POST /api/chat      { model, messages, temperature }
  │   GET  /api/retrieve  { q, type, job, topK }
  ▼
Node   server.js ──► rag.js ──► knowledge/（7 JD + 66 题 + 139 词词典）
  │   HTTPS Authorization: Bearer <Key>        ▲ 检索结果注入 system prompt
  ▼
智谱   glm-4-air（OpenAI 兼容 /chat/completions）

离线实验：build_dataset.py ─► train_lora.py ─► Qwen3-0.6B + LoRA ─► eval_compare.py
```

**设计原则**：流程推进、状态记录、格式解析、知识检索交给代码；语义理解与生成交给模型。

- 系统层提示词：角色、阶段流程、硬性规则，整场不变
- 状态层提示词：公司画像、目标岗位、简历 + RAG 命中的 JD / 题库片段
- 输入层：用户回答逐轮追加，每次请求发送全量 `messages`，不会「遗忘」上下文
- 结构化输出兜底：Markdown → 格式转换重试（temperature 0.1）→ 原始渲染

---

## 八、文件

| 文件 | 作用 |
| --- | --- |
| `index-agent.html` / `app-agent.js` | 当前版本：页面结构、面试 / 报告逻辑、RAG 注入与来源面板 |
| `rag.js` | RAG 检索核心：分词、词典加权、IDF、倒排索引、上下文组装 |
| `knowledge/` | 7 份岗位 JD、题库 CSV、技能词典 CSV（知识库数据源） |
| `gen_security_kb.js` | 从网安题库生成安全方向 JD 与题目 CSV |
| `server.js` | 本地服务、API 代理、`/api/retrieve` 检索接口 |
| `finetune/build_dataset.py` | 66 题 × 2 任务 = 132 条微调样本生成 |
| `finetune/train_lora.py` | Qwen3-0.6B + LoRA 训练脚本 |
| `finetune/eval_compare.py` | 基座 vs LoRA 同提示词对照评测 |
| `finetune/train_log.json` / `compare.json` | 真实训练 loss 与对比评测结果 |
| `resume.js` / `style.css` | 简历解析 / 全站样式 |
| `data-sec.js` / `resume-sec.js` | 网安岗位题库与技能词典（规则版遗留） |
| `agent.html` / `app.js` / `data.js` | 早期规则版，保留供对照 |
| `shots/` | 功能、RAG、微调过程与结果截图（实验报告配图来源） |
| `zhipu-key.local.js` | 本地私有 Key 配置，已 gitignore |

---

## 九、注意

- 未配置 Key 时页面可打开，但发消息会提示「未配置智谱 API Key」
- 历史记录存在浏览器 `localStorage`，换浏览器或清缓存会丢失
- 摄像头 / 麦克风只在「全真模拟」模式下请求权限，文字练习不需要
- `finetune/adapter/`、真实简历截图、API Key 配置均已 gitignore，不会出现在公开仓库中

# AI 面试官 Agent

一个本地运行的网页版 AI 模拟面试系统。上传简历 → AI 分析并推荐岗位 → 三阶段面试 → 生成评分与学习建议报告，并保存历史记录做纵向对比。

> 课程作业：《大模型基础与提示词工程》实验一 —— AI Agent 开发

## 功能

- **简历解析**：支持 PDF / DOCX / 纯文本粘贴，浏览器本地解析，文件不上传服务器
- **AI 定岗**：根据简历推荐 3 个匹配岗位（本项目聚焦网络安全方向），并生成公司画像
- **两种模式**：全真模拟（摄像头 + 麦克风检测）、文字练习
- **三阶段面试**：人事面 8 题 → 通过后才进入技术面 6 题 → 岗前提问 2 轮（含到岗时间 / 地点 / 薪资三确认）
- **评分诚实性**：未作答或过短回答按 0 分计，有效回答不足时前端给出警示，结论强制为「未完成」
- **报告可视化**：四维雷达图、逐题反馈脑图（人事面 / 技术面双中枢，点击展开）、分类学习建议
- **历史记录**：localStorage 保存最近 30 场，点开可看完整报告与上一次的雷达图叠加对比
- **首页战绩**：近 5 次维度均值虚线 + 最近一次实线叠加，平均分与提示文案
- **界面**：Canvas 2D 动态星海背景（粒子漂移 / 邻近连线 / 鼠标视差），桌面与手机自适应

## 运行

需要 Node.js 18+（用到浏览器无关的 `http`/`https` 模块；解析 DOCX 用浏览器原生 `DecompressionStream`，建议 Chrome / Edge 新版）。

```bash
# 方式一：Windows 双击 start.bat（自动起服务并打开浏览器）

# 方式二：手动
npm install          # 只装截图脚本用的 playwright-core，可跳过
node server.js
```

浏览器打开 <http://localhost:8787/>（默认进入 `index-agent.html`）。

只看界面样式、不调用模型：打开 <http://localhost:8787/index-agent.html?demo=1>。

### 配置 API Key

Key 不入库。二选一：

1. 在项目目录新建 `zhipu-key.local.js`：
   ```js
   module.exports = { key: '你的智谱APIKey' };
   ```
2. 或设置环境变量 `ZHIPU_API_KEY`（优先级更高）：
   ```bash
   set ZHIPU_API_KEY=你的智谱APIKey   # Windows CMD
   ```

启动日志会打印 `API Key：已配置 / 未配置`。服务端是唯一接触 Key 的地方，浏览器端不会拿到它。

## 架构

```
浏览器  index-agent.html + app-agent.js + resume.js + style.css
  │   POST /api/chat  { model, messages, temperature }
  ▼
Node   server.js（静态文件 + API 代理，Key 只在这里）
  │   HTTPS  Authorization: Bearer <Key>
  ▼
智谱   glm-4-plus（OpenAI 兼容接口 /chat/completions）
```

**设计原则**：流程推进、状态记录、格式解析交给代码；模型只负责语义判断。

- 系统层提示词：角色、阶段流程、硬性规则，整场不变
- 状态层提示词：公司画像、目标岗位、简历，每场注入
- 输入层：用户回答逐轮追加，浏览器每次请求发送全量 `messages`，因此不会「遗忘」上下文
- 结构化输出兜底：Markdown → 格式转换重试（temperature 0.1）→ 原始渲染

## 文件

| 文件 | 作用 |
| --- | --- |
| `index-agent.html` / `app-agent.js` | 当前版本：页面结构与全部面试 / 报告逻辑 |
| `resume.js` | 简历文件解析（PDF / DOCX / TXT） |
| `style.css` | 全站样式 |
| `server.js` | 本地服务与 API 代理 |
| `data-sec.js` / `resume-sec.js` | 网安岗位题库与技能词典（规则版遗留） |
| `agent.html` / `app.js` / `data.js` | 早期规则版，保留供对照 |
| `shoot.js` / `shoot2.js` | Playwright 截图脚本，产出 `shots/` |
| `shots/` | 18 张功能与界面截图（实验报告配图来源） |
| `zhipu-key.local.js` | 本地私有 Key 配置，已 gitignore |

## 截图

`shots/` 目录按功能编号：首页空态 / 战绩、岗位选择、设备检测、面试中、报告顶部 / 脑图 / 建议 / 底部、历史对比、手机端首页 / 报告，以及简历上传区、岗位卡、公司卡、历史弹窗等细节。

## 注意

- 未配置 Key 时页面可以打开，但发消息会提示「未配置智谱 API Key」
- 历史记录存在浏览器 localStorage，换浏览器或清缓存会丢失
- 摄像头 / 麦克风只在「全真模拟」模式下请求权限，文字练习不需要

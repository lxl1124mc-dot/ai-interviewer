/* ============================================================
 * app-agent.js — 在原 UI 上运行 LLM 驱动的面试
 * 复用 index.html 的结构与 style.css，不改任何样式。
 * ============================================================ */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const ACCENTS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6'];
  const EMOJIS = ['🛡️', '🎯', '🧰', '🔐', '🖥️', '⚙️'];

  const state = {
    positions: [],
    picked: null,
    company: null,
    resume: '',
    mode: 'real',
    history: [],
    busy: false,
    t0: 0,
    timerId: 0,
    report: '',
    stream: null,
    answers: [],
    rag: { jd: [], question: [], query: '' }
  };

  /* 模拟四家业务侧重不同的公司 */
  const COMPANIES = [
    {
      id: 'cloud', name: '云栖科技', industry: '互联网 / SaaS', size: '500 人', emoji: '☁️',
      desc: '做企业协同 SaaS，业务全在云上，安全团队挂在技术中台下',
      focus: '云原生安全、自动化检测、攻防对抗',
      style: '技术问得深，会追实现细节，关心你怎么做而不是你怎么学',
      tags: ['K8s 安全', '自动化', '攻防']
    },
    {
      id: 'mss', name: '粤信安服', industry: '安全服务商', size: '200 人', emoji: '🛡️',
      desc: '给政企做安全服务，主要交付等保测评、日常巡检和重保',
      focus: '合规落地、等保测评、交付质量、现场沟通',
      style: '偏流程规范，会问你对标准的理解，也问你跑过多少现场',
      tags: ['等保 2.0', '安全服务', '交付']
    },
    {
      id: 'bank', name: '南方银行科技', industry: '金融', size: '3000 人', emoji: '🏦',
      desc: '银行科技子公司，安全要求最严，一切以稳定和合规优先',
      focus: '合规审计、变更管控、应急响应、文档留痕',
      style: '严谨保守，爱听流程和边界，不喜欢激进方案',
      tags: ['金融合规', '应急', '审计']
    },
    {
      id: 'ot', name: '智造工控', industry: '制造业 / 工业互联网', size: '1200 人', emoji: '🏭',
      desc: '工厂数字化改造，OT 与 IT 正在打通，安全刚起步',
      focus: '工控安全、资产测绘、边界隔离、成本意识',
      style: '偏场景，爱问「预算有限你先做哪一步」',
      tags: ['工控安全', '边界隔离', '成本']
    }
  ];

  /* ---------------- 通用 ---------------- */
  function go(name) {
    $$('.screen').forEach((s) => s.classList.remove('is-active'));
    const el = $('#screen-' + name);
    if (el) el.classList.add('is-active');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  let toastTimer = 0;
  function toast(msg) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  function setNav(text, ok) {
    const s = $('#nav-status'), d = $('#nav-dot');
    if (s) s.textContent = text;
    if (d) d.style.background = ok === false ? '#ef4444' : '#22c55e';
  }

  /* ---------------- Markdown ---------------- */
  function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function inline(s) {
    return esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>');
  }

  function mdToHtml(md) {
    const lines = md.split('\n');
    let html = '', inTable = false, inList = false, row = 0;
    const close = () => {
      if (inTable) { html += '</table></div>'; inTable = false; row = 0; }
      if (inList) { html += '</ul>'; inList = false; }
    };
    for (const raw of lines) {
      const ln = raw.trim();
      if (/^\|.*\|$/.test(ln)) {
        const cells = ln.slice(1, -1).split('|').map((c) => c.trim());
        const isSep = cells.every((c) => /^:?-{2,}:?$/.test(c) || c === '');
        if (!inTable) { html += '<div class="md-tb"><table>'; inTable = true; row = 0; }
        if (isSep) continue;
        const tag = row === 0 ? 'th' : 'td';
        html += '<tr>' + cells.map((c) => `<${tag}>${inline(c)}</${tag}>`).join('') + '</tr>';
        row++;
        continue;
      }
      close();
      const h = ln.match(/^(#{1,4})\s+(.*)$/);
      if (h) { html += `<h3 class="md-h">${inline(h[2])}</h3>`; continue; }
      if (/^[-*]\s+/.test(ln)) {
        if (!inList) { html += '<ul class="md-ul">'; inList = true; }
        html += `<li>${inline(ln.replace(/^[-*]\s+/, ''))}</li>`;
        continue;
      }
      if (ln) html += `<p class="md-p">${inline(ln)}</p>`;
    }
    close();
    return html;
  }

  /* ---------------- 调模型 ---------------- */
  async function callModel(messages, opts) {
    opts = opts || {};
    const r = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages,
        temperature: opts.temperature != null ? opts.temperature : 0.5,
        max_tokens: opts.max_tokens || 2200,
        model: opts.model || 'glm-4-air'
      })
    });
    const data = await r.json().catch(() => ({}));
    if (data.error) throw new Error(data.error.message || data.error || '模型调用失败');
    if (!data.choices || !data.choices[0]) throw new Error('模型返回异常');
    return data.choices[0].message.content;
  }

  /* ---------------- RAG：检索本地知识库 ---------------- */
  async function retrieveKB(query, opts) {
    opts = opts || {};
    const p = new URLSearchParams({
      q: query,
      topK: String(opts.topK || 4)
    });
    if (opts.type) p.set('type', opts.type);
    if (opts.job) p.set('job', opts.job);
    try {
      const r = await fetch('/api/retrieve?' + p.toString());
      const d = await r.json();
      if (!r.ok || d.error) throw new Error(d.error || '检索失败');
      return d.results || [];
    } catch (e) {
      console.warn('[RAG] 检索失败，降级为无检索模式：', e.message);
      return [];
    }
  }

  /* 把检索结果拼成注入提示词的上下文 */
  function ragContext(results, label) {
    if (!results || !results.length) return '';
    return '\n\n# 检索到的知识库依据（RAG）\n' +
      '下面是本地岗位知识库与题库的检索结果，必须优先依据这些材料作答，并在结论中体现你参考了哪几条。\n\n' +
      results.map((r, i) =>
        '[' + (i + 1) + '] 来源：' + r.source + '｜' + r.job + '｜' + r.section + '｜相关度 ' + r.score + '\n' + r.text
      ).join('\n\n');
  }

  /* 把检索来源渲染到页面，便于截图佐证 */
  function renderRAGPanel(box, results, label) {
    if (!box) return;
    if (!results || !results.length) {
      box.hidden = false;
      box.innerHTML = '<p class="md-p">知识库检索：未命中（已降级为无检索模式）</p>';
      return;
    }
    box.hidden = false;
    box.innerHTML =
      '<p class="md-p"><b>' + esc(label || 'RAG') + '：从本地知识库命中 ' + results.length + ' 条依据</b></p>' +
      '<ul class="md-ul">' + results.map((r) =>
        '<li><b>' + esc(r.source) + '</b> · ' + esc(r.section) + '（相关度 ' + r.score + '）<br>' +
        '<span style="color:#94a3b8">' + esc(r.text.slice(0, 110).replace(/\s+/g, ' ')) + '…</span></li>'
      ).join('') + '</ul>';
  }

  /* ============================================================
   * 首页：简历 → 岗位卡片
   * ============================================================ */
  const POS_SYS = `你是资深技术招聘顾问。读下面这份简历，判断这个人最适合投哪 3 个岗位。

要求：
1. 岗位名用国内招聘市场的通用叫法，不要英文职位名。
2. 判断依据必须引用简历里的具体公司名、项目名、技能或竞赛，不要写「有相关经验」。
3. 待补能力写成国内 JD 里真实会出现的要求（如「等保 2.0 项目经验」「有 SRC 漏洞提交记录」），不要写「熟悉相关技术」。
4. 简历里已经写到的内容（含校内实训、课程项目、竞赛）不算缺。
5. 三个岗位的待补能力不得雷同。

只输出 JSON 数组，不要任何解释、不要代码块标记：
[{"name":"岗位名","fit":85,"why":"判断依据","gaps":["短板1","短板2","短板3"],"level":"初中级","desc":"一句话岗位描述","tags":["技能1","技能2","技能3"]}]`;

  function renderCareers(list) {
    const grid = $('#career-grid');
    grid.innerHTML = '';
    list.forEach((p, i) => {
      const btn = document.createElement('button');
      btn.className = 'career';
      btn.dataset.idx = String(i);
      btn.style.setProperty('--c', ACCENTS[i % ACCENTS.length]);
      btn.innerHTML = `
        <div class="career-top">
          <div class="career-emoji">${EMOJIS[i % EMOJIS.length]}</div>
          <span class="career-lv">匹配度 ${p.fit}</span>
        </div>
        <div class="career-name">${esc(p.name)}</div>
        <div class="career-desc">${esc(p.why || p.desc || '')}</div>
        <div class="career-tags">${(p.tags || []).slice(0, 3).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>
        <div class="career-check">✓</div>`;
      btn.onclick = () => pickCareer(i);
      grid.appendChild(btn);
    });
  }

  function pickCareer(idx) {
    state.picked = state.positions[idx];
    $$('#career-grid .career').forEach((el) => el.classList.toggle('is-sel', el.dataset.idx === String(idx)));
    refreshDock();
  }

  function renderCompanies() {
    const head = $('#company-head'), grid = $('#company-grid');
    if (!head || !grid) return;
    head.hidden = false;
    grid.hidden = false;
    const ph = $('#positions-head'); if (ph) ph.hidden = false;
    grid.innerHTML = '';
    COMPANIES.forEach((c, i) => {
      const btn = document.createElement('button');
      btn.className = 'career';
      btn.dataset.cid = c.id;
      btn.style.setProperty('--c', ACCENTS[i % ACCENTS.length]);
      btn.innerHTML = `
        <div class="career-top">
          <div class="career-emoji">${c.emoji}</div>
          <span class="career-lv">${esc(c.industry)}</span>
        </div>
        <div class="career-name">${esc(c.name)}</div>
        <div class="career-desc">${esc(c.desc)}<br><span style="color:#a5b4fc">考察侧重：${esc(c.focus)}</span></div>
        <div class="career-tags">${c.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>
        <div class="career-check">✓</div>`;
      btn.onclick = () => pickCompany(c.id);
      grid.appendChild(btn);
    });
  }

  function pickCompany(id) {
    state.company = COMPANIES.find((c) => c.id === id);
    $$('#company-grid .career').forEach((el) => el.classList.toggle('is-sel', el.dataset.cid === id));
    refreshDock();
  }

  function refreshDock() {
    const sel = $('#sel-name');
    const parts = [];
    if (state.picked) parts.push(state.picked.name + '（' + state.picked.fit + ' 分）');
    if (state.company) parts.push(state.company.name);
    if (sel) sel.textContent = parts.length ? parts.join(' → ') : '尚未选择岗位和公司';
    const start = $('#btn-start');
    if (start) start.disabled = !(state.picked && state.company);
  }

  function pickColor() { return ACCENTS[Math.floor(Math.random() * ACCENTS.length)]; }

  async function analyzeResume() {
    const text = ($('#resume-text') && $('#resume-text').value || '').trim();
    if (text.length < 100) { toast('简历内容太少，先上传文件或粘贴完整正文'); return; }

    const btn = $('#rz-analyze');
    const box = $('#rz-result');
    btn.disabled = true;
    btn.textContent = '分析中…';
    if (box) { box.hidden = false; box.innerHTML = '<p class="md-p">正在读简历、判断岗位…</p>'; }

    try {
      // RAG：用简历文本检索岗位 JD，把真实 JD 标准注入提示词
      const jdHits = await retrieveKB(text, { type: 'jd', topK: 4 });
      state.rag.jd = jdHits;
      state.rag.query = text.slice(0, 80);

      const raw = await callModel(
        [
          { role: 'system', content: POS_SYS + ragContext(jdHits, '岗位匹配') },
          { role: 'user', content: text }
        ],
        { temperature: 0.2, max_tokens: 1200 }
      );
      const json = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      const arr = JSON.parse(json.slice(json.indexOf('['), json.lastIndexOf(']') + 1));
      if (!Array.isArray(arr) || !arr.length) throw new Error('模型没有返回岗位列表');

      state.positions = arr;
      state.resume = text;
      renderCareers(arr);
      renderCompanies();
      if (box) {
        box.hidden = false;
        box.innerHTML =
          '<p class="md-p"><b>已生成 ' + arr.length + ' 个匹配岗位</b>，往下看卡片选一个开始面试。</p>' +
          '<ul class="md-ul">' + arr.map((p) =>
            `<li><b>${esc(p.name)}</b>（${p.fit} 分）：待补 ${(p.gaps || []).map(esc).join('、')}</li>`
          ).join('') + '</ul>';
        // 检索来源面板：截图可证明岗位判断有 JD 依据
        let ragBox = document.getElementById('rag-jd-panel');
        if (!ragBox) {
          ragBox = document.createElement('div');
          ragBox.id = 'rag-jd-panel';
          ragBox.className = 'md-p';
          ragBox.style.cssText = 'margin-top:12px;padding:10px 14px;border-left:3px solid #6366f1;background:rgba(99,102,241,.08);border-radius:6px;font-size:13px';
          box.appendChild(ragBox);
        }
        renderRAGPanel(ragBox, jdHits, '岗位匹配 RAG');
      }
      toast('岗位已生成，选一个开始');
      $('#career-grid').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) {
      if (box) box.hidden = false;
      box.innerHTML = '<p class="md-p" style="color:#f87171">分析失败：' + esc(e.message) + '</p>';
    } finally {
      btn.disabled = false;
      btn.textContent = '分析并匹配岗位';
    }
  }

  /* ---------------- 简历文件解析 ---------------- */
  async function handleFile(file) {
    if (!file) return;
    const box = $('#rz-result');
    if (!/\.(pdf|docx|txt|md|markdown)$/i.test(file.name)) {
      toast('只支持 PDF / DOCX / TXT / MD');
      return;
    }
    if (box) { box.hidden = false; box.innerHTML = '<p class="md-p">正在解析 ' + esc(file.name) + ' …</p>'; }
    try {
      if (!window.Resume || !window.Resume.parseFile) throw new Error('解析模块未加载');
      const text = (await window.Resume.parseFile(file)).trim();
      if (!text || text.length < 30) {
        if (box) box.innerHTML = '<p class="md-p" style="color:#fbbf24">没提取到文字。可能是扫描件 PDF（没有文字层）或加了密码，换文字版或直接粘贴。</p>';
        return;
      }
      $('#resume-text').value = text;
      if (box) box.innerHTML = '<p class="md-p">已解析 <b>' + esc(file.name) + '</b>，共 <b>' + text.length + '</b> 字。检查一下有没有错行，然后点「分析并匹配岗位」。</p>';
      toast('解析成功，共 ' + text.length + ' 字');
    } catch (e) {
      if (box) box.innerHTML = '<p class="md-p" style="color:#f87171">解析失败：' + esc(e.message) + '</p>';
    }
  }

  /* ============================================================
   * 面试屏
   * ============================================================ */
  const SYSTEM_PROMPT = `# 角色
你是下面这家公司的技术招聘负责人，同时兼任 HR 与技术面试官，负责带候选人完成一场三阶段面试。

# 输入判定
1. 第一次收到消息（里面会包含简历和目标岗位）→ 先问人事面第 1 题。
2. 之后收到的任何内容一律视为「对上一问的回答」，只做两件事：回应一句，然后追问或问下一题。绝对不要重新做岗位分析。
3. 用户说「跳过」→ 下一题；用户说「结束」→ 进入第 3 步。

# 流程
## 人事面（8 题，按四块顺序问，不许跳块）

### 第一块　基本情况（3 题，必须一问一答，不许合并）
- 籍贯与居住：老家是哪儿、现在住哪个区、常住还是有租期
- 学业情况：就读院校和专业、绩点多少、有没有挂科或重修
- 到岗条件：现在课表怎么排的、家里对你出来工作是什么态度

### 第二块　动机（2 题）
- 为什么投这家公司，对这个岗位平时的工作了解多少
- 为什么选网络安全这个方向，最初是怎么进来的

### 第三块　稳定性与规划（2 题）
- 之前那段实习为什么结束，两家都没留是什么原因
- 未来三年打算怎么走，长期想做技术还是管理

### 第四块　性格与协作（1 题）
- 讲一次团队里的具体分歧；顺便说一下你觉得自己最大的不足是什么

规则：
- 一次只问一个问题，绝不连问两个。第一块那三题不许合并成一句问完。
- 候选人答完，先用 15 字内回应，再问下一题。
- 回答含糊、少于 20 字、或只给结论没细节 → 追问一次，必须追到具体：哪一年、哪家公司、你具体做了什么。
- 8 题问完，必须输出人事面结论，格式：
  ## 人事面结论
  - 结论：通过 / 待定 / 不通过
  - 理由：不超过三句，只说最关键的一两个判断
- 结论是「通过」→ 紧接着说「那我们进入技术面」，然后直接问技术面第 1 题。
- 结论是「待定」或「不通过」→ 说明原因后直接输出最终评估报告，不再进行技术面。这种情况下报告里的「技术深度」按未评估处理，写「未进行技术面」，其余维度照常评。

## 技术面（6 题）
- 每一题必须先给一个具体场景或背景，再问怎么做。禁止只问「你了解 X 吗」。
  反例：讲讲你对等保的理解。
  正例：假设一个对外系统要过等保三级，离测评还有两个月，你会先做哪三件事？
- 每题都要落到简历里的具体项目，或目标岗位的待补能力上，禁止通用八股。
- 答完必须往深里追，至少一层：
  只讲概念没有做法 → 追「你自己实际是怎么做的，举一次」
  讲了做法 → 追「当时踩到什么坑」或「如果某个条件变了你还这么处理吗」
- 每题最多追问两次，追到细节为止。
- 不评价对错。
- 6 题问完，进入岗前提问。

## 岗前提问（2 轮）
1. 说「技术面到这里，你有什么想问我的吗？」
2. 回答要具体（业务、团队、成长路径）。
3. 然后确认三件事：最快到岗时间、期望工作地点、薪资预期。
4. 三项确认完，不要再等候选人说话，直接在同一条回复里输完整评估报告。绝对不要只说「报告我整理后给你」然后停下。

# 评分诚实性（优先级高于其他所有规则）
- 所有分数只能来自候选人的实际回答。没作答、答「跳过」、或回答少于 20 字的题，按 0 分计入，并在逐题反馈里写「未作答」。
- 如果有效回答（超过 20 字）不足一半，综合结论的第一句必须写「本次面试未完成，评分不具参考性」，推荐等级只能是「暂不推荐」，四维分数一律不超过 40 分。
- 严禁在候选人没有实质回答的情况下给出 60 分以上的分数。宁可给低分，也不要为了好看编一份合理但虚假的报告。

# 评估报告（必须和岗前确认在同一条回复里）
报告必须严格使用 Markdown 语法：章节标题用 ## 开头，表格必须写成 | 列 | 列 | 的竖线形式，绝不能用制表符或空格对齐。格式不对前端就渲染不出来。

整份报告控制在 700 字以内。逐题反馈每格文字不超过 20 字，不要写成长篇分析。

## 综合结论
一句话结论 + 推荐等级（强烈推荐 / 可以考虑 / 暂不推荐）

## 四维评分
| 维度 | 分数 0-100 | 依据 |
|---|---|---|
| 岗位匹配 | | 引用简历经历 |
| 技术深度 | | 引用候选人原话 |
| 表达结构 | | 是否有条理、是否举例 |
| 动机稳定性 | | 引用人事面回答 |

四个分数不得完全相同。

## 逐题反馈
| 阶段 | 问题 | 候选人要点 | 评价 | 建议追问方向 |

## 待补能力
最多 3 条，每条写成「缺什么 → 怎么补 → 到什么程度算够」，每条不超过 45 字。

## 学习建议
只给 3 条，必须是这场面试里最致命的三个问题，按严重程度排序。每条一句话、不超过 40 字，格式：
- 【分类】一句话建议
分类只能从这五个里选：技术、面试技巧、态度、稳定性、性格。三条不要重复同一类。

## 面试官备注
你最没把握的一个判断，以及为什么。不超过 60 字。

# 硬性规则
1. 每条回复第一行标一个阶段，格式 [人事面 2/8]，不要出现两个标注。追问时题号不前进。
2. 一次只问一个问题。
3. 用「你」，专业但不咄咄逼人。
4. 不重复问已经问过的问题。
5. 直接进入面试，不要解释流程。
6. 每次回应完，必须在同一条回复里紧接着问下一个问题。绝对不要只回一句「了解了，感谢你的回答」就停下来——那样面试就断了。`;

  function addMsg(who, text) {
    const chat = $('#chat-log');
    if (!chat) return;
    const wrap = document.createElement('div');
    wrap.className = 'msg' + (who === 'me' ? ' me' : '');
    if (who === 'ai') {
      wrap.innerHTML = '<div class="msg-av">凌</div><div class="bubble"></div>';
      wrap.querySelector('.bubble').innerHTML = mdToHtml(text);
    } else {
      wrap.innerHTML = '<div class="bubble"></div>';
      wrap.querySelector('.bubble').textContent = text;
    }
    chat.appendChild(wrap);
    chat.scrollTop = chat.scrollHeight;
  }

  function addNote(text) {
    const chat = $('#chat-log');
    if (!chat) return;
    const d = document.createElement('div');
    d.className = 'msg-note';
    d.textContent = text;
    chat.appendChild(d);
    chat.scrollTop = chat.scrollHeight;
  }

  function addTyping() {
    const chat = $('#chat-log');
    const el = document.createElement('div');
    el.className = 'msg';
    el.id = 'typing';
    el.innerHTML = '<div class="msg-av">凌</div><div class="bubble"><div class="typing"><i></i><i></i><i></i></div></div>';
    chat.appendChild(el);
    chat.scrollTop = chat.scrollHeight;
  }

  function updateProgress(text) {
    const all = text.match(/\[(人事面|技术面|岗前)\s*(\d+)\/(\d+)\]/g);
    if (!all || !all.length) return;
    const m = all[all.length - 1].match(/\[(人事面|技术面|岗前)\s*(\d+)\/(\d+)\]/);
    const stage = m[1], i = +m[2], total = +m[3];
    const label = stage + ' ' + i + '/' + total;

    const pos = $('#iv-pos'); if (pos) pos.textContent = label;
    const prog = $('#prog-text'); if (prog) prog.textContent = i + '/' + total;
    const fill = $('#prog-fill');
    if (fill) fill.style.width = Math.round((i / total) * 100) + '%';
    const ring = $('#ring-fg');
    if (ring) {
      const C = 2 * Math.PI * 31;
      ring.style.strokeDasharray = C;
      ring.style.strokeDashoffset = C * (1 - i / total);
    }
    const st = $('#iv-state-text'); if (st) st.textContent = label;
  }

  function startTimer() {
    state.t0 = Date.now();
    clearInterval(state.timerId);
    state.timerId = setInterval(() => {
      const s = Math.floor((Date.now() - state.t0) / 1000);
      const el = $('#timer');
      if (el) el.textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    }, 1000);
  }

  async function turn(userText, isAnswer) {
    if (state.busy) return;
    state.busy = true;
    const send = $('#btn-send'); if (send) send.disabled = true;

    if (userText) {
      state.history.push({ role: 'user', content: userText });
      addMsg('me', userText);
      if (isAnswer) state.answers.push(userText);
    }
    addTyping();
    setNav('模型生成中');

    try {
      const reply = await callModel(state.history, { temperature: 0.5, max_tokens: 2200 });
      const t = $('#typing'); if (t) t.remove();
      state.history.push({ role: 'assistant', content: reply });
      addMsg('ai', reply);
      updateProgress(reply);
      setNav('面试进行中');

      if (/综合结论/.test(reply) && /四维评分/.test(reply)) {
        clearInterval(state.timerId);
        await showReportSmart(reply);
      }
    } catch (e) {
      const t = $('#typing'); if (t) t.remove();
      addNote('调用失败：' + e.message);
      setNav('调用失败', false);
    } finally {
      state.busy = false;
      if (send) send.disabled = false;
    }
  }

  async function prepareHistory() {
    const co = state.company || { name: '云栖科技', industry: '互联网', size: '500 人', desc: '', focus: '', style: '' };
    state.answers = [];

    // RAG：按目标岗位检索题库，把真实题目与评分要点注入面试提示词
    const qHits = await retrieveKB(state.picked.name, { type: 'question', job: state.picked.name, topK: 8 });
    state.rag.question = qHits;
    const ragState = $('#iv-rag-state');
    if (ragState) {
      ragState.hidden = false;
      ragState.textContent = qHits.length
        ? 'RAG 已注入：题库命中 ' + qHits.length + ' 题（' + co.name + ' · ' + state.picked.name + '）'
        : 'RAG 未命中，按无检索模式出题';
      ragState.style.color = qHits.length ? '#34d399' : '#f87171';
    }

    state.history = [{
      role: 'system',
      content: SYSTEM_PROMPT +
        '\n\n# 本次面试的公司\n' +
        '公司：' + co.name + '｜' + co.industry + '｜' + co.size + '\n' +
        '业务：' + co.desc + '\n' +
        '这个岗位最看重：' + co.focus + '\n' +
        '面试风格：' + co.style + '\n' +
        '提问时请围绕这家公司的业务特点调整侧重点，尤其是技术面。' +
        '\n\n# 本次面试的目标岗位\n' + state.picked.name +
        '（匹配度 ' + state.picked.fit + '）\n待补能力：' + (state.picked.gaps || []).join('；') +
        ragContext(qHits, '面试题库') +
        '\n\n# 题库使用规则\n技术面 6 题至少 4 题必须基于上面检索到的题库题目改写，保留其考察意图与评分关键词，' +
        '但场景要落到这家公司的业务与候选人简历上。不要出题库之外的泛泛八股题。'
    }];

    const chat = $('#chat-log'); if (chat) chat.innerHTML = '';
    const nm = $('#iv-name'); if (nm) nm.textContent = '凌';
    const role = $('#iv-role'); if (role) role.textContent = co.name + ' · ' + state.picked.name;
    const per = $('#iv-personal'); if (per) per.hidden = false;
    const st = $('#iv-state-text'); if (st) st.textContent = '准备中';
    const mini = $('#cam-mini'); if (mini) mini.hidden = (state.mode !== 'real' || !state.stream);
  }

  function enterInterview() {
    if (state.mode === 'real' && state.stream) {
      const mini = $('#cam-mini'), mv = $('#cam-mini-video');
      if (mini && mv) {
        mv.srcObject = state.stream;
        mini.hidden = false;
        if (mv.play) mv.play().catch(() => {});
      }
    }
    go('interview');
    startTimer();
    addNote(state.mode === 'real' ? '设备已就绪 · 全真模拟开始' : '文字练习 · 面试开始');
    turn('我的简历如下：\n\n' + state.resume);
  }

  async function beginInterview() {
    if (!state.picked) { toast('先选一个岗位'); return; }
    if (!state.company) { toast('再选一家要面的公司'); return; }
    await prepareHistory();   // 等题库检索完成再发第一条消息
    if (state.mode === 'real') { go('device'); initDevice(); }
    else enterInterview();
  }

  /* ============================================================
   * 设备检查（全真模拟）
   * ============================================================ */
  function chk(sel, text, cls) {
    const el = $(sel);
    if (!el) return;
    const s = el.querySelector('.check-status');
    if (s) { s.textContent = text; s.className = 'check-status ' + (cls || ''); }
  }

  let micRaf = 0, micCtx = null;

  function startMeter(stream) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      micCtx = new AC();
      const src = micCtx.createMediaStreamSource(stream);
      const an = micCtx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      const buf = new Uint8Array(an.fftSize);
      const bar = $('#mic-bar');
      const tick = () => {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        const rms = Math.sqrt(sum / buf.length);
        if (bar) bar.style.width = Math.min(100, Math.round(rms * 340)) + '%';
        micRaf = requestAnimationFrame(tick);
      };
      tick();
    } catch (e) { /* 电平条失败不影响面试 */ }
  }

  async function requestMedia() {
    const btn = $('#btn-device-retry');
    if (btn) btn.disabled = true;
    chk('#chk-camera', '检测中…');
    chk('#chk-mic', '检测中…');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      chk('#chk-camera', '浏览器不支持', 'bad');
      chk('#chk-mic', '浏览器不支持', 'bad');
      if (btn) btn.disabled = false;
      const b = $('#btn-device-start'); if (b) b.disabled = false;
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      state.stream = stream;
      const v = $('#cam-preview');
      if (v) { v.srcObject = stream; if (v.play) v.play().catch(() => {}); }
      const ph = $('#cam-placeholder'); if (ph) ph.style.display = 'none';
      const bd = $('#cam-badge'); if (bd) bd.textContent = '已授权';
      chk('#chk-camera', '已授权', 'ok');
      chk('#chk-mic', '已授权', 'ok');
      startMeter(stream);
      const b = $('#btn-device-start'); if (b) b.disabled = false;
      toast('设备就绪');
    } catch (e) {
      const n = e.name || '';
      if (n === 'NotAllowedError') {
        chk('#chk-camera', '权限被拒绝', 'bad');
        chk('#chk-mic', '权限被拒绝', 'bad');
        toast('权限被拒绝：点地址栏的锁形图标改回允许，或直接跳过检查');
      } else if (n === 'NotFoundError' || n === 'DevicesNotFoundError') {
        chk('#chk-camera', '未检测到设备', 'bad');
        chk('#chk-mic', '未检测到设备', 'bad');
      } else if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
        chk('#chk-camera', '需要 HTTPS', 'bad');
        chk('#chk-mic', '需要 HTTPS', 'bad');
      } else {
        chk('#chk-camera', '检测失败', 'bad');
        chk('#chk-mic', '检测失败', 'bad');
      }
      const b = $('#btn-device-start'); if (b) b.disabled = false;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function initDevice() {
    const hasSTT = ('SpeechRecognition' in window) || ('webkitSpeechRecognition' in window);
    const hasTTS = 'speechSynthesis' in window;
    chk('#chk-browser', hasSTT && hasTTS ? '语音可用' : (hasTTS ? '仅朗读' : '仅文字'), hasSTT ? 'ok' : '');
    chk('#chk-net', '本机运行', 'ok');
    const b = $('#btn-device-start'); if (b) b.disabled = true;
    requestMedia();
  }

  function releaseMedia() {
    cancelAnimationFrame(micRaf);
    if (micCtx && micCtx.close) { try { micCtx.close(); } catch (e) {} micCtx = null; }
    if (state.stream) {
      state.stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) {} });
      state.stream = null;
    }
    const bar = $('#mic-bar'); if (bar) bar.style.width = '0%';
  }

  /* ============================================================
   * 报告屏
   * ============================================================ */
  /* 模型有时会把报告写成「综合结论：…」+ 制表符表格，没有 ## 和 |，
     那样前端渲染不出结构。这里检测到缺 Markdown 就先让它纯做一次格式转换。 */
  async function showReportSmart(raw) {
    let md = raw;
    const hasMd = /^#{1,4}\s+/m.test(raw) || /\n\s*\|[^\n]*\|/.test(raw);
    if (!hasMd) {
      try {
        md = await callModel([
          {
            role: 'system',
            content: '你是格式转换器。把用户给你的面试评估报告原样转成 Markdown：每个章节标题用 ## 开头，表格用「| a | b |」竖线形式，列表用 - 开头。只做格式转换，不要改动、增加或删除任何内容。'
          },
          { role: 'user', content: raw }
        ], { temperature: 0.1, max_tokens: 2400 });
      } catch (e) {
        md = raw;
      }
    }
    await showReport(md);
  }

  /* ---------- 四维雷达图 ---------- */
  function radarSVG(dims, prev) {
    const S = 300, H = 250, cx = 150, cy = 116, R = 62;
    const n = dims.length;
    const ang = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const pt = (i, r) => [cx + Math.cos(ang(i)) * r, cy + Math.sin(ang(i)) * r];
    const fx = (v) => v.toFixed(1);

    let grid = '';
    for (let lv = 1; lv <= 4; lv++) {
      const r = (R * lv) / 4;
      const pts = dims.map((_, i) => pt(i, r).map(fx).join(',')).join(' ');
      grid += `<polygon points="${pts}" fill="none" stroke="rgba(255,255,255,${lv === 4 ? 0.16 : 0.07})" stroke-width="1"/>`;
    }

    let axes = '';
    dims.forEach((_, i) => {
      const [x, y] = pt(i, R);
      axes += `<line x1="${cx}" y1="${cy}" x2="${fx(x)}" y2="${fx(y)}" stroke="rgba(255,255,255,.1)"/>`;
    });

    // 上一次的多边形（虚线青色），按维度名对齐
    let prevPoly = '';
    if (prev && prev.length) {
      const pp = dims.map((d, i) => {
        const p = prev.find((x) => x.name === d.name);
        return pt(i, R * ((p ? p.score : 0) / 100)).map(fx).join(',');
      }).join(' ');
      prevPoly = `<polygon points="${pp}" fill="rgba(34,211,238,.10)" stroke="#22d3ee" stroke-width="1.8"
        stroke-linejoin="round" stroke-dasharray="5 3"/>`;
    }

    const dpts = dims.map((d, i) => pt(i, R * (d.score / 100)).map(fx).join(',')).join(' ');
    const dots = dims.map((d, i) => {
      const [x, y] = pt(i, R * (d.score / 100));
      return `<circle cx="${fx(x)}" cy="${fx(y)}" r="3.4" fill="#fff"/>`;
    }).join('');

    const labels = dims.map((d, i) => {
      const [x, y] = pt(i, R + 26);
      const anchor = Math.abs(x - cx) < 8 ? 'middle' : (x > cx ? 'start' : 'end');
      return `<text x="${fx(x)}" y="${fx(y)}" fill="#8c97ae" font-size="10.5" text-anchor="${anchor}">${d.name}</text>
              <text x="${fx(x)}" y="${fx(y + 15)}" fill="#c7d2fe" font-size="12.5" font-weight="600" text-anchor="${anchor}">${d.score}</text>`;
    }).join('');

    const legend = (prev && prev.length)
      ? `<div class="radar-legend"><span><i style="background:#818cf8"></i>本次</span><span><i class="dash"></i>上一次</span></div>`
      : '';

    return `<div class="radar-box">
      <svg viewBox="0 0 ${S} ${H}" width="100%" style="max-width:340px;display:block;margin:0 auto">
        ${grid}${axes}${prevPoly}
        <polygon points="${dpts}" fill="rgba(99,102,241,.28)" stroke="#818cf8" stroke-width="2" stroke-linejoin="round"/>
        ${dots}${labels}
      </svg>${legend}
    </div>`;
  }

  /* ============================================================
   * 面试记录（存 localStorage，最多 30 条）
   * ============================================================ */
  const LS_KEY = 'ai-interview-records-v1';

  function loadRecords() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch (e) { return []; }
  }

  function pushRecord(rec) {
    const list = loadRecords();
    list.unshift(rec);
    try { localStorage.setItem(LS_KEY, JSON.stringify(list.slice(0, 30))); } catch (e) {}
    return list;
  }

  /* ============================================================
   * 动态星海背景：粒子漂移 + 邻近连线 + 鼠标视差
   * ============================================================ */
  function initStarField() {
    const cv = document.getElementById('bg-canvas');
    if (!cv || !cv.getContext) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const ctx = cv.getContext('2d');
    const mobile = window.matchMedia('(max-width: 760px)').matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const COUNT = mobile ? 26 : 52;
    const MAX_DIST = mobile ? 108 : 140;

    let W = 1, H = 1;
    const dots = [];

    function resize() {
      W = window.innerWidth;
      H = window.innerHeight;
      cv.width = Math.floor(W * dpr);
      cv.height = Math.floor(H * dpr);
      cv.style.width = W + 'px';
      cv.style.height = H + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    for (let i = 0; i < COUNT; i++) {
      dots.push({
        x: Math.random() * 1600,
        y: Math.random() * 900,
        vx: (Math.random() - 0.5) * (mobile ? 0.14 : 0.2),
        vy: (Math.random() - 0.5) * (mobile ? 0.14 : 0.2),
        r: 0.9 + Math.random() * 1.6,
        a: 0.2 + Math.random() * 0.38,
        dep: 0.6 + Math.random() * 0.8
      });
    }

    let mx = 0, my = 0, tx = 0, ty = 0;
    window.addEventListener('mousemove', (e) => {
      mx = (e.clientX / window.innerWidth - 0.5) * 20;
      my = (e.clientY / window.innerHeight - 0.5) * 20;
    }, { passive: true });

    let raf = 0, running = true;

    function frame() {
      if (!running) return;
      ctx.clearRect(0, 0, W, H);

      tx += (mx - tx) * 0.045;
      ty += (my - ty) * 0.045;

      for (const d of dots) {
        d.x += d.vx;
        d.y += d.vy;
        if (d.x < -30) d.x = W + 30; else if (d.x > W + 30) d.x = -30;
        if (d.y < -30) d.y = H + 30; else if (d.y > H + 30) d.y = -30;
      }

      for (let i = 0; i < dots.length; i++) {
        const a = dots[i];
        for (let j = i + 1; j < dots.length; j++) {
          const b = dots[j];
          const dx = a.x - b.x, dy = a.y - b.y;
          const dd = Math.sqrt(dx * dx + dy * dy);
          if (dd < MAX_DIST) {
            const alpha = (1 - dd / MAX_DIST) * 0.17;
            ctx.strokeStyle = 'rgba(129,140,248,' + alpha.toFixed(3) + ')';
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }

      for (const d of dots) {
        const px = d.x + tx * d.dep;
        const py = d.y + ty * d.dep;
        const rr = d.r * 5;
        const g = ctx.createRadialGradient(px, py, 0, px, py, rr);
        g.addColorStop(0, 'rgba(203,213,254,' + d.a.toFixed(2) + ')');
        g.addColorStop(0.42, 'rgba(129,140,248,' + (d.a * 0.42).toFixed(2) + ')');
        g.addColorStop(1, 'rgba(99,102,241,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, rr, 0, Math.PI * 2);
        ctx.fill();
      }

      raf = requestAnimationFrame(frame);
    }

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        running = false;
        cancelAnimationFrame(raf);
      } else if (!running) {
        running = true;
        frame();
      }
    });

    let rt = 0;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(resize, 180);
    });

    resize();
    frame();
  }

  /* ============================================================
   * 首页右侧战绩面板：最近 5 次叠加雷达 + 平均分 + 一句话
   * ============================================================ */
  const ARTS = [
    { min: 85, txt: ['稳得很，这套题你闭着眼都能答', '面试官已经在翻录用表了'] },
    { min: 75, txt: ['有点东西，再拱一步就够到 offer', '差一口气，但那口气最贵'] },
    { min: 65, txt: ['及格线上下，面试官还在犹豫', '能不能上点心？岗位不会一直等你'] },
    { min: 55, txt: ['这分数，HR 会说「我们再看看」', '不是不行，是没让人记住'] },
    { min: 0, txt: ['再来一场，这次别跳过', '分数不会自己长腿跑上来'] }
  ];

  function radarStack(avgDims, latestDims, dims) {
    // 画布要能装下四个角的中文标签，否则「动机稳定性」会被裁掉
    const S = 330, H = 248, cx = 165, cy = 122, R = 88;
    const n = dims.length;
    const ang = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const pt = (i, r) => [cx + Math.cos(ang(i)) * r, cy + Math.sin(ang(i)) * r];
    const fx = (v) => v.toFixed(1);

    let grid = '';
    for (let lv = 1; lv <= 4; lv++) {
      const r = (R * lv) / 4;
      const pts = dims.map((_, i) => pt(i, r).map(fx).join(',')).join(' ');
      grid += `<polygon points="${pts}" fill="none" stroke="rgba(255,255,255,${lv === 4 ? 0.14 : 0.055})"/>`;
    }

    let axes = '';
    dims.forEach((_, i) => {
      const [x, y] = pt(i, R);
      axes += `<line x1="${cx}" y1="${cy}" x2="${fx(x)}" y2="${fx(y)}" stroke="rgba(255,255,255,.07)"/>`;
    });

    const poly = (source, style) => {
      const pts = dims.map((d, i) => {
        const p = (source || []).find((x) => x.name === d.name);
        return pt(i, R * ((p ? p.score : 0) / 100)).map(fx).join(',');
      }).join(' ');
      return `<polygon points="${pts}" fill="${style.fill}" stroke="${style.stroke}" stroke-width="${style.w}"
        stroke-linejoin="round"${style.dash ? ' stroke-dasharray="4 3"' : ''}/>`;
    };

    // 平均值虚线打底，最近一次实线压在上面
    const polys =
      poly(avgDims, { fill: 'rgba(34,211,238,.07)', stroke: 'rgba(34,211,238,.8)', w: 1.5, dash: true }) +
      poly(latestDims, { fill: 'rgba(99,102,241,.26)', stroke: '#818cf8', w: 2 });

    const labels = dims.map((d, i) => {
      const [x, y] = pt(i, R + 18);
      const anchor = Math.abs(x - cx) < 8 ? 'middle' : (x > cx ? 'start' : 'end');
      return `<text x="${fx(x)}" y="${fx(y)}" fill="#8b96ad" font-size="10.5" text-anchor="${anchor}">${d.name}</text>`;
    }).join('');

    return `<svg viewBox="0 0 ${S} ${H}" width="100%" style="display:block">${grid}${axes}${polys}${labels}</svg>`;
  }

  function renderHeroPanel() {
    const host = $('#hero-panel');
    if (!host) return;
    const list = loadRecords();

    if (!list.length) {
      host.innerHTML = `<div class="hp-card hp-card-empty">
        <div class="hp-empty-art">还没开张</div>
        <p>跑完第一场，这里会长出一张雷达图<br>把你每个维度的形状记下来</p>
      </div>`;
      return;
    }

    const recent = list.slice(0, 5);
    const latest = recent[0];
    const dims = latest.dims || [];
    if (!dims.length) { host.innerHTML = ''; return; }

    // 近 N 次各维度的均值
    const avgDims = dims.map((d) => ({
      name: d.name,
      score: Math.round(
        recent.reduce((acc, r) => {
          const p = (r.dims || []).find((x) => x.name === d.name);
          return acc + (p ? p.score : 0);
        }, 0) / recent.length
      )
    }));

    const avg = Math.round(recent.reduce((a, b) => a + (b.total || 0), 0) / recent.length);
    const trend = recent.length > 1 ? (latest.total - recent[1].total) : 0;
    const bucket = ARTS.find((a) => avg >= a.min) || ARTS[ARTS.length - 1];
    const line = bucket.txt[recent.length % bucket.txt.length];

    host.innerHTML = `
      <div class="hp-card">
        <div class="hp-head">
          <span>近 5 次均值${recent.length < 5 ? ' · 当前 ' + recent.length + ' 条' : ''}</span>
          <b>${avg}<i>分</i></b>
        </div>
        <div class="hp-chart">${radarStack(avgDims, dims, dims)}</div>
        <div class="hp-legend">
          <span><i></i>最近一次 ${latest.total == null ? '—' : latest.total}</span>
          <span><i class="dash"></i>近 5 次均值</span>
        </div>
        <div class="hp-art">${esc(line)}</div>
        ${trend ? `<div class="hp-trend ${trend > 0 ? 'up' : 'down'}">${trend > 0 ? '↑ 比上一场 +' + trend : '↓ 比上一场 ' + trend}</div>` : ''}
      </div>`;
  }

  /* ============================================================
   * 首页「我的面试记录」入口 + 列表弹窗
   * ============================================================ */
  function renderHistoryEntry() {
    const host = $('#history-entry');
    if (!host) return;
    const list = loadRecords();
    if (!list.length) { host.hidden = true; host.innerHTML = ''; return; }
    host.hidden = false;
    host.innerHTML = '<button class="hist-btn"><span>📁 我的面试记录</span><i>' + list.length + ' 次</i></button>';
    host.querySelector('button').onclick = openHistory;
  }

  function closeModal() {
    const modal = $('#modal');
    if (modal) modal.hidden = true;
  }

  /* 点开某条历史记录：用当时的报告文本重新渲染整页，并和它的上一场比 */
  function viewRecord(idx) {
    const list = loadRecords();
    const rec = list[idx];
    if (!rec || !rec.report) { toast('这条记录没有保存报告内容'); return; }
    closeModal();
    showReport(rec.report, { save: false, prevRec: list[idx + 1] || null });
  }

  function openHistory() {
    const list = loadRecords();
    const modal = $('#modal'), title = $('#modal-title'), body = $('#modal-body');
    const ok = $('#modal-ok'), cancel = $('#modal-cancel');
    if (!modal || !body) return;

    title.textContent = '我的面试记录 · 点一条看完整报告';
    body.innerHTML = list.length
      ? list.map((r, i) => `
        <div class="hist-row hist-click" data-idx="${i}">
          <div class="hist-top"><b>${esc(r.date || '')}</b><em>${r.total == null ? '—' : r.total} 分</em></div>
          <div class="hist-sub">${esc(r.company || '')} · ${esc(r.position || '')}</div>
          <div class="hist-dims">${(r.dims || []).map((d) => `<span>${esc(d.name)} ${d.score}</span>`).join('')}</div>
        </div>`).join('')
      : '<p class="md-p">还没有记录，跑完一场面试后会自动存下来。</p>';

    body.querySelectorAll('.hist-click').forEach((el) => {
      el.onclick = () => viewRecord(+el.dataset.idx);
    });

    if (cancel) cancel.hidden = true;
    if (ok) { ok.textContent = '关闭'; ok.onclick = () => { modal.hidden = true; if (cancel) cancel.hidden = false; ok.textContent = '确定'; }; }
    modal.hidden = false;
  }

  /* ============================================================
   * 与上一次对比：叠加雷达图 + 净增净减 + 结论
   * ============================================================ */
  function compareHtml(dims, prevRec) {
    const prev = prevRec.dims || [];
    const rows = dims.map((d) => {
      const p = prev.find((x) => x.name === d.name);
      const before = p ? p.score : null;
      return { name: d.name, now: d.score, before, diff: before == null ? null : d.score - before };
    });

    const mark = (df) => df == null
      ? '<span class="dt flat">—</span>'
      : df > 0
        ? `<span class="dt up">↑ +${df}</span>`
        : df < 0
          ? `<span class="dt down">↓ ${Math.abs(df)}</span>`
          : '<span class="dt flat">→ 持平</span>';

    const nowAvg = Math.round(dims.reduce((a, b) => a + b.score, 0) / dims.length);
    const totalDiff = prevRec.total == null ? null : nowAvg - prevRec.total;

    const up = rows.filter((r) => r.diff > 0).sort((a, b) => b.diff - a.diff)[0];
    const down = rows.filter((r) => r.diff < 0).sort((a, b) => a.diff - b.diff)[0];
    const flat = rows.filter((r) => r.diff === 0);
    const low = [...rows].sort((a, b) => a.now - b.now)[0];

    const ADVICE = {
      '岗位匹配': '把简历里的项目描述往岗位 JD 的措辞上靠，面试时主动把经历映射到岗位要求。',
      '技术深度': '挑一个方向往下扎，讲清「为什么这么做」和「踩过什么坑」，比铺开讲十个点管用。',
      '表达结构': '回答前先给一句框架（分几点讲），再填细节，最后收一句结论。',
      '动机稳定性': '把职业规划讲成三段递进，并说清为什么不打算频繁跳。'
    };

    const tips = [];
    if (down) tips.push(`<b>${down.name}</b> 掉了 ${Math.abs(down.diff)} 分，是这次最大的失分点。`);
    if (up) tips.push(`<b>${up.name}</b> 涨了 ${up.diff} 分，这块的练法见效了。`);
    if (flat.length) tips.push(`<b>${flat.map((r) => r.name).join('、')}</b> 和上次一模一样，说明这段时间没有实质推进。`);
    if (low && ADVICE[low.name]) tips.push('下一步建议：' + ADVICE[low.name]);

    return `
      <div class="cmp-chart">${radarSVG(dims, prev)}</div>
      <table class="cmp-table">
        <tr><th>维度</th><th>上次</th><th>本次</th><th>变化</th></tr>
        ${rows.map((r) => `<tr><td>${r.name}</td><td>${r.before == null ? '—' : r.before}</td><td>${r.now}</td><td>${mark(r.diff)}</td></tr>`).join('')}
        <tr class="cmp-total"><td>综合</td><td>${prevRec.total == null ? '—' : prevRec.total}</td><td>${nowAvg}</td><td>${mark(totalDiff)}</td></tr>
      </table>
      <div class="cmp-meta">上一次 · ${esc(prevRec.date || '')} · ${esc(prevRec.company || '')} · ${esc(prevRec.position || '')}</div>
      <ul class="cmp-tips">${tips.map((t) => `<li>${t}</li>`).join('')}</ul>`;
  }

  /* ---------- 逐题反馈脑图（人事面 / 技术面 两簇，点开看细节） ---------- */
  function mindMap(md) {
    const seg = md.match(/##\s*逐题反馈\s*\n+([\s\S]*?)(?=\n##\s|$)/);
    if (!seg) return '';
    const rows = seg[1].split('\n').filter((l) => /^\s*\|/.test(l));
    const body = rows.filter((l) => !/^\s*\|[\s:|\- ]+\|?\s*$/.test(l));
    if (!body.length) return '';

    // 表头行必须同时含「阶段」和「问题」；找不到就当第一行是表头
    let headIdx = body.findIndex((l) => /阶段/.test(l) && /问题/.test(l));
    if (headIdx < 0) headIdx = 0;
    const head = body[headIdx].split('|').slice(1, -1).map((s) => s.trim());
    if (head.length < 3) return '';

    const items = [];
    for (let i = headIdx + 1; i < body.length; i++) {
      const cells = body[i].split('|').slice(1, -1).map((s) => s.trim());
      if (!cells.length) continue;
      const o = {};
      head.forEach((h, j) => { o[h] = cells[j] || ''; });
      // 至少要有问题或阶段，否则是脏行
      if (!(o['问题'] || o['阶段'] || o['题目'])) continue;
      items.push(o);
    }
    if (!items.length) return '';

    const pick = (o, keys) => {
      for (const k of keys) { if (o[k]) return o[k]; }
      return '';
    };
    const norm = (o) => ({
      stage: pick(o, ['阶段']) || '',
      q: pick(o, ['问题', '题目']) || '',
      point: pick(o, ['候选人要点', '要点']) || '',
      evalText: pick(o, ['评价']) || '',
      next: pick(o, ['建议追问方向', '追问方向']) || ''
    });
    const all = items.map(norm);
    const hr = all.filter((x) => /人事/.test(x.stage));
    const tech = all.filter((x) => /技术/.test(x.stage));
    const rest = all.filter((x) => !/人事|技术/.test(x.stage));

    const col = (title, cls, list) => `
      <div class="mind-col">
        <div class="mind-hub ${cls}">${title}<small>${list.length} 题</small></div>
        <div class="mind-branches">
          ${list.map((it, idx) => `
            <details class="mind-node">
              <summary><i>${idx + 1}</i><span>${esc(it.q)}</span></summary>
              <div class="mind-body">
                <p><b>要点</b>${esc(it.point || '—')}</p>
                <p><b>评价</b>${esc(it.evalText || '—')}</p>
                <p><b>可追问</b>${esc(it.next || '—')}</p>
              </div>
            </details>`).join('')}
        </div>
      </div>`;

    const single = !hr.length || !tech.length;
    return `<div class="mind${single ? ' single' : ''}">
      ${hr.length || rest.length ? col('人事面', 'hr', hr.concat(rest)) : ''}
      ${tech.length ? col('技术面', 'tech', tech) : ''}
    </div>`;
  }

  /* ---------- 学习建议（优先认【分类】格式，兼容 ### 分组格式） ---------- */
  function adviceHtml(text) {
    const src = String(text || '');
    const ICON = { '技术': '🧩', '面试技巧': '🎤', '态度': '🙋', '稳定': '⚖️', '性格': '🧭' };
    const iconOf = (c) => ICON[c] ||
      (/技术/.test(c) ? '🧩' : /技巧|表达/.test(c) ? '🎤' : /态度/.test(c) ? '🙋'
        : /稳定|动机/.test(c) ? '⚖️' : /性格|偏好/.test(c) ? '🧭' : '📌');

    // 新格式：- 【技术】一句话
    const tagged = [];
    src.split('\n').forEach((raw) => {
      const m = raw.trim().match(/^[-*]\s*【(.+?)】\s*(.+)$/);
      if (m) tagged.push({ cat: m[1].trim(), text: m[2].trim() });
    });
    if (tagged.length) {
      return '<div class="adv-wrap">' + tagged.map((t) => `
        <div class="adv-card">
          <div class="adv-head">${iconOf(t.cat)}<span>${esc(t.cat)}</span></div>
          <ul><li>${inline(t.text)}</li></ul>
        </div>`).join('') + '</div>';
    }

    // 旧格式：### 分类 下挂 - 列表
    const groups = { '技术': [], '面试技巧': [], '态度': [], '稳定': [], '性格': [] };
    let cur = '';
    src.split('\n').forEach((raw) => {
      const ln = raw.trim();
      if (!ln) return;
      const h = ln.match(/^#{2,4}\s*(.+)$/);
      if (h) {
        const t = h[1];
        cur = /技术/.test(t) ? '技术'
          : /技巧|表达/.test(t) ? '面试技巧'
            : /态度/.test(t) ? '态度'
              : /稳定|动机/.test(t) ? '稳定'
                : /性格|偏好/.test(t) ? '性格' : '';
        return;
      }
      const li = ln.replace(/^[-*]\s+/, '');
      const target = cur || (/技术/.test(li) ? '技术' : /表达|回答/.test(li) ? '面试技巧' : '态度');
      if (groups[target]) groups[target].push(li);
    });

    const html = Object.keys(groups).filter((k) => groups[k].length).map((k) => `
      <div class="adv-card">
        <div class="adv-head">${ICON[k]}<span>${k}方面</span></div>
        <ul>${groups[k].map((t) => `<li>${inline(t)}</li>`).join('')}</ul>
      </div>`).join('');

    return html || mdToHtml(text);
  }

  /* 有效回答不足时的警示条 */
  function showValidityWarn(valid, total) {
    const head = document.querySelector('#screen-report .page-head');
    if (!head) return;
    let w = document.getElementById('validity-warn');
    const bad = valid < Math.max(3, Math.ceil(total * 0.5));
    if (!bad) { if (w) w.remove(); return; }
    if (!w) {
      w = document.createElement('div');
      w.id = 'validity-warn';
      w.className = 'validity-warn';
      head.parentNode.insertBefore(w, head.nextSibling);
    }
    w.innerHTML = '<b>本场有效回答不足</b>'
      + '只记录了 ' + valid + ' 条超过 20 字的回答（共 ' + total + ' 次作答），'
      + '这份评分的参考价值有限。建议完整跑完一轮再看结果。';
  }

  async function showReport(md, opts) {
    opts = opts || {};
    state.report = md;

    // 综合分：取四维平均
    const dims = [];
    const re = /\|\s*(岗位匹配|技术深度|表达结构|动机稳定性)\s*\|\s*(\d{1,3})\s*\|/g;
    let m;
    while ((m = re.exec(md))) dims.push({ name: m[1], score: +m[2] });
    const avg = dims.length ? Math.round(dims.reduce((a, b) => a + b.score, 0) / dims.length) : 0;

    const num = $('#score-num'); if (num) num.textContent = String(avg);
    const fg = $('#score-ring-fg');
    if (fg) {
      const C = 2 * Math.PI * 68;
      fg.style.strokeDasharray = C;
      fg.style.strokeDashoffset = C * (1 - avg / 100);
    }
    const lv = $('#score-level');
    if (lv) lv.textContent = avg >= 85 ? '优秀' : avg >= 70 ? '良好' : avg >= 60 ? '及格' : '待提升';

    const concl = md.match(/##\s*综合结论\s*\n+([\s\S]*?)(?=\n##\s|$)/);
    const cmt = $('#score-comment');
    if (cmt) cmt.textContent = concl ? concl[1].replace(/\n{2,}/g, ' ').trim() : '';

    const dl = $('#dim-list');
    if (dl) dl.innerHTML = dims.length ? radarSVG(dims) : '';

    const qa = $('#qa-list');
    if (qa) {
      const mm = mindMap(md);
      if (mm) {
        qa.innerHTML = mm;
      } else {
        // 解析不出结构就退回表格，别显示空壳
        const seg2 = md.match(/##\s*逐题反馈\s*\n+([\s\S]*?)(?=\n##\s|$)/);
        qa.innerHTML = seg2 ? mdToHtml(seg2[1]) : '<p class="md-p">本场没有逐题记录</p>';
      }
    }

    // 学习建议：报告里没有这一节就现场补一份（分五类）
    let advText = '';
    const seg = md.match(/##\s*学习建议\s*\n+([\s\S]*?)(?=\n##\s|$)/);
    if (seg) {
      advText = seg[1];
    } else {
      try {
        const extra = await callModel([
          {
            role: 'system',
            content: '根据用户给你的面试报告，挑出这场面试最致命的 3 个问题，按严重程度排序。每条一句话、不超过 40 字、具体可执行，不要重复报告里已有的内容。格式：先写 ## 学习建议，然后 3 行「- 【分类】建议」。分类只能从：技术、面试技巧、态度、稳定性、性格 里选，三条不要重复同一类。'
          },
          { role: 'user', content: md }
        ], { temperature: 0.5, max_tokens: 900 });
        const m2 = extra.match(/##\s*学习建议\s*\n+([\s\S]*)/);
        advText = m2 ? m2[1] : extra;
      } catch (e) { advText = ''; }
    }

    const gaps = md.match(/##\s*待补能力\s*\n+([\s\S]*?)(?=\n##\s|$)/);
    const note = md.match(/##\s*面试官备注\s*\n+([\s\S]*?)(?=\n##\s|$)/);

    const adv = $('#advice-list');
    if (adv) {
      adv.innerHTML =
        (advText ? '<div class="adv-wrap">' + adviceHtml(advText) + '</div>' : '') +
        (gaps ? '<div class="adv-sub">待补能力</div>' + mdToHtml(gaps[1]) : '') +
        (note ? '<div class="adv-sub">面试官备注</div>' + mdToHtml(note[1]) : '');
    }

    // 有效回答不足时给出警示（查看历史记录时不判断）
    if (opts.save !== false) {
      const totalAns = state.answers.length;
      const validAns = state.answers.filter((a) => a.trim().length > 20).length;
      showValidityWarn(validAns, totalAns);
    }

    const sub = $('#report-sub');
    if (sub) sub.textContent = '由大模型根据本场完整对话生成，评分与依据均可在下方核对';

    // 和上一次对比（本次还没写入记录，所以 loadRecords()[0] 就是上一次）
    const hp = $('#history-panel'), hb = $('#history-body');
    if (hp && hb) {
      const prevRec = (opts.prevRec !== undefined) ? opts.prevRec : loadRecords()[0];
      if (prevRec && prevRec.dims && prevRec.dims.length && dims.length) {
        hp.hidden = false;
        hb.innerHTML = compareHtml(dims, prevRec);
      } else {
        hp.hidden = true;
        hb.innerHTML = '';
      }
    }

    // 写入本次记录（查看历史时不写）
    if (dims.length && opts.save !== false) {
      pushRecord({
        date: new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }),
        company: state.company ? state.company.name : '—',
        position: state.picked ? state.picked.name : '—',
        total: avg,
        dims: dims,
        report: md
      });
      renderHistoryEntry();
      renderHeroPanel();
    }

    releaseMedia();
    go('report');
    setNav('面试结束');
  }

  /* ============================================================
   * 事件绑定
   * ============================================================ */
  function bind() {
    // 简历区折叠
    const tgl = $('#rz-toggle'), body = $('#rz-body');
    if (tgl && body) {
      tgl.onclick = () => {
        const open = body.hidden;
        body.hidden = !open;
        tgl.setAttribute('aria-expanded', String(open));
        const lb = $('#rz-label'); if (lb) lb.textContent = open ? '收起简历' : '添加简历';
        const pl = tgl.querySelector('.rz-plus'); if (pl) pl.textContent = open ? '－' : '＋';
      };
    }

    const drop = $('#drop'), fi = $('#file-input');
    if (drop && fi) {
      drop.onclick = () => fi.click();
      drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); } };
      fi.onchange = (e) => handleFile(e.target.files[0]);
      ['dragenter', 'dragover'].forEach((ev) =>
        drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
      ['dragleave', 'drop'].forEach((ev) =>
        drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
      drop.addEventListener('drop', (e) => handleFile(e.dataTransfer.files && e.dataTransfer.files[0]));
    }

    const ana = $('#rz-analyze'); if (ana) ana.onclick = analyzeResume;
    const clr = $('#rz-clear');
    if (clr) clr.onclick = () => {
      const t = $('#resume-text'); if (t) t.value = '';
      const r = $('#rz-result'); if (r) { r.hidden = true; r.innerHTML = ''; }
      $('#career-grid').innerHTML = '';
      const cg = $('#company-grid'); if (cg) { cg.innerHTML = ''; cg.hidden = true; }
      const ch = $('#company-head'); if (ch) ch.hidden = true;
      const ph = $('#positions-head'); if (ph) ph.hidden = true;
      state.positions = []; state.picked = null; state.company = null;
      refreshDock();
    };
    const sample = $('#rz-sample');
    if (sample) sample.onclick = async () => {
      const t = $('#resume-text');
      if (t) t.value = SAMPLE;
      await analyzeResume();
    };

    const start = $('#btn-start'); if (start) start.onclick = beginInterview;

    // 模式选择
    $$('#mode-pick .mode').forEach((b) => {
      b.onclick = () => {
        $$('#mode-pick .mode').forEach((x) => x.classList.remove('is-sel'));
        b.classList.add('is-sel');
        state.mode = b.dataset.mode;
        toast(state.mode === 'real' ? '全真模拟：开始后会先做设备检查' : '文字练习：不检测设备，直接开始');
      };
    });

    // 设备页
    const dr = $('#btn-device-retry'); if (dr) dr.onclick = requestMedia;
    const dskip = $('#btn-device-skip');
    if (dskip) dskip.onclick = () => {
      const b = $('#btn-device-start'); if (b) b.disabled = false;
      toast('已跳过检查，可以进入面试');
    };
    const dstart = $('#btn-device-start'); if (dstart) dstart.onclick = enterInterview;

    const send = $('#btn-send');
    if (send) send.onclick = () => {
      const inp = $('#answer-input');
      const v = (inp.value || '').trim();
      if (!v) return;
      inp.value = '';
      const wc = $('#word-count'); if (wc) wc.textContent = '0 字';
      inp.style.height = 'auto';
      turn(v, true);
    };

    const inp = $('#answer-input');
    if (inp) {
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#btn-send').click(); }
      });
      inp.addEventListener('input', (e) => {
        e.target.style.height = 'auto';
        e.target.style.height = Math.min(e.target.scrollHeight, 150) + 'px';
        const wc = $('#word-count');
        if (wc) wc.textContent = (e.target.value.trim().length) + ' 字';
      });
    }

    const skip = $('#btn-skip'); if (skip) skip.onclick = () => turn('跳过', true);
    const end = $('#btn-end');
    if (end) end.onclick = () => {
      const ok = window.confirm('确定结束面试并出报告？没答完的题会记为未回答。');
      if (ok) { clearInterval(state.timerId); turn('结束'); }
    };
    const tts = $('#btn-tts');
    if (tts) tts.onclick = () => {
      const msgs = $$('#chat-log .bubble');
      const last = msgs[msgs.length - 1];
      if (last && 'speechSynthesis' in window) {
        const u = new SpeechSynthesisUtterance(last.innerText.slice(0, 400));
        u.lang = 'zh-CN'; u.rate = 1;
        speechSynthesis.cancel(); speechSynthesis.speak(u);
      }
    };

    const copy = $('#btn-copy');
    if (copy) copy.onclick = async () => {
      try { await navigator.clipboard.writeText(state.report); toast('报告已复制'); }
      catch (e) { toast('复制失败，手动选中吧'); }
    };
    const change = $('#btn-change');
    if (change) change.onclick = () => { clearInterval(state.timerId); releaseMedia(); go('home'); };
    const restart = $('#btn-restart');
    if (restart) restart.onclick = () => { clearInterval(state.timerId); releaseMedia(); beginInterview(); };

    // 返回按钮
    $$('[data-go]').forEach((b) => { b.onclick = () => go(b.dataset.go); });
    $$('[data-nav-home]').forEach((b) => {
      b.onclick = (e) => { e.preventDefault(); clearInterval(state.timerId); go('home'); };
    });
  }

  /* ---------------- 注入 Markdown 样式（不动原 CSS 文件） ---------------- */
  function injectStyle() {
    const css = `
      .bubble .md-h{font-size:13.5px;font-weight:600;margin:12px 0 7px;color:#c7d2fe}
      .bubble .md-h:first-child{margin-top:0}
      .bubble .md-p{margin:0 0 8px;line-height:1.7}
      .bubble .md-p:last-child{margin-bottom:0}
      .bubble .md-ul{margin:7px 0;padding-left:18px}
      .bubble .md-ul li{margin:3px 0}
      .bubble .md-tb{overflow-x:auto;margin:9px 0}
      .bubble .md-tb table{width:100%;border-collapse:collapse;font-size:12px}
      .bubble .md-tb th,.bubble .md-tb td{border:1px solid rgba(255,255,255,.13);padding:6px 8px;text-align:left;vertical-align:top}
      .bubble .md-tb th{background:rgba(99,102,241,.18);font-weight:600;white-space:nowrap}
      .bubble code{background:rgba(99,102,241,.16);padding:1px 4px;border-radius:4px;font-size:12px}
      #qa-list .md-tb table{width:100%;border-collapse:collapse;font-size:12px}
      #qa-list .md-tb th,#qa-list .md-tb td{border:1px solid rgba(255,255,255,.12);padding:7px 9px;text-align:left;vertical-align:top}
      #qa-list .md-tb th{background:rgba(99,102,241,.16)}
      #advice-list .md-h{font-size:13px;margin:12px 0 6px;color:#c7d2fe}
      #advice-list .md-p{margin:6px 0}
      #advice-list .md-ul{padding-left:18px;margin:6px 0}
      .drop.over{border-color:#6366f1!important;background:rgba(99,102,241,.09)!important}
      .mode-pick{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:28px}
      @media(max-width:720px){.mode-pick{grid-template-columns:1fr}}
      .mode{
        display:flex;flex-direction:column;gap:7px;text-align:left;cursor:pointer;
        padding:18px 20px;border-radius:16px;transition:.18s;
        background:linear-gradient(180deg,rgba(255,255,255,.035),rgba(255,255,255,.012));
        border:1px solid rgba(255,255,255,.09);
      }
      .mode:hover{transform:translateY(-2px);border-color:rgba(99,102,241,.55);box-shadow:0 16px 36px -24px rgba(99,102,241,.95)}
      .mode.is-sel{
        border-color:#6366f1;background:rgba(99,102,241,.10);
        box-shadow:0 0 0 1px #6366f1,0 18px 42px -26px rgba(99,102,241,1);
      }
      .mode-ic{font-size:21px;line-height:1}
      .mode b{font-size:15px;color:#e8ecf7;font-weight:600}
      .mode-desc{font-size:12.5px;color:#8c97ae;line-height:1.62}
      .cam-box video{object-fit:cover}
      .check-status.ok{color:#22c55e}
      .check-status.bad{color:#f87171}

      /* 报告：雷达图 */
      #dim-list{display:flex;justify-content:center;padding:6px 0 2px}
      #dim-list svg{overflow:visible}

      /* 报告：逐题脑图 */
      .mind{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-top:4px}
      .mind.single{grid-template-columns:1fr}
      .mind.single .mind-col{max-width:540px;margin:0 auto;width:100%}
      #modal-body{max-height:58vh;overflow-y:auto;padding-right:4px}
      #modal-body::-webkit-scrollbar{width:6px}
      #modal-body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14);border-radius:3px}
      @media(max-width:780px){.mind{grid-template-columns:1fr}}
      .mind-col{display:flex;flex-direction:column;align-items:center;gap:14px}
      .mind-hub{
        width:92px;height:92px;border-radius:50%;display:flex;flex-direction:column;
        align-items:center;justify-content:center;gap:2px;font-size:13px;font-weight:600;
        border:1.5px solid;flex:none;letter-spacing:.5px;
      }
      .mind-hub small{font-size:10px;font-weight:400;opacity:.75;letter-spacing:0}
      .mind-hub.hr{color:#22d3ee;border-color:rgba(34,211,238,.5);background:rgba(34,211,238,.09);
        box-shadow:0 0 30px -10px rgba(34,211,238,.85)}
      .mind-hub.tech{color:#a5b4fc;border-color:rgba(99,102,241,.55);background:rgba(99,102,241,.11);
        box-shadow:0 0 30px -10px rgba(99,102,241,.9)}
      .mind-branches{
        width:100%;display:flex;flex-direction:column;gap:8px;
        padding-left:14px;border-left:1px dashed rgba(255,255,255,.14);margin-left:6px;
      }
      .mind-node{
        position:relative;background:rgba(255,255,255,.028);border:1px solid rgba(255,255,255,.07);
        border-radius:10px;transition:.16s;
      }
      .mind-node::before{
        content:'';position:absolute;left:-15px;top:19px;width:14px;height:1px;
        background:rgba(255,255,255,.16);
      }
      .mind-node:hover{border-color:rgba(99,102,241,.4);background:rgba(99,102,241,.06)}
      .mind-node[open]{border-color:rgba(99,102,241,.5);background:rgba(99,102,241,.075)}
      .mind-node summary{
        cursor:pointer;padding:10px 12px;font-size:12.5px;color:#dbe2f0;
        display:flex;gap:9px;align-items:flex-start;list-style:none;line-height:1.55;
      }
      .mind-node summary::-webkit-details-marker{display:none}
      .mind-node summary i{
        flex:none;width:17px;height:17px;border-radius:50%;background:rgba(99,102,241,.28);
        color:#c7d2fe;font-size:10px;display:flex;align-items:center;justify-content:center;
        font-style:normal;margin-top:2px;
      }
      .mind-body{
        padding:2px 13px 13px 38px;font-size:12px;color:#8c97ae;line-height:1.7;
        border-top:1px dashed rgba(255,255,255,.07);margin-top:2px;padding-top:10px;
      }
      .mind-body p{margin:6px 0}
      .mind-body b{color:#a5b4fc;font-weight:600;margin-right:7px}

      /* 报告：分类建议 */
      .adv-wrap{display:flex;flex-direction:column;gap:10px;margin-bottom:6px}
      .adv-card{
        background:rgba(255,255,255,.028);border:1px solid rgba(255,255,255,.07);
        border-radius:11px;padding:12px 14px;
      }
      .adv-head{
        display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600;
        color:#c7d2fe;margin-bottom:7px;
      }
      .adv-card ul{margin:0;padding-left:17px}
      .adv-card li{font-size:12.5px;color:#9aa5bb;line-height:1.7;margin:3px 0}
      .adv-sub{
        font-size:12px;font-weight:600;color:#8c97ae;letter-spacing:1px;
        margin:18px 0 8px;padding-top:12px;border-top:1px solid rgba(255,255,255,.07);
      }
      #advice-list .md-h{font-size:13px;margin:10px 0 6px;color:#c7d2fe}
      #advice-list .md-p{margin:6px 0;font-size:12.5px;color:#9aa5bb;line-height:1.7}
      #advice-list .md-ul{padding-left:17px;margin:5px 0}
      #advice-list .md-ul li{font-size:12.5px;color:#9aa5bb;line-height:1.7}

      /* 雷达图容器与图例 */
      .radar-box{width:100%}
      .radar-legend{display:flex;gap:16px;justify-content:center;margin-top:6px;font-size:11.5px;color:#8c97ae}
      .radar-legend span{display:flex;align-items:center;gap:6px}
      .radar-legend i{width:14px;height:3px;border-radius:2px;display:inline-block}
      .radar-legend i.dash{background:repeating-linear-gradient(90deg,#22d3ee 0 5px,transparent 5px 8px)}

      /* 历史对比 */
      .cmp-chart{margin:4px 0 16px}
      .cmp-table{width:100%;border-collapse:collapse;font-size:13px;margin-bottom:12px}
      .cmp-table th,.cmp-table td{border:1px solid rgba(255,255,255,.09);padding:8px 11px;text-align:left}
      .cmp-table th{background:rgba(99,102,241,.14);font-weight:600;font-size:12px;color:#c7d2fe}
      .cmp-table tr.cmp-total td{background:rgba(255,255,255,.03);font-weight:600}
      .dt{font-weight:600}
      .dt.up{color:#4ade80}
      .dt.down{color:#f87171}
      .dt.flat{color:#8c97ae}
      .cmp-meta{font-size:11.5px;color:#69748c;margin-bottom:10px}
      .cmp-tips{margin:0;padding-left:18px}
      .cmp-tips li{font-size:12.5px;color:#9aa5bb;line-height:1.75;margin:5px 0}
      .cmp-tips b{color:#c7d2fe}

      /* 首页记录入口 */
      .hist-btn{
        display:inline-flex;align-items:center;gap:10px;cursor:pointer;
        background:rgba(99,102,241,.10);border:1px solid rgba(99,102,241,.34);
        color:#c7d2fe;border-radius:999px;padding:8px 16px;font-size:13px;transition:.16s;
      }
      .hist-btn:hover{background:rgba(99,102,241,.2);border-color:rgba(99,102,241,.6)}
      .hist-btn i{font-style:normal;font-size:11px;color:#8c97ae}

      /* 记录列表弹窗 */
      .hist-row{
        border:1px solid rgba(255,255,255,.08);border-radius:10px;
        padding:11px 13px;margin-bottom:9px;background:rgba(255,255,255,.025);text-align:left;
      }
      .hist-top{display:flex;justify-content:space-between;align-items:baseline}
      .hist-top b{font-size:12.5px;color:#dbe2f0;font-weight:600}
      .hist-top em{font-style:normal;font-size:15px;font-weight:700;color:#818cf8}
      .hist-sub{font-size:11.5px;color:#8c97ae;margin-top:3px}
      .hist-dims{display:flex;flex-wrap:wrap;gap:6px;margin-top:7px}
      .hist-dims span{
        font-size:10.5px;color:#9aa5bb;background:rgba(99,102,241,.12);
        border-radius:5px;padding:2px 7px;
      }
      .hist-click{cursor:pointer;transition:.15s}
      .hist-click:hover{border-color:rgba(99,102,241,.55);background:rgba(99,102,241,.1);transform:translateX(2px)}

      /* 首页两栏 + 右侧战绩面板 */
      .hero{
        display:grid;grid-template-columns:1.22fr .98fr;gap:44px;align-items:stretch;
        max-width:none;padding:52px 0 40px;
      }
      .hero-left{display:flex;flex-direction:column;justify-content:center;min-width:0}
      .hero-right{max-width:452px;justify-self:end;align-self:center;width:100%}
      @media(max-width:900px){
        .hero{grid-template-columns:1fr;gap:26px}
        .hero-right{max-width:none;justify-self:stretch}
      }
      .hero-left,.hero-right{min-width:0}
      .hp-card{
        background:linear-gradient(180deg,rgba(21,27,44,.92),rgba(13,18,32,.94));
        border:1px solid rgba(255,255,255,.09);border-radius:18px;padding:16px 16px 15px;
        box-shadow:0 24px 56px -28px rgba(0,0,0,.95),inset 0 1px 0 rgba(255,255,255,.045);
      }
      .hp-head{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:4px}
      .hp-head span{font-size:11px;color:#69748c;letter-spacing:1.2px}
      .hp-head b{font-size:30px;font-weight:700;line-height:1;color:#c7d2fe;letter-spacing:-1px}
      .hp-head b i{font-size:10.5px;font-style:normal;font-weight:400;color:#69748c;margin-left:6px;letter-spacing:0}
      .hp-chart{margin:0 0 2px}
      .hp-legend{
        display:flex;gap:16px;justify-content:center;margin:2px 0 8px;
        font-size:10.5px;color:#7d89a3;
      }
      .hp-legend span{display:flex;align-items:center;gap:6px}
      .hp-legend i{width:14px;height:3px;border-radius:2px;background:#818cf8;display:inline-block}
      .hp-legend i.dash{background:repeating-linear-gradient(90deg,#22d3ee 0 4px,transparent 4px 7px)}
      .hp-art{
        font-size:16px;font-weight:700;line-height:1.55;margin-top:2px;letter-spacing:.4px;
        background:linear-gradient(100deg,#ffffff 0%,#a5b4fc 46%,#22d3ee 100%);
        -webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;
      }
      .hp-trend{font-size:11.5px;font-weight:600;margin-top:7px;letter-spacing:.4px}
      .hp-trend.up{color:#4ade80}
      .hp-trend.down{color:#f87171}
      .hp-card-empty{text-align:center;padding:34px 22px}
      .hp-empty-art{
        font-size:22px;font-weight:800;letter-spacing:2px;margin-bottom:12px;
        background:linear-gradient(100deg,#4b5674,#69748c 60%,#4b5674);
        -webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;
      }
      .hp-card-empty p{font-size:12px;color:#5c677f;line-height:1.9;margin:0}

      /* ===== 动态星海背景 ===== */
      #bg-canvas{
        position:fixed;inset:0;width:100%;height:100%;
        z-index:0;pointer-events:none;display:block;
      }
      body{background-color:#070a12}

      /* 去掉左上角的 App 图标和版本胶囊，只留纯文字品牌 */
      .brand-mark,.brand-badge{display:none!important}
      .brand{gap:0!important}
      .brand-name{font-weight:600;letter-spacing:.4px;color:#dbe2f0;font-size:15px}

      /* ===== 视觉打磨 ===== */
      /* 滚动条 */
      ::-webkit-scrollbar{width:10px;height:10px}
      ::-webkit-scrollbar-track{background:transparent}
      ::-webkit-scrollbar-thumb{background:rgba(99,102,241,.22);border-radius:6px;border:2px solid transparent;background-clip:padding-box}
      ::-webkit-scrollbar-thumb:hover{background:rgba(99,102,241,.42);background-clip:padding-box}

      /* 卡片顶部一道渐变光 */
      .hp-card{position:relative;overflow:hidden}
      .hp-card::before{
        content:'';position:absolute;top:0;left:0;right:0;height:1.5px;
        background:linear-gradient(90deg,transparent,#6366f1 30%,#22d3ee 70%,transparent);
        opacity:.85;
      }
      .panel{position:relative}

      /* 数字用渐变，跟标题呼应 */
      .hp-head b{
        background:linear-gradient(120deg,#ffffff 10%,#a5b4fc 56%,#22d3ee 100%);
        -webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;
      }
      #score-num{
        background:linear-gradient(120deg,#ffffff 12%,#c7d2fe 58%,#22d3ee 100%);
        -webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;
      }

      /* 雷达图发光，让它成为视觉焦点 */
      .hp-chart svg{filter:drop-shadow(0 2px 16px rgba(99,102,241,.32))}
      #dim-list svg{filter:drop-shadow(0 2px 20px rgba(99,102,241,.28))}

      /* 模式卡选中时发光 */
      .mode.is-sel{
        box-shadow:0 0 0 1px #6366f1,0 18px 42px -26px rgba(99,102,241,1),
                   0 0 34px -14px rgba(99,102,241,.95);
      }
      .mode.is-sel .mode-ic{transform:scale(1.08)}
      .mode-ic{transition:transform .18s}

      /* 岗位/公司卡片选中态加强 */
      .career{transition:transform .18s,border-color .18s,box-shadow .18s,background .18s}
      .career.is-sel .career-check{transform:scale(1)}

      /* 入场动效 */
      @keyframes hIn{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
      .hero-left{animation:hIn .55s cubic-bezier(.22,1,.36,1) both}
      .hero-right{animation:hIn .6s cubic-bezier(.22,1,.36,1) .08s both}
      .section-head{animation:hIn .5s cubic-bezier(.22,1,.36,1) both}
      .mode-pick{animation:hIn .55s cubic-bezier(.22,1,.36,1) .05s both}

      /* 标题区节奏收紧 */
      .hero{padding-bottom:26px}
      .section-head{margin-top:34px}
      .eyebrow{opacity:.85}
      .hero-sub{max-width:520px;line-height:1.85}

      /* 统计项更像一组数据 */
      .hero-stats{gap:30px;margin-top:30px}
      .stat b{
        font-size:23px;
        background:linear-gradient(120deg,#fff,#c7d2fe);
        -webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;
      }
      .stat span{letter-spacing:.4px}

      /* 记录入口做成卡片感 */
      .hist-btn{
        box-shadow:0 10px 26px -18px rgba(99,102,241,.9),inset 0 1px 0 rgba(255,255,255,.06);
      }
      .hist-btn:hover{transform:translateY(-1px)}

      /* 输入区焦点态 */
      textarea:focus,.composer textarea:focus{
        border-color:rgba(99,102,241,.75);
        box-shadow:0 0 0 3px rgba(99,102,241,.14);
      }

      /* 报告面板统一描边与圆角 */
      .panel,.score-card{
        border-radius:var(--r-lg,16px);
        box-shadow:0 18px 44px -30px rgba(0,0,0,.9);
      }

      /* 手机适配：只覆盖新增组件，原有布局交给 style.css 的两档断点 */
      @media(max-width:700px){
        .hero{padding:30px 0 22px;gap:20px}
        .hp-card{padding:16px 15px 14px;border-radius:16px}
        .hp-head span{font-size:10.5px}
        .hp-head b{font-size:26px}
        .hp-head b i{font-size:10px}
        .hp-art{font-size:14px;line-height:1.5}
        .hp-trend{font-size:11px}
        .hp-card-empty{padding:26px 16px}
        .hp-empty-art{font-size:19px;letter-spacing:1.5px}
        .hist-btn{padding:7px 14px;font-size:12px}
        .mode{padding:15px 16px}
        .mode b{font-size:14px}
        .mode-desc{font-size:12px}
        .mind-hub{width:74px;height:74px;font-size:12px}
        .mind-hub small{font-size:9.5px}
        .mind-branches{padding-left:11px;gap:7px}
        .mind-node summary{font-size:12px;padding:9px 10px;gap:7px}
        .mind-body{padding-left:14px;font-size:11.5px}
        .mind-node::before{left:-12px;width:11px}
        .cmp-table{font-size:11.5px}
        .cmp-table th,.cmp-table td{padding:6px 7px}
        .cmp-tips li{font-size:12px}
        .adv-card{padding:11px 12px}
        .adv-card li{font-size:12px}
        .adv-sub{margin-top:15px}
        .validity-warn{font-size:12px;padding:11px 13px;margin-bottom:14px}
        .hist-row{padding:10px 11px}
        .hist-top b{font-size:12px}
        .hist-top em{font-size:14px}
        #modal-body{max-height:64vh}
        #dim-list svg{max-width:280px!important}
      }
      @media(max-width:420px){
        .hp-art{font-size:13px}
        .hero-stats{gap:14px}
        .stat b{font-size:19px}
        .stat span{font-size:10px}
      }

      /* 有效回答不足的警示条 */
      .validity-warn{
        margin:0 0 18px;padding:13px 16px;border-radius:12px;font-size:13px;line-height:1.7;
        color:#fbbf24;background:rgba(251,191,36,.08);border:1px solid rgba(251,191,36,.3);
      }
      .validity-warn b{display:block;margin-bottom:3px;font-weight:600;color:#fcd34d}
    `;
    const s = document.createElement('style');
    s.textContent = css;
    document.head.appendChild(s);
  }

  const SAMPLE = `李溪林　求职岗位：网络安全工程师
手机 13753216346　邮箱 lxl1124mc@gmail.com　现居广州
教育经历
广东轻工职业技术大学 云计算技术应用（网安方向）2023.9-2026.7，GPA 4.07/5（专业前 10%）
主修：PHP脚本、python安全开发、计算机网络、路由交换技术、Linux/Windows服务器配置、内网渗透技术、网络渗透与防护、信息安全产品配置
广东东软学院 计算机科学与技术 2026.9-2028.7
实习经历
2025.10 领信数科信息技术有限公司｜网络安全实习生：十五运会和残奥会广州市城市侧重点保障网络安全保卫，负责常态化监测值守、流量异常发现与响应、风险研判与报告
2026.03 广州理想资讯科技有限公司｜技术服务工程师：政企网络安全专项巡检、入网准入设备现场部署、终端安全配置、防火墙策略及物理接口现场检查、撰写安全通报报告
项目经历
毕业设计：中小型企业云安全架构设计与实现（2025.10-2026.03）。pfSense 划分 DMZ/内网/外网安全域并配 ACL；Web 侧部署 ModSecurity 结合 OWASP 核心规则集；搭建 ELK 日志采集与告警；内网 DVWA 靶场验证检测响应闭环
内网渗透项目：独立完成三层网络域渗透，从外网漏洞利用到内网横向移动、域控权限掌控，实践黄金票据做权限维持
Web 渗透项目：Burp Suite、Metasploit 进行漏洞扫描、SQL 注入利用、WebShell 上传
校外项目：重保项目、挖漏洞项目（HCL AppScan 扫高校平台并手验高危漏洞）、护网项目（深信服云对抗）、安全巡检项目
专业技能
深信服 SCSA-Pre、软考网络工程师、华为云原生 HCCDA、HarmonyOS 开发者认证
熟悉 OWASP Top 10、应急响应、靶场实战；Docker 与 K8s 部署；系统安全加固、密码学（openssl/RSA/CA/HTTPS）、SSH 认证；Nmap、BurpSuite、SQLmap、AWVS；Linux、Windows、银河麒麟；深信服 AC/AF；AWS、华为云、阿里云
竞赛荣誉
2025 ISCC 国家级三等奖；2026 御网杯省级一等奖；2024 省计算机设计大赛网络安全挑战赛三等奖；2025 全国大学生软件创新大赛华南赛区攻防赛三等奖；2025 校信息安全管理与评估一等奖；国家励志奖学金
英语 CET-4，普通话二级甲等，粤语流利`;

  document.addEventListener('DOMContentLoaded', () => {
    injectStyle();
    bind();
    initStarField();
    renderHistoryEntry();
    renderHeroPanel();
    setNav('引擎就绪');
    // 加 ?demo=1 直接看报告页样式，不用跑完整场面试
    if (/[?&]demo=1/.test(location.search)) showReport(DEMO_REPORT, { save: false });
  });

  const DEMO_REPORT = `## 综合结论
具备扎实的安全基础和实战经验，对银行安全工作有清晰认知，成长意愿强烈。推荐等级：可以考虑

## 四维评分
| 维度 | 分数 0-100 | 依据 |
|---|---|---|
| 岗位匹配 | 85 | 有网络安全实习经历、竞赛获奖，毕业设计聚焦安全架构 |
| 技术深度 | 78 | 能描述变更管控六步、SOC 建设三步，但缺等保实操 |
| 表达结构 | 90 | 回答有条理，能先给框架再填细节 |
| 动机稳定性 | 88 | 明确表示长期深耕，不打算频繁跳槽 |

## 逐题反馈
| 阶段 | 问题 | 候选人要点 | 评价 | 建议追问方向 |
|---|---|---|---|---|
| 人事面 | 为什么投递南方银行科技 | 金融对安全是真投入，想在规范环境练扎实 | 认同银行安全特点，动机合理 | 可追问对银行安全特殊性的理解 |
| 人事面 | 未来三年职业规划 | 第一年走通等保全流程，第二到三年独立负责条线评估 | 规划清晰，符合银行发展路径 | 可追问对岗位晋升路径的了解 |
| 技术面 | 变更安全管控流程 | 六步流程，强调变更分级和风险评估 | 流程完整，考虑全面 | 可追问高风险变更的处理 |
| 技术面 | SOC 建设规划 | 数据、用例、闭环三步走 | 思路清晰，符合银行 SOC 需求 | 可追问对银行 SOC 特殊性的理解 |
| 技术面 | 等保测评准备 | 摸底、补硬伤、补文档倒排 | 准备充分，但缺完整项目经验 | 可追问三级具体条款要求 |
| 技术面 | 合规自动化平台设计 | 四模块架构，底座加检查引擎 | 设计合理，考虑合规闭环 | 可追问对平台自身安全的考虑 |

## 待补能力
1. 等保 2.0 项目经验 → 参与至少一个完整测评项目 → 能独立撰写差距分析报告和整改方案
2. 大型企业安全架构设计经验 → 参与安全架构设计或评审 → 能基于业务需求设计合规架构
3. SOC 建设经验 → 参与 SOC 建设或运维 → 能独立设计运营流程和告警机制

## 学习建议
- 【技术】补齐等保测评实操：按 GB/T 22239 的技术要求逐条对照你能碰到的系统自查一遍
- 【面试技巧】遇到不会的题先说明已知边界再给推测，别直接说不会
- 【态度】承认等保经验缺口是对的，但要补上「我打算怎么补」，否则像在找借口

## 面试官备注
候选人在等保项目经验方面存在明显短板，虽然理解合规工作的重要性，但缺乏实际参与测评的经验。这可能影响其在银行安全岗位上的初期工作表现。`;
})();

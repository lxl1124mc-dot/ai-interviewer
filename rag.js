/* ============================================================
 * rag.js — 本地检索增强模块（无外部依赖）
 *
 * 数据源：knowledge/ 下的 6 份岗位 JD + 题库 CSV + 技能词典 CSV
 * 检索思路：
 *   1. 中文按 2-gram 切分，英文/数字按词切分
 *   2. 技能词典里的词命中时加权（核心 5 / 重要 4 / 一般 3 / 侧翼 2）
 *   3. 岗位名强命中加权
 *   4. 倒排索引 + IDF 打分，返回带来源的片段
 * 所有命中都能追溯到具体文件，便于报告里写清楚"检索到了什么"。
 * ============================================================ */

const fs = require('fs');
const path = require('path');

const KNOW = path.join(__dirname, 'knowledge');

/* ---------- 工具：去 BOM、CSV 解析 ---------- */
function stripBOM(s) { return s.replace(/^\uFEFF/, ''); }

function parseCSV(text) {
  const lines = stripBOM(text).split(/\r?\n/).filter((x) => x.trim());
  if (!lines.length) return [];
  const head = lines[0].split(',').map((x) => x.trim());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',');
    const row = {};
    head.forEach((h, j) => { row[h] = (cols[j] || '').trim(); });
    rows.push(row);
  }
  return rows;
}

/* ---------- 分词：中文 2-gram + 英文数字整词 ---------- */
const STOP = new Set(['我们', '你们', '他们', '这个', '那个', '什么', '怎么', '如何', '可以', '一个', '没有', '还有', '就是', '不是', '以及', '或者', '进行', '通过', '使用']);

function tokenize(text) {
  const s = String(text || '').toLowerCase();
  const out = [];
  // 英文/数字词
  const en = s.match(/[a-z][a-z0-9+.#-]{1,}/g) || [];
  en.forEach((w) => out.push(w));
  // 中文按 2-gram
  const zh = s.match(/[\u4e00-\u9fa5]+/g) || [];
  zh.forEach((seg) => {
    for (let i = 0; i < seg.length - 1; i++) {
      const g = seg.slice(i, i + 2);
      if (!STOP.has(g)) out.push(g);
    }
  });
  return out;
}

/* ---------- 载入知识库，切成可检索的块 ---------- */
let CHUNKS = [];
let IDF = {};
let DICT = {};       // 技能词 -> 权重
let JOB_HINT = {};   // 岗位ID -> 岗位名

function load() {
  CHUNKS = [];
  DICT = {};
  JOB_HINT = {};

  // 1) 技能词典：{岗位ID, 岗位名称, 匹配关键词, 权重, 展示名}
  try {
    const dictRows = parseCSV(fs.readFileSync(path.join(KNOW, '岗位技能词典.csv'), 'utf8'));
    dictRows.forEach((r) => {
      const w = Number(r['权重']) || 2;
      const k = (r['匹配关键词'] || '').toLowerCase();
      if (k) DICT[k] = Math.max(DICT[k] || 0, w);
      JOB_HINT[r['岗位ID']] = r['岗位名称'];
    });
  } catch (e) { /* 词典缺失不影响主流程 */ }

  // 2) JD 文档：按「考察点 N」切块，每块含题干/引导语/评分关键词/优秀答案
  const jdDir = path.join(KNOW, 'jd');
  if (fs.existsSync(jdDir)) {
    fs.readdirSync(jdDir).filter((f) => f.endsWith('.txt')).forEach((f) => {
      const raw = stripBOM(fs.readFileSync(path.join(jdDir, f), 'utf8'));
      const jobMatch = raw.match(/^(.+?)岗位能力模型/);
      const jobName = jobMatch ? jobMatch[1].trim() : f.replace(/^知识库-\d+-|\.txt$/g, '');
      // 头部（岗位定位 + 技能分级）单独成块
      const headEnd = raw.indexOf('三、面试考察点');
      if (headEnd > 0) {
        CHUNKS.push({
          type: 'jd',
          job: jobName,
          source: f,
          section: '岗位定位与技能分级',
          text: raw.slice(0, headEnd).trim()
        });
      }
      // 每个考察点一块
      const parts = raw.split(/考察点\s*\d+/).slice(1);
      parts.forEach((p, i) => {
        const t = p.trim();
        if (t.length > 20) {
          CHUNKS.push({
            type: 'jd',
            job: jobName,
            source: f,
            section: '考察点 ' + (i + 1),
            text: t.slice(0, 900)
          });
        }
      });
    });
  }

  // 3) 题库：通用 6 岗位 + 安全方向补丁，每行一题
  ['题库-全部题目.csv', '题库-安全方向.csv'].forEach((file) => {
    try {
      const qRows = parseCSV(fs.readFileSync(path.join(KNOW, file), 'utf8'));
      qRows.forEach((r) => {
        const job = r['岗位名称'] || JOB_HINT[r['岗位ID']] || '';
        const text = [
          '【' + (r['题型'] || '') + '】' + (r['题干'] || ''),
          '作答提示：' + (r['作答提示'] || ''),
          '评分关键词：' + (r['评分关键词(权重)'] || ''),
          '参考要点：' + (r['参考要点'] || '')
        ].join('\n');
        CHUNKS.push({
          type: 'question',
          job,
          source: file,
          section: '编号 ' + (r['编号'] || '') + ' · ' + (r['题型'] || ''),
          text
        });
      });
    } catch (e) { /* 题库缺失不影响 JD 检索 */ }
  });

  // 4) 建倒排索引 + IDF
  const df = {};
  CHUNKS.forEach((c, i) => {
    c.tokens = tokenize(c.text + ' ' + c.job);
    c.idx = i;
    const uniq = new Set(c.tokens);
    uniq.forEach((t) => { df[t] = (df[t] || 0) + 1; });
  });
  const N = CHUNKS.length || 1;
  Object.keys(df).forEach((t) => { IDF[t] = Math.log(1 + N / (1 + df[t])); });

  return {
    chunks: CHUNKS.length,
    jd: CHUNKS.filter((c) => c.type === 'jd').length,
    question: CHUNKS.filter((c) => c.type === 'question').length,
    dictWords: Object.keys(DICT).length,
    jobs: [...new Set(CHUNKS.map((c) => c.job).filter(Boolean))]
  };
}

/* ---------- 检索 ---------- */
function retrieve(query, opts) {
  opts = opts || {};
  const topK = Math.min(opts.topK || 5, 12);
  const typeFilter = opts.type || null;      // 'jd' | 'question' | null
  const jobFilter = opts.job || null;        // 岗位名，强过滤

  const qTokens = tokenize(query);
  if (!qTokens.length) return [];

  const scored = [];
  for (const c of CHUNKS) {
    if (typeFilter && c.type !== typeFilter) continue;
    if (jobFilter && c.job && String(c.job).indexOf(jobFilter) < 0) continue;

    let score = 0;
    const hits = new Set();
    for (const t of qTokens) {
      if (!c.tokens.includes(t)) continue;
      hits.add(t);
      let w = IDF[t] || 1;
      // 技能词典命中加权
      if (DICT[t]) w *= (1 + DICT[t] / 3);
      // 岗位名出现在查询里，JD/题目同源加权
      if (jobFilter && c.job && c.job.indexOf(jobFilter) >= 0) w *= 1.5;
      score += w;
    }
    if (!hits.size) continue;
    // 长度归一化，避免长块天然占优
    score = score / Math.sqrt(c.tokens.length || 1);
    scored.push({
      score: Number(score.toFixed(3)),
      type: c.type,
      job: c.job,
      source: c.source,
      section: c.section,
      text: c.text.slice(0, 700),
      hits: [...hits].slice(0, 12)
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

/* ---------- 组装注入提示词的上下文 ---------- */
function buildContext(results, label) {
  if (!results || !results.length) return '';
  const lines = results.map((r, i) => {
    return [
      `[${i + 1}] 来源：${r.source} ｜ ${r.job} ｜ ${r.section} ｜ 相关度 ${r.score}`,
      r.text
    ].join('\n');
  });
  return '\n\n# 检索到的知识库片段（' + (label || 'RAG') + '）\n' +
    '以下是从本地岗位知识库和题库中检索到的内容，回答时必须优先依据这些材料，并在结论里体现你用到了哪几条。\n\n' +
    lines.join('\n\n');
}

module.exports = { load, retrieve, buildContext, tokenize, get stats() { return { chunks: CHUNKS.length }; } };

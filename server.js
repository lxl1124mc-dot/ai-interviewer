/* ============================================================
 * server.js — 本地服务：静态文件 + 智谱 API 代理
 *
 * 为什么需要它：
 *   1. 浏览器直连 open.bigmodel.cn 会被 CORS 拦（智谱不返回跨域头）
 *   2. Key 放在前端页面里等于公开，谁都能拿去用
 * 所以让 node 在本地做一层转发，Key 只存在这个文件里。
 *
 * 跑法：node server.js
 * 访问：http://localhost:8787/agent.html
 * ============================================================ */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const rag = require('./rag');

const KNOW_STATUS = rag.load();

const PORT = 8787;
const HOST = '127.0.0.1';

// 智谱 API Key：优先读环境变量，其次读本地的 zhipu-key.local.js（已被 .gitignore 排除）。
// 不要把真实 Key 写进本文件并提交到任何仓库。
function loadKey() {
  if (process.env.ZHIPU_API_KEY) return process.env.ZHIPU_API_KEY.trim();
  try {
    const k = require('./zhipu-key.local.js').key;
    if (k && String(k).trim()) return String(k).trim();
  } catch (e) { /* 没配本地文件 */ }
  return '';
}
const ZHIPU_KEY = loadKey();
const ZHIPU_HOST = 'open.bigmodel.cn';
const ZHIPU_PATH = '/api/paas/v4/chat/completions';
// 默认模型。glm-4-flash 太小，2000 字的规则撑不住（不提问、判断依据全是空话），
// 实测 glm-4-air 能正确引用简历内容并推进面试，响应约 4 秒。
const DEFAULT_MODEL = 'glm-4-air';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

/* ---------- 代理：把前端的 messages 原样转给智谱 ---------- */
function handleChat(req, res) {
  if (!ZHIPU_KEY) {
    return sendJson(res, 500, {
      error: '未配置智谱 API Key。请在项目目录新建 zhipu-key.local.js：module.exports = { key: "你的Key" }; 或设置环境变量 ZHIPU_API_KEY'
    });
  }
  let raw = '';
  req.on('data', (c) => {
    raw += c;
    if (raw.length > 2 * 1024 * 1024) req.destroy(); // 2MB 上限，防误发大文件
  });
  req.on('end', () => {
    let payload;
    try {
      payload = JSON.parse(raw || '{}');
    } catch (e) {
      return sendJson(res, 400, { error: '请求体不是合法 JSON' });
    }

    const messages = payload.messages;
    if (!Array.isArray(messages) || !messages.length) {
      return sendJson(res, 400, { error: '缺少 messages 数组' });
    }

    const body = JSON.stringify({
      model: payload.model || DEFAULT_MODEL,
      messages: messages,
      temperature: typeof payload.temperature === 'number' ? payload.temperature : 0.3,
      max_tokens: payload.max_tokens || 2500,
      stream: false
    });

    const options = {
      hostname: ZHIPU_HOST,
      path: ZHIPU_PATH,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + ZHIPU_KEY,
        'Content-Length': Buffer.byteLength(body)
      },
      timeout: 60000
    };

    const upstream = https.request(options, (up) => {
      let out = '';
      up.on('data', (d) => { out += d; });
      up.on('end', () => {
        res.writeHead(up.statusCode || 500, {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(out);
      });
    });

    upstream.on('timeout', () => {
      upstream.destroy();
      sendJson(res, 504, { error: '模型响应超时' });
    });
    upstream.on('error', (e) => {
      sendJson(res, 502, { error: '上游请求失败：' + e.message });
    });

    upstream.write(body);
    upstream.end();
  });
}

/* ---------- RAG：本地知识库检索 ---------- */
function handleRetrieve(req, res) {
  const u = new URL(req.url, 'http://localhost');
  const q = u.searchParams.get('q') || '';
  const topK = Number(u.searchParams.get('topK') || 5);
  const type = u.searchParams.get('type') || null;
  const job = u.searchParams.get('job') || null;

  if (!q.trim()) return sendJson(res, 400, { error: '缺少查询词 q' });

  try {
    const results = rag.retrieve(q, { topK, type, job });
    return sendJson(res, 200, {
      query: q,
      count: results.length,
      results,
      kb: KNOW_STATUS
    });
  } catch (e) {
    return sendJson(res, 500, { error: '检索失败：' + e.message });
  }
}

/* ---------- 静态文件 ---------- */
function serveStatic(req, res) {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  let rel = urlPath === '/' ? '/index-agent.html' : urlPath;
  const filePath = path.join(__dirname, rel);

  // 防目录穿越
  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403); return res.end('forbidden');
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 找不到：' + rel);
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS'
    });
    return res.end();
  }
  if (req.url && req.url.startsWith('/api/chat')) return handleChat(req, res);
  if (req.url && req.url.startsWith('/api/retrieve')) return handleRetrieve(req, res);
  return serveStatic(req, res);
});

server.listen(PORT, HOST, () => {
  console.log('AI 面试官（LLM 版）已启动');
  console.log('  打开：http://localhost:' + PORT + '/agent.html');
  console.log('  模型：' + DEFAULT_MODEL);
  console.log('  API Key：' + (ZHIPU_KEY ? '已配置' : '未配置（请新建 zhipu-key.local.js 或设置 ZHIPU_API_KEY）'));
  console.log('  知识库：' + KNOW_STATUS.chunks + ' 块（JD ' + KNOW_STATUS.jd + ' / 题目 ' + KNOW_STATUS.question + '），技能词 ' + KNOW_STATUS.dictWords);
});

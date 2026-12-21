/* 从 data-sec.js 提取安全方向岗位与题目，生成 RAG 可检索的知识库文件。
 * 运行时机：仅需重新生成知识库时执行 `node gen_security_kb.js`。
 */
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, 'data-sec.js'), 'utf8');
const outJD = path.join(__dirname, 'knowledge', 'jd', '知识库-07-网络安全方向.txt');
const outQ = path.join(__dirname, 'knowledge', '题库-安全方向.csv');

// 用受控 eval 解析 data-sec.js 暴露的 SEC_CAREERS
// 文件是 IIFE，内部变量不外露；这里用正则按结构提取，避免执行页面代码。
const jobs = [];
const jobRe = /name:\s*'([^']+)'[\s\S]*?desc:\s*'([^']*)'[\s\S]*?tags:\s*\[([^\]]*)\]/g;
const qRe = /q:\s*'([^']*)',[\s\S]*?cue:\s*'([^']*)'/g;

let m;
const jobMatches = [];
while ((m = jobRe.exec(src))) jobMatches.push({ name: m[1], desc: m[2], tags: m[3], start: m.index });
jobMatches.forEach((j, i) => {
  const end = i + 1 < jobMatches.length ? jobMatches[i + 1].start : src.length;
  const seg = src.slice(j.start, end);
  const qs = [];
  let qm;
  const localQ = /q:\s*'([^']*)',[\s\S]*?cue:\s*'([^']*)'/g;
  while ((qm = localQ.exec(seg))) qs.push({ q: qm[1], cue: qm[2] });
  jobs.push({ ...j, qs });
});

if (!jobs.length) { console.error('未解析到岗位'); process.exit(1); }

// 生成 JD：按现有 6 份的格式
const jdLines = [
  '网络安全方向岗位能力模型与面试评估标准',
  '',
  '一、岗位定位',
  '面向企业安全防护、漏洞治理与应急响应，覆盖甲方安全运营、渗透测试、安全运维与安全开发四类岗位。',
  '岗位层级：初中级。',
  '',
  '二、技能要求分级',
  '核心技能（必须掌握）：TCP/IP 协议、Linux 基础、Web 安全基础、日志分析。',
  '重要技能（应当具备）：等保 2.0、WAF / IDS / IPS、漏洞原理与修复、应急响应流程。',
  '一般技能（加分项）：渗透测试方法、代码审计、零信任架构、云安全、SRC 漏洞提交。',
  '侧翼技能（可迁移）：防火墙策略、IPSec VPN、ELK 日志平台、Docker、脚本开发。',
  '',
  '三、面试考察点与优秀答案标准',
  ''
];
let n = 0;
jobs.forEach((j) => {
  jdLines.push('## ' + j.name);
  jdLines.push('岗位描述：' + j.desc);
  jdLines.push('技能标签：' + j.tags.replace(/['\s]/g, ''));
  j.qs.forEach((qq, i) => {
    n++;
    jdLines.push('');
    jdLines.push('考察点 ' + n + '（' + j.name + '）：' + qq.q);
    jdLines.push('引导语：' + qq.cue);
    jdLines.push('优秀答案应覆盖：能说清原理、给出具体操作步骤、结合本人真实项目经历，并说明踩过的坑或边界条件。');
  });
  jdLines.push('');
});
fs.writeFileSync(outJD, jdLines.join('\n'), 'utf8');

// 生成题库 CSV
// CSV：只在含逗号/引号/换行时才加引号，避免值本身带多余引号
const esc = (s) => {
  const v = String(s == null ? '' : s);
  return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
};
const rows = [[
  '编号', '岗位ID', '岗位名称', '难度', '题序', '题型', '题干', '作答提示', '评分关键词(权重)', '参考要点'
].join(',')];
let idx = 100;
jobs.forEach((j) => {
  j.qs.forEach((qq, i) => {
    idx++;
    rows.push([
      String(idx), 'sec-' + j.name, j.name, '初中级', String(i + 1),
      esc(i === 0 ? '自我介绍' : (i === 1 ? '技术原理' : '场景排查')),
      esc(qq.q), esc(qq.cue), esc('原理:4 | 步骤:4 | 具体:5 | 边界:3'),
      esc('讲清原理，给出实际做法，落到简历里的具体项目')
    ].join(','));
  });
});
fs.writeFileSync(outQ, '\uFEFF' + rows.join('\n'), 'utf8');

console.log('生成完成：', outJD, '（考察点 ' + n + '）');
console.log('生成完成：', outQ, '（题目 ' + (idx - 100) + '）');
console.log('岗位：', jobs.map((j) => j.name).join('、'));

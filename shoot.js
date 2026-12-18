/* 用真实浏览器跑一遍流程，截取各环节截图 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const OUT = 'C:/Users/hp/WorkBuddy/2026-10-17-14-41-36/ai-interviewer/shots';
const BASE = 'http://127.0.0.1:8787/index-agent.html';
const SAMPLE = `李溪林　求职岗位：网络安全工程师
广东轻工职业技术大学 云计算技术应用（网安方向）2023.9-2026.7，GPA 4.07/5（专业前 10%）
主修：计算机网络、路由交换技术、Linux/Windows服务器配置、内网渗透技术、网络渗透与防护、信息安全产品配置
广东东软学院 计算机科学与技术 2026.9-2028.7
2025.10 领信数科信息技术有限公司｜网络安全实习生：十五运会和残奥会广州市城市侧重点保障网络安全保卫，负责常态化监测值守、流量异常发现与响应、风险研判与报告
2026.03 广州理想资讯科技有限公司｜技术服务工程师：政企网络安全专项巡检、入网准入设备现场部署、终端安全配置、防火墙策略及物理接口现场检查、撰写安全通报报告
毕业设计：中小型企业云安全架构设计与实现。pfSense 划分 DMZ/内网/外网安全域并配 ACL；Web 侧部署 ModSecurity 结合 OWASP 核心规则集；搭建 ELK 日志采集与告警；内网 DVWA 靶场验证检测响应闭环
内网渗透项目：独立完成三层网络域渗透，从外网漏洞利用到内网横向移动、域控权限掌控，实践黄金票据做权限维持
深信服 SCSA-Pre、软考网络工程师、华为云原生 HCCDA
2025 ISCC 国家级三等奖；2026 御网杯省级一等奖；国家励志奖学金`;

const RECORDS = [
  { date: '11/30 18:26', company: '粤信安服', position: '网络安全工程师', total: 78,
    dims: [{ name: '岗位匹配', score: 85 }, { name: '技术深度', score: 75 }, { name: '表达结构', score: 78 }, { name: '动机稳定性', score: 74 }], report: '' },
  { date: '11/30 17:40', company: '南方银行科技', position: '网络安全工程师', total: 85,
    dims: [{ name: '岗位匹配', score: 90 }, { name: '技术深度', score: 82 }, { name: '表达结构', score: 86 }, { name: '动机稳定性', score: 82 }], report: '' },
  { date: '11/29 20:15', company: '云栖科技', position: '渗透测试工程师', total: 72,
    dims: [{ name: '岗位匹配', score: 78 }, { name: '技术深度', score: 70 }, { name: '表达结构', score: 72 }, { name: '动机稳定性', score: 68 }], report: '' },
  { date: '11/29 19:02', company: '智造工控', position: '安全运维工程师', total: 65,
    dims: [{ name: '岗位匹配', score: 70 }, { name: '技术深度', score: 62 }, { name: '表达结构', score: 66 }, { name: '动机稳定性', score: 62 }], report: '' }
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    locale: 'zh-CN'
  });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.log('  [页面错误]', m.text()); });

  const shot = async (name, opts) => {
    await page.screenshot({ path: path.join(OUT, name), ...(opts || {}) });
    console.log('  ✓', name);
  };

  // 1 首页（空状态）
  console.log('1. 首页空状态');
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1800);
  await shot('01-home-empty.png');

  // 2 首页（有战绩）
  console.log('2. 首页战绩面板');
  await page.evaluate((recs) => {
    localStorage.setItem('ai-interview-records-v1', JSON.stringify(recs));
  }, RECORDS);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1800);
  await shot('02-home-stats.png');

  // 3 简历分析 → 岗位卡片
  console.log('3. 岗位匹配（调模型，约 10s）');
  await page.click('#rz-toggle');
  await page.waitForTimeout(400);
  await page.fill('#resume-text', SAMPLE);
  await page.click('#rz-analyze');
  await page.waitForFunction(() => {
    const g = document.querySelector('#company-grid');
    return g && !g.hidden && g.children.length > 0;
  }, { timeout: 60000 }).catch(() => console.log('  ! 岗位卡片未出现'));
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    document.querySelector('#career-grid').scrollIntoView({ block: 'center' });
  });
  await page.waitForTimeout(600);
  await shot('03-positions.png');

  // 4 选岗位+公司 → 设备检查
  console.log('4. 设备检查页');
  await page.click('#career-grid .career');
  await page.waitForTimeout(300);
  await page.click('#company-grid .career');
  await page.waitForTimeout(300);
  await page.click('#btn-start');
  await page.waitForTimeout(2500);
  await shot('04-device.png');

  // 5 进入面试
  console.log('5. 面试对话（调模型，约 12s）');
  await page.click('#btn-device-skip').catch(() => {});
  await page.waitForTimeout(300);
  await page.click('#btn-device-start');
  await page.waitForFunction(() => {
    const c = document.querySelectorAll('#chat-log .msg').length;
    return c >= 2;
  }, { timeout: 60000 }).catch(() => console.log('  ! 首题未出现'));
  await page.waitForTimeout(1500);
  await shot('05-interview.png');

  // 6 报告页（demo 数据）
  console.log('6. 报告页');
  await page.goto(BASE + '?demo=1', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  await shot('06-report-top.png');

  // 6b 逐题脑图（展开第一条）
  const node = page.locator('.mind-node').first();
  if (await node.count()) {
    await node.click();
    await page.waitForTimeout(500);
  }
  const mindEl = page.locator('#qa-list');
  if (await mindEl.count()) {
    await mindEl.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await mindEl.screenshot({ path: path.join(OUT, '07-report-mind.png') });
    console.log('  ✓ 07-report-mind.png');
  }

  // 6c 学习建议 + 待补
  const advEl = page.locator('#advice-list');
  if (await advEl.count()) {
    await advEl.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await advEl.screenshot({ path: path.join(OUT, '08-report-advice.png') });
    console.log('  ✓ 08-report-advice.png');
  }

  // 7 历史记录对比（有记录后的报告页）
  console.log('7. 历史对比');
  await page.evaluate((recs) => {
    localStorage.setItem('ai-interview-records-v1', JSON.stringify(recs));
  }, RECORDS);
  await page.goto(BASE + '?demo=1', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  const hp = page.locator('#history-panel');
  if (await hp.count()) {
    await hp.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await hp.screenshot({ path: path.join(OUT, '09-history-compare.png') });
    console.log('  ✓ 09-history-compare.png');
  }

  // 8 手机版
  console.log('8. 手机版');
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const mp = await m.newPage();
  await mp.goto(BASE, { waitUntil: 'networkidle' });
  await mp.waitForTimeout(1800);
  await mp.screenshot({ path: path.join(OUT, '10-mobile-home.png') });
  console.log('  ✓ 10-mobile-home.png');

  await browser.close();
  console.log('\n完成，输出目录：' + OUT);
})();

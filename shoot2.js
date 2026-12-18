/* 补充截图：功能细节、记录弹窗、手机端 */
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
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'zh-CN' });
  const page = await ctx.newPage();

  // 11 简历上传区展开特写
  console.log('11. 简历上传区');
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  await page.click('#rz-toggle');
  await page.waitForTimeout(500);
  const rz = page.locator('#resume-zone');
  await rz.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await rz.screenshot({ path: path.join(OUT, '11-resume-zone.png') });
  console.log('  ✓ 11');

  // 12 岗位卡片特写（单个卡片放大）
  console.log('12. 岗位卡片特写');
  await page.fill('#resume-text', SAMPLE);
  await page.click('#rz-analyze');
  await page.waitForFunction(() => {
    const g = document.querySelector('#company-grid');
    return g && !g.hidden && g.children.length > 0;
  }, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(1000);
  const card = page.locator('#career-grid .career').first();
  if (await card.count()) {
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await card.screenshot({ path: path.join(OUT, '12-position-card.png') });
    console.log('  ✓ 12');
  }
  // 13 公司卡片特写
  const co = page.locator('#company-grid .career').nth(2);
  if (await co.count()) {
    await co.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await co.screenshot({ path: path.join(OUT, '13-company-card.png') });
    console.log('  ✓ 13');
  }

  // 14 面试页左栏特写
  console.log('14. 面试页左栏');
  await page.click('#career-grid .career');
  await page.waitForTimeout(200);
  await page.click('#company-grid .career');
  await page.waitForTimeout(200);
  await page.click('#btn-start');
  await page.waitForTimeout(2200);
  await page.click('#btn-device-skip').catch(() => {});
  await page.waitForTimeout(200);
  await page.click('#btn-device-start');
  await page.waitForFunction(() => document.querySelectorAll('#chat-log .msg').length >= 2, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(1200);
  const side = page.locator('.iv-side');
  if (await side.count()) {
    await side.screenshot({ path: path.join(OUT, '14-interview-side.png') });
    console.log('  ✓ 14');
  }

  // 15 记录弹窗
  console.log('15. 面试记录弹窗');
  await page.evaluate((recs) => localStorage.setItem('ai-interview-records-v1', JSON.stringify(recs)), RECORDS);
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  const hb = page.locator('.hist-btn');
  if (await hb.count()) {
    await hb.click();
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, '15-history-modal.png') });
    console.log('  ✓ 15');
  }

  // 16 报告页底部（按钮 + 备注）
  console.log('16. 报告页底部');
  await page.goto(BASE + '?demo=1', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2200);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, '16-report-bottom.png') });
  console.log('  ✓ 16');

  // 17 手机端报告
  console.log('17. 手机端报告');
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const mp = await m.newPage();
  await mp.goto(BASE + '?demo=1', { waitUntil: 'networkidle' });
  await mp.waitForTimeout(2200);
  await mp.screenshot({ path: path.join(OUT, '17-mobile-report.png') });
  console.log('  ✓ 17');

  // 18 手机端面试
  console.log('18. 手机端首页战绩');
  await mp.goto(BASE, { waitUntil: 'networkidle' });
  await mp.evaluate((recs) => localStorage.setItem('ai-interview-records-v1', JSON.stringify(recs)), RECORDS);
  await mp.reload({ waitUntil: 'networkidle' });
  await mp.waitForTimeout(1800);
  await mp.evaluate(() => window.scrollTo(0, 0));
  await mp.screenshot({ path: path.join(OUT, '18-mobile-hero.png') });
  console.log('  ✓ 18');

  await browser.close();
  console.log('\n补充截图完成');
})();

/* ============================================================
 * resume-sec.js — 求职意向定向匹配补丁
 *
 * 解决的问题：原 scoreCareers() 只看技能关键词，完全不读简历里的
 * 「求职岗位 / 应聘岗位 / 意向岗位」字段。一份网安简历即使明写
 * 「求职岗位：网络安全工程师」，也可能被判给别的岗位。
 *
 * 做法：不修改 resume.js 一个字节，在 window.Resume 上做一层包装，
 * 先跑原 analyze()，再按求职意向给对应岗位加权并重排。
 * 意向抽取失败时静默返回原结果，不影响主流程。
 * ============================================================ */

(function () {
  'use strict';

  if (!window.Resume || typeof window.Resume.analyze !== 'function') return;

  const origAnalyze = window.Resume.analyze;

  // 求职意向字段：兼容中英文冒号、常见别名
  const INTENT_RE = /(?:求职岗位|应聘岗位|意向岗位|求职意向|目标岗位|期望职位|应聘职位|求职方向)\s*[:：]?\s*([^\n\r，,。;；|]{2,24})/;
  // 同一行里常把邮箱、手机号粘在岗位名后面，先剥掉
  const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const PHONE_RE = /1[3-9]\d{9}/g;

  const INTENT_BONUS = 30; // 意向命中的加权分

  window.Resume.analyze = function (text) {
    const result = origAnalyze.apply(this, arguments);
    try {
      // 关键：先在整段文本上剥掉邮箱和手机号，再抽意向。
      // 若先抽意向再清洗，正则会按字符上限把邮箱前半截一起吃掉，
      // 且截断后的邮箱不再匹配完整邮箱规则，导致「网络安全工程师lxl1124mc@gmail.c」这种脏值。
      const cleaned = String(text || '').replace(EMAIL_RE, ' ').replace(PHONE_RE, ' ');
      const m = INTENT_RE.exec(cleaned);
      if (!m || !result || !Array.isArray(result.matches)) return result;

      const intent = m[1]
        .replace(/^[\s:：·、,，.。]+|[\s:：·、,，.。]+$/g, '')
        .replace(/\s+/g, '')
        .trim();

      if (intent.length < 2 || intent.indexOf('@') >= 0) return result;

      let touched = false;
      result.matches.forEach(function (x) {
        const name = String(x.name || '');
        if (!name) return;
        // 双向包含：意向写全称、岗位写简称都能命中
        if (intent.indexOf(name) >= 0 || name.indexOf(intent) >= 0) {
          x.score = Math.min(98, x.score + INTENT_BONUS);
          x.intentHit = true;
          if (Array.isArray(x.hit)) {
            x.hit = [{ label: '求职意向：' + intent, w: 5 }].concat(x.hit);
          }
          touched = true;
        }
      });

      if (touched) {
        result.matches.sort(function (a, b) { return b.score - a.score; });
        result.intent = intent;
      }
    } catch (e) {
      // 意向加权属于增强项，任何异常都不能影响原型主流程
    }
    return result;
  };
})();

/* ============================================================
 * resume.js — 简历解析 / 岗位匹配 / 动态题库装配
 *
 * 全部在浏览器本地完成，文件不上传、不落盘。
 * docx 解析：手写最小 ZIP 解析器 + 原生 DecompressionStream('deflate-raw')，
 *           不依赖 JSZip 等任何第三方库。
 * ============================================================ */
(function () {
  'use strict';

  const DS = window.DecompressionStream || null;

  /* 资源路径解析。
     预览面板里页面可能以 about:srcdoc / blob: 之类加载，此时 location.href
     不是可解析的绝对地址，new URL() 会直接抛 Invalid URL，表现为顶部弹一条
     红色错误、PDF 解析整个不可用。这里先挑可用的 base，全部失败就退回相对路径。 */
  function assetUrl(rel) {
    const bases = [document.baseURI, location.href];
    for (const b of bases) {
      if (!b || !/^(https?|file):/i.test(b)) continue;
      try { return new URL(rel, b).href; } catch (e) { /* 试下一个 */ }
    }
    return rel;
  }

  /* ============================================================
   * PDF 解析（pdf.js 本地化，按需懒加载，不占首屏）
   * 难点不在调库，而在把 textContent 的碎片按坐标还原成正确的行，
   * 否则整页文字会粘成一坨，后续匹配全废。
   * ============================================================ */
  let pdfLibPromise = null;

  function loadPdfLib() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (pdfLibPromise) return pdfLibPromise;
    pdfLibPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = assetUrl('assets/pdf.min.js');
      s.async = true;
      s.onload = () => window.pdfjsLib
        ? resolve(window.pdfjsLib)
        : reject(new Error('PDF 组件加载异常，请刷新页面重试'));
      s.onerror = () => reject(new Error('PDF 解析组件加载失败，请检查网络后重试'));
      document.head.appendChild(s);
    });
    return pdfLibPromise;
  }

  /** 按 y 坐标聚合行，行内按 x 排序，只在必要处补空格 */
  function buildPageText(items) {
    const TOL = 3.2;
    const lines = [];
    for (const it of items) {
      const s = it.str;
      if (!s) continue;
      const y = it.transform[5];
      const x = it.transform[4];
      let line = null;
      for (let i = lines.length - 1; i >= 0; i--) {
        if (Math.abs(lines[i].y - y) <= TOL) { line = lines[i]; break; }
      }
      if (!line) { line = { y, parts: [] }; lines.push(line); }
      line.parts.push({ x, w: it.width || 0, str: s });
    }
    lines.sort((a, b) => b.y - a.y);

    return lines.map(l => {
      l.parts.sort((a, b) => a.x - b.x);
      let out = '';
      let end = null;
      for (const p of l.parts) {
        if (end !== null) {
          const gap = p.x - end;
          // 只在「英文/数字 接 英文/数字」且间距明显时补空格：
          // 中文之间补空格会破坏后续关键词匹配，宁可不要
          if (gap > 1.5 && /[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(p.str)) out += ' ';
        }
        out += p.str;
        end = p.x + (p.w || 0);
      }
      return out.replace(/\s+$/, '');
    }).join('\n');
  }

  function cleanPdfText(s) {
    return s
      .replace(/\u00a0/g, ' ')
      // 注意：这里只能用水平空白 [ \t]，绝不能用 \s——\s 会吃掉换行，
      // 导致上下两行被首尾粘成一行（中文行尤其明显）
      .replace(/([\u4e00-\u9fa5])[ \t]+(?=[\u4e00-\u9fa5])/g, '$1')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/^[ \t]*\d{1,3}[ \t]*$/gm, '')   // 纯页码行
      .trim();
  }

  async function parsePdf(ab) {
    const lib = await loadPdfLib();
    lib.GlobalWorkerOptions.workerSrc = assetUrl('assets/pdf.worker.min.js');

    let doc;
    try {
      doc = await lib.getDocument({
        data: new Uint8Array(ab),
        useSystemFonts: true,
        isEvalSupported: false
      }).promise;
    } catch (e) {
      const n = (e && e.name) || '';
      if (n === 'PasswordException') throw new Error('这份 PDF 有密码保护，请先解除密码再上传');
      if (n === 'InvalidPDFException') throw new Error('这个文件不是有效的 PDF，可能已损坏');
      throw new Error('PDF 打开失败：' + ((e && e.message) || '未知错误'));
    }

    const pages = [];
    let chars = 0;
    try {
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const tc = await page.getTextContent();
        const t = buildPageText(tc.items);
        pages.push(t);
        chars += t.replace(/\s/g, '').length;
        page.cleanup();
        if (chars > 60000) break;   // 简历不会这么长，防超大文件卡死
      }
    } finally {
      try { await doc.destroy(); } catch (_) {}
    }

    const text = cleanPdfText(pages.join('\n\n'));
    if (text.replace(/\s/g, '').length < 20) {
      throw new Error('这份 PDF 没有文字层（很可能是扫描件或图片导出），无法提取。请换一份文字版 PDF，或直接把内容粘贴到下方');
    }
    return text;
  }

  /* ---------- 文本工具 ---------- */
  const unique = arr => [...new Set(arr.filter(Boolean))];

  function decodeEntities(s) {
    return s
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&');
  }

  /* UTF-8 优先，出现大量替换字符则回退 GB18030（中文 txt 常见） */
  function decodeSmart(ab) {
    const u8 = new Uint8Array(ab);
    let s = '';
    try { s = new TextDecoder('utf-8', { fatal: false }).decode(u8); } catch (_) { s = ''; }
    const bad = (s.match(/\uFFFD/g) || []).length;
    if (bad > s.length * 0.002) {
      try { const g = new TextDecoder('gb18030').decode(u8); if (g) return g; } catch (_) {}
    }
    return s;
  }

  /* ---------- 最小 ZIP 解析：取出 word/document.xml ---------- */
  async function readZipEntry(u8, want) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const EOCD = 0x06054b50, CDH = 0x02014b50, LFH = 0x04034b50;

    // 1) 从尾部反向找 EOCD（ZIP 尾部最多 64KB 注释）
    let eocd = -1;
    const floor = Math.max(0, u8.length - 66000);
    for (let i = u8.length - 22; i >= floor; i--) {
      if (dv.getUint32(i, true) === EOCD) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('文档结构异常，可能不是有效的 .docx');

    const cdCount = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);

    // 2) 遍历中央目录找到目标文件
    let target = null;
    for (let n = 0; n < cdCount; n++) {
      if (off + 46 > u8.length) break;
      if (dv.getUint32(off, true) !== CDH) break;
      const method = dv.getUint16(off + 10, true);
      const compSize = dv.getUint32(off + 20, true);
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const cmtLen = dv.getUint16(off + 32, true);
      const localOff = dv.getUint32(off + 42, true);
      const fname = new TextDecoder('utf-8').decode(u8.subarray(off + 46, off + 46 + nameLen));
      if (fname === want) { target = { method, compSize, localOff }; break; }
      off += 46 + nameLen + extraLen + cmtLen;
    }
    if (!target) throw new Error('文档里找不到正文，可能是损坏或加密的 .docx');

    // 3) 经 local header 定位真实数据起点
    const lf = target.localOff;
    if (lf + 30 > u8.length || dv.getUint32(lf, true) !== LFH) throw new Error('文档结构损坏');
    const lNameLen = dv.getUint16(lf + 26, true);
    const lExtraLen = dv.getUint16(lf + 28, true);
    const dataOff = lf + 30 + lNameLen + lExtraLen;
    const slice = u8.subarray(dataOff, dataOff + target.compSize);

    if (target.method === 0) return new TextDecoder('utf-8').decode(slice);
    if (target.method === 8) {
      if (!DS) throw new Error('当前浏览器不支持解压 .docx，请改用 .txt 或直接粘贴');
      const stream = new Blob([slice]).stream().pipeThrough(new DS('deflate-raw'));
      return await new Response(stream).text();
    }
    throw new Error('不支持的压缩方式');
  }

  /* docx XML → 纯文本 */
  function xmlToText(xml) {
    let s = xml
      .replace(/<w:tab[^>]*\/>/g, '\t')
      .replace(/<w:br[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/w:tc>/g, ' | ');
    s = s.replace(/<[^>]*>/g, '');
    return decodeEntities(s).replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ');
  }

  /* ---------- 入口：把文件变成文本 ---------- */
  async function parseFile(file) {
    const name = (file.name || '').toLowerCase();
    const ab = await file.arrayBuffer();

    // docx / pptx 等 Office 压缩包
    const magic = new Uint8Array(ab.slice(0, 4));
    if (magic[0] === 0x50 && magic[1] === 0x4b) {
      const xml = await readZipEntry(new Uint8Array(ab), 'word/document.xml');
      return xmlToText(xml);
    }
    // PDF：交给 pdf.js（按需加载）
    if (name.endsWith('.pdf') || (magic[0] === 0x25 && magic[1] === 0x50)) {
      return await parsePdf(ab);
    }
    return decodeSmart(ab);
  }

  /* ---------- 实体抽取 ---------- */
  function matchAll(text, re) {
    const out = [];
    let m;
    const r = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    while ((m = r.exec(text)) !== null) {
      out.push(m);
      if (m.index === r.lastIndex) r.lastIndex++;
    }
    return out;
  }

  /* 简历里项目/公司名前面的动词要剥掉，否则「负责后台管理」会被当成项目名 */
  const STOP_HEAD = ['负责', '完成', '参与', '开发', '实现', '搭建', '使用', '优化', '基于',
    '主导', '协助', '维护', '配合', '编写', '设计', '熟悉', '掌握', '了解', '包括',
    '通过', '采用', '主要', '依次', '先后', '独立'];

  function trimEntity(s) {
    let x = (s || '').trim();
    let changed = true;
    while (changed) {
      changed = false;
      for (const v of STOP_HEAD) {
        if (x.startsWith(v) && x.length > v.length + 1) {
          x = x.slice(v.length).trim();
          changed = true;
        }
      }
    }
    return x.replace(/^[\s\-—·、，,：:（(【]*([0-9①②③④⑤⑥⑦⑧⑨⑩]\s*[、.．]?)?/, '').trim();
  }

  /* 优先从「项目经历」所在的段落里取名字，比全文撒网准得多 */
  function pickZone(text, markers) {
    const lines = text.split(/\n+/);
    for (let i = 0; i < lines.length; i++) {
      if (markers.some(m => lines[i].includes(m))) {
        return lines.slice(i, i + 10).join(' ');
      }
    }
    return '';
  }

  function extractEntities(text) {
    const t = text.replace(/\s+/g, ' ');
    const lines = text;

    const projectRe = /([一-龥A-Za-z0-9·\-]{2,14})(?:项目|系统|平台|小程序|中台|后台|看板|官方网站|官网)(?!\s*需求)/g;
    const zone = pickZone(lines, ['项目经历', '项目经验', '实战经验', '作品集', '在校经历']);
    const fromZone = zone ? matchAll(zone.replace(/\s+/g, ' '), projectRe).map(m => (m[1] || '').trim()) : [];
    const fromAll = matchAll(t, projectRe).map(m => (m[1] || '').trim());
    const projects = unique([...fromZone, ...fromAll].map(trimEntity))
      .filter(s => s.length >= 2 && s.length <= 12)
      .filter(s => !/^(的|了|和|与|及|或|个|项|等|在)$/.test(s))
      .slice(0, 6);

    const companyRe = /([一-龥A-Za-z]{2,12})(?:股份有限公司|有限公司|科技公司|公司|科技|集团)/g;
    const companies = unique(matchAll(t, companyRe).map(m => trimEntity((m[1] || '').trim())))
      .map(s => s.replace(/(有限|股份)+$/, '').trim())
      .filter(s => s.length >= 2)
      .slice(0, 5);

    const eduMap = { 博士: 5, 硕士: 4, 研究生: 4, 本科: 3, 学士: 3, 专科: 2, 大专: 2 };
    let edu = 0, eduText = '';
    for (const k of Object.keys(eduMap)) {
      if (t.includes(k)) {
        if (eduMap[k] > edu) { edu = eduMap[k]; eduText = k; }
      }
    }

    // 工作经历跨度：2021-2024 / 2021.3-至今
    let years = 0;
    const spanRe = /(19|20)\d{2}\s*[.\-/年]?\s*[-–—~至到]\s*((19|20)\d{2}|今|现在|至今)/g;
    const spans = matchAll(t, spanRe);
    spans.forEach(m => {
      const a = parseInt(m[0].slice(0, 4), 10);
      let bTxt = m[0].match(/((19|20)\d{2})|(今|现在|至今)/g);
      const last = bTxt ? bTxt[bTxt.length - 1] : '';
      const b = /^\d{4}$/.test(last) ? parseInt(last, 10) : new Date().getFullYear();
      if (!isNaN(a) && !isNaN(b) && b >= a) years = Math.max(years, b - a);
    });

    return { projects: projects.slice(0, 6), companies: companies.slice(0, 5), edu, eduText, years };
  }

  /* ---------- 岗位匹配打分 ---------- */
  function dedupeByLabel(list) {
    const map = new Map();
    list.forEach(x => {
      if (!x.label) return;
      const cur = map.get(x.label);
      if (!cur || x.w > cur.w) map.set(x.label, x);
    });
    return [...map.values()].sort((a, b) => b.w - a.w);
  }

  function scoreCareers(text) {
    const low = (text || '').toLowerCase();
    return CAREERS.map(c => {
      const dict = SKILLS[c.id] || [];
      let hitW = 0, totalW = 0;
      const hit = [], miss = [];
      dict.forEach(s => {
        if (!s.k) return;
        totalW += s.w;
        if (low.includes(s.k)) { hitW += s.w; hit.push({ label: s.label, w: s.w }); }
        else miss.push({ label: s.label, w: s.w });
      });
      // 覆盖 40% 权重即视为满分；上限 98，预留「还有进步空间」的余量
      const score = totalW ? Math.max(0, Math.min(98, Math.round((hitW / (totalW * 0.4)) * 100))) : 0;
      return {
        id: c.id, name: c.name, emoji: c.emoji, score,
        hit: dedupeByLabel(hit),
        miss: dedupeByLabel(miss)
      };
    }).sort((a, b) => b.score - a.score);
  }

  /* ---------- 综合分析 ---------- */
  function analyze(text) {
    const clean = (text || '').replace(/\r\n?/g, '\n').trim();
    if (clean.length < 40) throw new Error('这份简历看起来太短了（不足 40 字），请换一份或粘贴更多内容');

    const matches = scoreCareers(clean);
    const entities = extractEntities(clean);
    const best = matches[0];
    const topForBest = best ? best.id : null;

    return {
      text: clean,
      length: clean.length,
      matches,
      entities,
      suggested: topForBest
    };
  }

  /* ---------- 动态题库装配 ---------- */
  /**
   * 把简历衍生题插进基础题库，并改写自我介绍题。
   * 返回的每条都带 kind / kw / ref / cue，评分引擎无需区分来源。
   */
  function buildRounds(career, analysis) {
    const base = career.rounds.map(r => ({ ...r }));
    if (!analysis || !analysis.matches || !analysis.matches.length) {
      return { rounds: base, added: [], rewritten: false };
    }

    const bestLAN = analysis.matches.find(m => m.id === career.id) || analysis.matches[0];
    const ents = analysis.entities || { projects: [], companies: [] };
    const tpl = RESUME_TPL;
    const added = [];
    const derived = [];

    // 1) 项目深挖（优先级最高）
    if (ents.projects.length) {
      const techs = bestLAN.hit.slice(0, 2).map(h => h.label).join('、');
      const t = tpl.project;
      derived.push({
        kind: 'resume-project',
        q: t.make(ents.projects[0], techs),
        cue: t.hint,
        kw: t.kw,
        ref: t.ref,
        fromResume: true
      });
      added.push('根据简历里的「' + ents.projects[0] + '」加了一道项目深挖题');
    }

    // 2) 技能验证
    if (bestLAN.hit.length) {
      const t = tpl.tech;
      const tech = bestLAN.hit[0].label;
      derived.push({
        kind: 'resume-tech',
        q: t.make(tech),
        cue: t.hint,
        kw: t.kw,
        ref: t.ref,
        fromResume: true
      });
      added.push('针对你写到的「' + tech + '」加了一道实操验证题');
    }

    // 3) 短板追问（岗位要求但简历没体现）
    const bigMiss = bestLAN.miss.filter(m => m.w >= 4).slice(0, 2).map(m => m.label);
    if (bigMiss.length) {
      const t = tpl.gap;
      derived.push({
        kind: 'resume-gap',
        q: t.make(bigMiss.join('、')),
        cue: t.hint,
        kw: t.kw,
        ref: t.ref,
        fromResume: true
      });
      added.push('简历里没看到「' + bigMiss.join('、') + '」，专门加了一道题问你的补齐思路');
    } else if (ents.companies.length) {
      const t = tpl.company;
      derived.push({
        kind: 'resume-company',
        q: t.make(ents.companies[0]),
        cue: t.hint,
        kw: t.kw,
        ref: t.ref,
        fromResume: true
      });
      added.push('针对你在「' + ents.companies[0] + '」的经历加了一道题');
    }

    // 4) 跨专业转型：次匹配岗位明显更强时用上
    const runUp = analysis.matches.find(m => m.id !== career.id);
    if (bestLAN.score < 45 && runUp && runUp.score >= 55) {
      const t = tpl.switch;
      derived.push({
        kind: 'resume-switch',
        q: t.make(runUp.name, career.name),
        cue: t.hint,
        kw: t.kw,
        ref: t.ref,
        fromResume: true
      });
      added.push('你的背景更接近' + runUp.name + '，加了一道转岗动机题');
    }

    if (!derived.length) return { rounds: base, added, rewritten: false };

    // 改写自我介绍：把简历里最亮的一段塞进去
    const introIdx = base.findIndex(r => r.kind === 'intro');
    let rewritten = false;
    if (introIdx >= 0) {
      const highlight = ents.projects[0]
        ? '「' + ents.projects[0] + '」'
        : (bestLAN.hit.length ? bestLAN.hit[0].label : '');
      if (highlight) {
        base[introIdx].q = `我先看过你的简历了，里面有${highlight}这段经历。\n先用一分钟介绍下自己，讲完我们再从这段经历聊起。`;
        base[introIdx].personalized = true;
        rewritten = true;
        added.push('自我介绍题改成了「从你的简历聊起」');
      }
    }

    // 插入位置：第 1 题（自我介绍）之后放项目题，中间放技能题，倒数第 2 题前放短板题
    const insertAt = [];
    derived.forEach((d, i) => {
      if (i === 0) insertAt.push(1);
      else if (i === derived.length - 1 && base.length > 3) insertAt.push(Math.max(2, base.length - 2));
      else insertAt.push(Math.min(base.length, 2 + i));
    });

    const rounds = [];
    base.forEach((r, i) => {
      rounds.push(r);
      insertAt.forEach((pos, di) => { if (pos === i + 1) rounds.push(derived[di]); });
    });
    // 若某道题的插入位置被跳过（如题库过短），补到末尾
    derived.forEach((d, di) => { if (!rounds.includes(d)) rounds.push(d); });

    return { rounds, added, rewritten };
  }

  window.Resume = { parseFile, analyze, buildRounds, scoreCareers, extractEntities };
  console.log('%c简历分析模块就绪（本地解析 · 不上传）', 'color:#22d3ee;font-weight:600');
})();

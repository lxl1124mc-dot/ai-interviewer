/* ============================================================
 * app.js — 智能面试官 · 应用逻辑
 *
 * 结构：
 *   1) 状态与工具
 *   2) 首页：职业方向选择
 *   3) 设备检查：摄像头 / 麦克风 / 能力探测
 *   4) 面试引擎：出题 → 作答 → 追问 → 评分
 *   5) 报告生成
 *   6) 异常与降级
 *
 * 评分引擎说明（Engine）：
 *   本期使用本地规则引擎（关键词覆盖 + 表达结构 + 完整度），
 *   好处是零配置、断网可用、演示不依赖 API Key。
 *   若需接入真实大模型，只需替换 Engine.score() 与 Engine.followUp()
 *   两个方法，其余流程不变。
 * ============================================================ */

(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const HAS_TTS = 'speechSynthesis' in window;
  const HAS_GUM = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

  const state = {
    career: null,
    qi: 0,
    analysis: null,      // 简历分析结果
    personalized: true,  // 是否用简历定制题目
    resumeNotes: [],     // 定制了哪些地方，报告里要说明
    rounds: [],
    records: [],       // 每题记录
    followed: [],      // 是否已追问过
    busy: false,       // 面试官正在输出
    started: false,
    finished: false,
    t0: 0,
    timerId: null,
    qStart: 0,
    stream: null,
    audioCtx: null,
    rafId: null,
    recog: null,
    listening: false,
    micOK: false,
    camOK: false
  };

  /* ==========================================================
   * 1) 通用工具
   * ========================================================== */
  let toastTimer = null;
  function toast(msg, ms = 2000) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }

  function confirmBox(title, body, okText = '确定') {
    return new Promise(resolve => {
      const mask = $('#modal');
      $('#modal-title').textContent = title;
      $('#modal-body').textContent = body;
      $('#modal-ok').textContent = okText;
      mask.hidden = false;
      const done = v => {
        mask.hidden = true;
        $('#modal-ok').onclick = null;
        $('#modal-cancel').onclick = null;
        resolve(v);
      };
      $('#modal-ok').onclick = () => done(true);
      $('#modal-cancel').onclick = () => done(false);
    });
  }

  function go(name) {
    $$('.screen').forEach(s => s.classList.remove('is-active'));
    const el = $('#screen-' + name);
    if (el) el.classList.add('is-active');
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  const fmtTime = s => {
    const m = String(Math.floor(s / 60)).padStart(2, '0');
    const x = String(s % 60).padStart(2, '0');
    return `${m}:${x}`;
  };

  /* 状态灯：ok / warn / bad */
  function setNavState(text, kind) {
    $('#nav-status').textContent = text;
    $('#nav-dot').className = 'dot' + (kind ? ' is-' + kind : '');
  }

  /* ==========================================================
   * 2) 首页：职业方向选择
   * ========================================================== */
  function renderCareers() {
    const grid = $('#career-grid');
    grid.innerHTML = '';
    CAREERS.forEach(c => {
      const btn = document.createElement('button');
      btn.className = 'career';
      btn.style.setProperty('--c', c.accent);
      btn.dataset.id = c.id;
      btn.innerHTML = `
        <div class="career-top">
          <div class="career-emoji">${c.emoji}</div>
          <span class="career-lv">${c.level}</span>
        </div>
        <div class="career-name">${c.name}</div>
        <div class="career-desc">${c.desc}</div>
        <div class="career-tags">${c.tags.map(t => `<span class="tag">${t}</span>`).join('')}</div>
        <div class="career-check">✓</div>`;
      btn.addEventListener('click', () => selectCareer(c.id));
      grid.appendChild(btn);
    });
  }

  function selectCareer(id) {
    const c = CAREERS.find(x => x.id === id);
    if (!c) return;
    state.career = c;
    $$('.career').forEach(el => el.classList.toggle('is-sel', el.dataset.id === id));

    // 若已上传简历，面试题目会随之变化，这里预先算出来告诉用户
    let n = c.rounds.length;
    let fromResume = 0;
    if (state.personalized && state.analysis && window.Resume) {
      try {
        const b = Resume.buildRounds(c, state.analysis);
        n = b.rounds.length;
        fromResume = b.rounds.filter(r => r.fromResume).length;
      } catch (_) { /* 定制失败就用原题库 */ }
    }

    $('#sel-name').textContent = fromResume
      ? `${c.name} · ${n} 题（其中 ${fromResume} 题来自你的简历）`
      : `${c.name} · ${n} 题`;
    $('#btn-start').disabled = false;
    toast(fromResume ? `已选择：${c.name}（题目已按简历定制）` : `已选择：${c.name}`);
  }

  $('#btn-start').addEventListener('click', () => {
    if (!state.career) return;
    go('device');
    checkDevices();
  });

  $('[data-nav-home]').addEventListener('click', e => {
    e.preventDefault();
    if (state.started && !state.finished) {
      confirmBox('面试还在进行中', '返回首页会结束本次面试，已作答的内容不会保存。', '结束并返回')
        .then(ok => { if (ok) { endInterview(true); go('home'); } });
      return;
    }
    stopTracks();
    go('home');
  });

  $$('[data-go]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.go === 'home') { stopTracks(); go('home'); }
  }));

  /* ==========================================================
   * 2b) 简历：上传 → 解析 → 岗位匹配 → 题目定制
   * 全流程在浏览器本地完成，文件不上传
   * ========================================================== */
  const HAS_RESUME = !!(window.Resume && window.SKILLS);

  const SAMPLE_RESUME = `李溪林 · 前端开发工程师
电话 138-0000-0000 | 邮箱 example@example.com

【教育背景】
2022-2026  广东东软学院  本科  计算机科学与技术

【工作经历】
2024-2025  广州某某科技有限公司  前端开发实习生
- 负责后台管理系统的前端开发，使用 React 和 TypeScript
- 做过性能优化，包括懒加载、CDN 缓存与首屏加载
- 使用 ECharts 完成数据可视化看板

【项目经历】
校园二手交易平台（Vue3 + Vite + Node.js）
- 负责前端页面开发与接口联调
- 实现响应式布局与组件化封装

【技能清单】
JavaScript / TypeScript / React / Vue / HTML / CSS / Webpack / Git

【自我评价】
热爱前端技术，有良好的沟通能力和团队协作精神。`;

  const drop = $('#drop');
  const fileInput = $('#file-input');
  const resumeBox = $('#resume-text');

  // 展开 / 收起
  $('#rz-toggle').addEventListener('click', () => {
    const body = $('#rz-body');
    const open = body.hidden;
    body.hidden = !open;
    $('#rz-toggle').setAttribute('aria-expanded', String(open));
    $('.rz-plus').textContent = open ? '－' : '＋';
    $('#rz-label').textContent = open ? '收起' : '添加简历';
    if (open) setTimeout(() => drop.focus(), 60);
  });

  if (!HAS_RESUME) {
    $('#rz-toggle').disabled = true;
    $('#rz-toggle').style.opacity = '.5';
  }

  // 点击与拖拽选择文件
  drop.addEventListener('click', () => fileInput.click());
  drop.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => {
    e.preventDefault(); e.stopPropagation(); drop.classList.add('is-over');
  }));
  ['dragleave', 'dragend'].forEach(ev => drop.addEventListener(ev, e => {
    e.preventDefault(); drop.classList.remove('is-over');
  }));
  drop.addEventListener('drop', e => {
    e.preventDefault();
    e.stopPropagation();
    drop.classList.remove('is-over');
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handleFile(f);
  });
  fileInput.addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    if (f) handleFile(f);
    fileInput.value = '';
  });

  // 阻止整页被浏览器接管文件
  ['dragover', 'drop'].forEach(ev => window.addEventListener(ev, e => {
    if (!drop.contains(e.target)) e.preventDefault();
  }));

  async function handleFile(file) {
    if (!HAS_RESUME) { toast('简历模块未加载'); return; }
    const kb = Math.max(1, Math.round(file.size / 1024));
    const maxMB = 8;
    if (file.size > maxMB * 1024 * 1024) {
      toast(`文件太大（${kb}KB），请控制在 ${maxMB}MB 以内`, 3000);
      return;
    }
    const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
    toast(isPdf
      ? `正在解析 PDF（${kb}KB）…首次使用需加载解析组件，请稍候`
      : `正在解析 ${file.name}（${kb}KB）…`, isPdf ? 4000 : 2200);
    try {
      const text = await Resume.parseFile(file);
      const clean = (text || '').trim();
      if (clean.length < 20) { toast('没读到有效内容，试试直接粘贴文本', 3200); return; }
      resumeBox.value = clean;
      // 解析完把框撑开，让用户能一眼核对识别结果对不对
      resumeBox.style.height = Math.min(340, resumeBox.scrollHeight + 6) + 'px';
      toast(`解析成功，共 ${clean.length} 字`);
      runAnalyze();
    } catch (err) {
      toast(err.message || '解析失败', 3600);
      console.warn('[简历解析]', err);
    }
  }

  $('#rz-sample').addEventListener('click', () => {
    resumeBox.value = SAMPLE_RESUME;
    runAnalyze();
  });
  $('#rz-clear').addEventListener('click', () => {
    resumeBox.value = '';
    $('#rz-result').hidden = true;
    state.analysis = null;
    if (state.career) {
      const n = state.career.rounds.length;
      $('#sel-name').textContent = `${state.career.name} · ${n} 题`;
    }
    setNavState('评分引擎就绪');
    toast('已清除简历，题目恢复为通用题库');
  });
  $('#rz-analyze').addEventListener('click', runAnalyze);

  function runAnalyze() {
    if (!HAS_RESUME) { toast('简历模块未加载'); return; }
    const raw = (resumeBox.value || '').trim();
    if (!raw) { toast('先上传文件，或把简历内容粘贴进去'); return; }
    const btn = $('#rz-analyze');
    btn.disabled = true;
    btn.textContent = '分析中…';
    // 让「分析中」态先渲染出来
    setTimeout(() => {
      try {
        state.analysis = Resume.analyze(raw);
        renderMatch(state.analysis);
        const top = state.analysis.matches[0];
        toast(`分析完成，最匹配：${top.name}（${top.score}）`);
      } catch (err) {
        toast(err.message || '分析失败', 3600);
      } finally {
        btn.disabled = false;
        btn.textContent = '分析并匹配岗位';
      }
    }, 80);
  }

  function renderMatch(an) {
    const box = $('#rz-result');
    const top = an.matches[0];

    const facts = [`识别到 ${top.hit.length} 项相关技能`];
    if (an.entities.years) facts.push(`经历跨度约 ${an.entities.years} 年`);
    if (an.entities.eduText) facts.push(`学历 ${an.entities.eduText}`);
    if (an.entities.projects.length) facts.push(`项目 ${an.entities.projects.length} 个`);

    // 0 分的岗位不展示，避免一屏全是噪音；全部为 0 时退回前三
    const positive = an.matches.filter(x => x.score > 0);
    const shown = (positive.length ? positive : an.matches).slice(0, 4);

    box.innerHTML = `
      <div class="mz-summary">
        <b>匹配度排序</b>
        <span>${facts.join(' · ')}</span>
      </div>
      <div class="match-list">
        ${shown.map((m, i) => `
          <button class="match ${i === 0 ? 'is-top' : ''}" data-career="${m.id}">
            <span class="m-emoji">${m.emoji}</span>
            <div class="m-main">
              <div class="m-name">${escapeHtml(m.name)}<b>${m.score}</b></div>
              <div class="m-bar"><i data-w="${m.score}"></i></div>
              <div class="m-kw"><em>命中</em>${escapeHtml(m.hit.slice(0, 6).map(h => h.label).join('、')) || '—'}</div>
              ${m.miss.length ? `<div class="m-kw miss"><em>待补</em>${escapeHtml(m.miss.slice(0, 4).map(h => h.label).join('、'))}</div>` : ''}
            </div>
            ${i === 0 ? '<span class="m-badge">最匹配</span>' : ''}
          </button>`).join('')}
      </div>
      <label class="switch">
        <input type="checkbox" id="opt-personal" checked>
        <span>用这份简历定制面试题：加入针对你经历的问题，并把自我介绍改成「从你的简历聊起」</span>
      </label>`;
    box.hidden = false;

    requestAnimationFrame(() => {
      $$('#rz-result .m-bar i').forEach(el => { el.style.width = el.dataset.w + '%'; });
    });

    $$('#rz-result .match').forEach(btn => {
      btn.addEventListener('click', () => {
        const opt = $('#opt-personal');
        state.personalized = !!(opt && opt.checked);
        selectCareer(btn.dataset.career);
        $('#home-dock').scrollIntoView({ behavior: 'smooth', block: 'center' });
        toast(state.personalized ? '题目已按你的简历定制，直接开始面试' : '已选岗位，使用通用题库');
      });
    });
  }

  /* ==========================================================
   * 3) 设备检查
   * ========================================================== */
  const chk = (id, status, kind) => {
    const el = $(id).querySelector('.check-status');
    el.textContent = status;
    el.className = 'check-status' + (kind ? ' ' + kind : '');
    $(id).querySelector('.check-icon').style.opacity = kind === 'bad' ? .45 : 1;
  };

  async function checkDevices() {
    // 浏览器能力
    const bits = [];
    if (SR) bits.push('语音识别 ✓');
    if (HAS_TTS) bits.push('语音合成 ✓');
    if (HAS_GUM) bits.push('媒体设备 ✓');
    chk('#chk-browser', bits.length ? bits.join(' / ') : '不支持', bits.length ? 'ok' : 'bad');
    if (!SR) {
      $('#hint-text').textContent = '当前浏览器不支持语音识别，可用文字作答';
      $('#btn-voice').disabled = true;
      setNavState('语音识别不可用', 'warn');
    }

    chk('#chk-net', navigator.onLine ? '在线' : '离线（不影响评分）', navigator.onLine ? 'ok' : 'bad');

    if (!HAS_GUM) {
      chk('#chk-camera', '不支持', 'bad');
      chk('#chk-mic', '不支持', 'bad');
      $('#btn-device-start').disabled = false;
      toast('当前环境不支持摄像头/麦克风，将使用纯文字模式');
      return;
    }

    // 空闲时先问权限状态（部分浏览器不支持，忽略异常）
    try {
      const p = await navigator.permissions.query({ name: 'camera' });
      if (p.state === 'denied') {
        chk('#chk-camera', '已被拒绝', 'bad');
        $('#cam-badge').textContent = '权限被拒绝';
        $('#cam-badge').className = 'cam-badge is-bad';
      }
    } catch (_) { /* 不支持则忽略 */ }

    $('#btn-device-start').disabled = false;

    // 用户点了「开始面试」即已表达意图，这里直接请求一次，省掉一次点击
    if (!state.stream) requestMedia();
  }

  async function requestMedia() {
    if (!HAS_GUM) return;
    const btn = $('#btn-device-retry');
    btn.disabled = true;
    btn.textContent = '请求中…';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: true
      });
      state.stream = stream;

      const video = $('#cam-preview');
      video.srcObject = stream;
      $('.cam-box').classList.add('is-live');
      $('#cam-badge').textContent = '预览中';
      $('#cam-badge').className = 'cam-badge is-ok';

      state.camOK = stream.getVideoTracks().length > 0;
      state.micOK = stream.getAudioTracks().length > 0;

      chk('#chk-camera', state.camOK ? '已授权' : '无视频轨道', state.camOK ? 'ok' : 'bad');
      chk('#chk-mic', state.micOK ? '已授权' : '无音频轨道', state.micOK ? 'ok' : 'bad');

      if (state.micOK) startMicMeter(stream);
      toast('设备已就绪');
    } catch (err) {
      const name = err && err.name || '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        chk('#chk-camera', '权限被拒绝', 'bad');
        chk('#chk-mic', '权限被拒绝', 'bad');
        $('#cam-badge').textContent = '权限被拒绝';
        $('#cam-badge').className = 'cam-badge is-bad';
        $('#privacy-note').innerHTML =
          '<b>摄像头被拒绝：</b>请在浏览器地址栏左侧的锁形图标里，把「摄像头 / 麦克风」改为「允许」后点「重新检测」。' +
          '现在也可以直接进入面试，用纯文字作答。';
        toast('权限被拒绝，可继续用文字作答');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        chk('#chk-camera', '未检测到设备', 'bad');
        chk('#chk-mic', '未检测到设备', 'bad');
        toast('没有找到摄像头或麦克风');
      } else if (location.protocol !== 'https:' && location.hostname !== 'localhost') {
        chk('#chk-camera', '需要 HTTPS', 'bad');
        chk('#chk-mic', '需要 HTTPS', 'bad');
        toast('非 HTTPS 环境下浏览器禁用媒体设备');
      } else {
        chk('#chk-camera', '检测失败', 'bad');
        chk('#chk-mic', '检测失败', 'bad');
        toast('设备检测失败：' + (err.message || '未知错误'));
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '重新检测';
    }
  }

  /* 麦克风电平：验证麦克风真的在工作，而不是只拿到权限 */
  function startMicMeter(stream) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      state.audioCtx = new AC();
      const src = state.audioCtx.createMediaStreamSource(stream);
      const an = state.audioCtx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      const buf = new Uint8Array(an.frequencyBinCount);
      const bar = $('#mic-bar');
      const tick = () => {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / buf.length);
        bar.style.width = Math.min(100, Math.round(rms * 340)) + '%';
        state.rafId = requestAnimationFrame(tick);
      };
      tick();
    } catch (_) { /* 音频分析失败不影响主流程 */ }
  }

  $('#btn-device-retry').addEventListener('click', requestMedia);
  $('#btn-device-skip').addEventListener('click', () => {
    $('#btn-device-start').disabled = false;
    toast('已跳过检查，将以文字模式进行');
  });
  $('#btn-device-start').addEventListener('click', startInterview);

  /* ==========================================================
   * 4) 面试引擎
   * ========================================================== */
  const Engine = {
    /** 关键词 + 结构 + 完整度 三维打分（0–100） */
    score(answer, q) {
      const text = (answer || '').toLowerCase();
      const kws = q.kw.map(s => {
        const [k, w] = s.split(':');
        return { raw: k, low: k.toLowerCase(), w: Number(w) || 3 };
      });

      let hit = 0, total = 0, coreHit = 0, coreTotal = 0;
      const hits = [], miss = [];
      kws.forEach(x => {
        total += x.w;
        const ok = !!(x.low && text.includes(x.low));
        if (x.w >= 4) { coreTotal += x.w; if (ok) coreHit += x.w; }
        if (ok) { hit += x.w; hits.push(x.raw); } else miss.push(x.raw);
      });
      const kwScore = total ? hit / total : 0;
      const coreScore = coreTotal ? coreHit / coreTotal : kwScore;

      const markers = ['首先', '其次', '然后', '最后', '第一', '第二', '第三',
        '一方面', '另一方面', '总的来说', '总结', '因为', '所以', '比如', '例如', '举个例子'];
      const mHits = markers.filter(m => text.includes(m)).length;
      const structScore = Math.min(1, mHits / 4);

      const len = (answer || '').trim().length;
      const lenScore = Math.min(1, len / 120);

      if (len < 6) {
        return { score: 0, kwScore: 0, coreScore: 0, structScore: 0, lenScore: 0, hits, miss, empty: true };
      }

      const s = Math.round((kwScore * 0.58 + structScore * 0.24 + lenScore * 0.18) * 100);
      return { score: Math.max(0, Math.min(100, s)), kwScore, coreScore, structScore, lenScore, hits, miss };
    },

    /** 是否值得追问 */
    shouldFollow(rec, q) {
      return !rec.empty && rec.score < 48 && !!q.cue;
    },

    /** 生成一句反馈（用于对话中的即时反馈） */
    quickFeedback(rec, q) {
      if (rec.empty) return '这个问题先跳过，我们继续下一题。';
      if (rec.score >= 75) return '回答得比较完整，覆盖到了我关心的点。';
      if (rec.score >= 55) {
        return missTip(rec, q) || '思路是对的，再补一点具体例子会更好。';
      }
      return missTip(rec, q) || '这块可以再深入一点，回去可以重点补一下。';
    }
  };

  function missTip(rec, q) {
    const m = rec.miss.filter(Boolean);
    if (!m.length) return '';
    const pick = m.slice(0, 2).join('、');
    return `这里可以再带一下「${pick}」这几个点。`;
  }

  /* ---------- 对话渲染 ---------- */
  function addMsg(who, text, opts = {}) {
    const log = $('#chat-log');
    const wrap = document.createElement('div');
    wrap.className = 'msg' + (who === 'me' ? ' me' : '');
    if (who === 'note') {
      wrap.className = 'msg-note';
      wrap.textContent = text;
      log.appendChild(wrap);
      log.scrollTop = log.scrollHeight;
      return wrap;
    }
    wrap.innerHTML = `
      ${who === 'ai' ? '<div class="msg-av">' + INTERVIEWER.avatar + '</div>' : ''}
      <div class="bubble"></div>`;
    wrap.querySelector('.bubble').textContent = text;
    log.appendChild(wrap);
    log.scrollTop = log.scrollHeight;
    return wrap;
  }

  function addTyping() {
    const log = $('#chat-log');
    const el = document.createElement('div');
    el.className = 'msg';
    el.innerHTML = `<div class="msg-av">凌</div><div class="bubble"><div class="typing"><i></i><i></i><i></i></div></div>`;
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
    return el;
  }

  async function aiSay(text, delay = 620) {
    state.busy = true;
    const t = addTyping();
    await sleep(delay);
    t.remove();
    addMsg('ai', text);
    state.busy = false;
    speak(text);
  }

  /* ---------- 语音合成（题目朗读） ---------- */
  let zhVoice = null;
  function pickVoice() {
    if (!HAS_TTS) return null;
    const vs = speechSynthesis.getVoices();
    zhVoice = vs.find(v => /zh[-_]CN/i.test(v.lang)) || vs.find(v => /^zh/i.test(v.lang)) || null;
    return zhVoice;
  }
  if (HAS_TTS) {
    pickVoice();
    speechSynthesis.onvoiceschanged = pickVoice;
  }

  function speak(text) {
    if (!HAS_TTS || !text) return;
    stopSpeak();
    const u = new SpeechSynthesisUtterance(text.replace(/[「」]/g, ''));
    const v = zhVoice || pickVoice();
    if (v) u.voice = v;
    u.lang = 'zh-CN';
    u.rate = 0.98;
    u.pitch = 0.96;
    $('#iv-state-text').textContent = '正在提问';
    $('.pulse').classList.add('is-talk');
    u.onend = () => {
      if (!state.busy) $('#iv-state-text').textContent = '等待作答';
      $('.pulse').classList.remove('is-talk');
    };
    speechSynthesis.speak(u);
  }
  function stopSpeak() {
    if (HAS_TTS) speechSynthesis.cancel();
  }

  /* ---------- 语音识别 ---------- */
  function initRecog() {
    if (!SR) return null;
    const r = new SR();
    r.lang = 'zh-CN';
    r.continuous = true;
    r.interimResults = true;

    let base = '';
    r.onstart = () => {
      state.listening = true;
      base = $('#answer-input').value;
      $('#btn-voice').classList.add('is-on');
      $('#hint-text').textContent = '正在聆听… 说完点一下「语音」结束，或直接按 Enter 发送';
      $('#hint-text').classList.add('is-live');
      $('#iv-state-text').textContent = '正在聆听';
      $('.pulse').classList.add('is-talk');
    };
    r.onresult = e => {
      let interim = '';
      let final = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) final += t; else interim += t;
      }
      if (final) base = (base ? base + '，' : '') + final.trim();
      const box = $('#answer-input');
      box.value = base + (interim ? (base ? '，' : '') + interim : '');
      autoGrow(box);
      countWords();
    };
    r.onerror = e => {
      const k = e.error;
      if (k === 'not-allowed' || k === 'service-not-allowed') {
        toast('麦克风权限被拒绝，请用文字作答');
        $('#btn-voice').disabled = true;
      } else if (k === 'no-speech') {
        toast('没有听到声音，请再试一次');
      } else if (k === 'network') {
        toast('语音识别需要网络，已切换为文字输入');
      }
      stopRecog();
    };
    r.onend = () => stopRecog();
    return r;
  }

  function stopRecog() {
    state.listening = false;
    $('#btn-voice').classList.remove('is-on');
    $('#hint-text').classList.remove('is-live');
    $('#hint-text').textContent = '可以打字作答，也可以点右侧麦克风用说的';
    $('#iv-state-text').textContent = '等待作答';
    $('.pulse').classList.remove('is-talk');
    if (state.recog) { try { state.recog.stop(); } catch (_) {} }
  }

  $('#btn-voice').addEventListener('click', () => {
    if (!SR) { toast('当前浏览器不支持语音识别'); return; }
    if (state.listening) { stopRecog(); return; }
    stopSpeak();
    if (!state.recog) state.recog = initRecog();
    try { state.recog.start(); }
    catch (e) { /* 已在识别中 */ }
    setTimeout(() => { if (state.listening) $('#answer-input').focus(); }, 120);
  });

  /* ---------- 输入框 ---------- */
  function autoGrow(el) {
    el.style.height = 'auto';
    el.style.height = Math.min(150, el.scrollHeight + 2) + 'px';
  }
  function countWords() {
    const n = $('#answer-input').value.trim().length;
    $('#word-count').textContent = n + ' 字';
  }
  $('#answer-input').addEventListener('input', e => { autoGrow(e.target); countWords(); });
  $('#answer-input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitAnswer(); }
  });
  $('#btn-send').addEventListener('click', submitAnswer);

  /* ---------- 面试主流程 ---------- */
  async function startInterview() {
    if (!state.career) return;

    // 动态题库：有简历且开启定制时重新装配题目，任何异常都退回通用题库
    const useResume = !!(state.personalized && state.analysis && HAS_RESUME);
    let rounds = state.career.rounds.slice();
    let notes = [];
    if (useResume) {
      try {
        const built = Resume.buildRounds(state.career, state.analysis);
        rounds = built.rounds;
        notes = built.added || [];
      } catch (e) {
        console.warn('[题库定制失败，回退通用题库]', e);
      }
    }
    state.rounds = rounds;
    state.resumeNotes = notes;
    state.qi = 0;
    state.records = [];
    state.followed = state.rounds.map(() => false);
    state.started = true;
    state.finished = false;
    state.busy = false;
    state.t0 = Date.now();

    $('#chat-log').innerHTML = '';
    $('#answer-input').value = '';
    countWords();
    go('interview');

    // 顶栏信息
    $('#iv-avatar').textContent = INTERVIEWER.avatar;
    $('#iv-name').textContent = INTERVIEWER.name;
    $('#iv-role').textContent = INTERVIEWER.title;
    $('#iv-personal').hidden = !useResume;
    $('#prog-text').textContent = '0/' + state.rounds.length;
    $('#ring-fg').style.strokeDashoffset = 195;

    // 摄像头小窗
    if (state.camOK) {
      if (state.stream) {
        $('#cam-mini').hidden = false;
        $('#cam-mini-video').srcObject = state.stream;
      } else {
        reopenCamera();
      }
    } else {
      $('#cam-mini').hidden = true;
    }

    // 计时
    clearInterval(state.timerId);
    state.timerId = setInterval(() => {
      const s = Math.floor((Date.now() - state.t0) / 1000);
      $('#timer').textContent = fmtTime(s);
    }, 1000);

    setNavState('面试进行中');

    await aiSay(INTERVIEWER.greet.replace('{n}', state.rounds.length), 500);
    await sleep(400);
    askCurrent();
  }

  async function askCurrent() {
    if (state.qi >= state.rounds.length) return finishInterview();
    const q = state.rounds[state.qi];
    state.qStart = Date.now();
    updateProgress();

    const label = kindLabel(q.kind);
    await aiSay(`${label}${q.q}`, 560);
    setNavState(`第 ${state.qi + 1} 题 · 作答中`);
  }

  function kindLabel(k) {
    return ({ intro: '第一题，', tech: '', scene: '我们看个场景：', behavior: '', plan: '' })[k] || '';
  }

  function updateProgress() {
    const n = state.rounds.length;
    const done = state.qi;
    $('#prog-text').textContent = `${Math.min(done, n)}/${n}`;
    $('#iv-pos').textContent = `第 ${Math.min(done + 1, n)} / ${n} 题`;
    $('#prog-fill').style.width = (done / n * 100) + '%';
    $('#ring-fg').style.strokeDashoffset = 195 - (195 * done / n);
  }

  async function submitAnswer() {
    if (state.busy) { toast('稍等，面试官正在说话'); return; }
    if (state.qi >= state.rounds.length) return;

    const box = $('#answer-input');
    const text = box.value.trim();
    if (!text) { toast('先写点什么再发送'); box.focus(); return; }

    stopRecog();
    stopSpeak();

    const q = state.rounds[state.qi];
    addMsg('me', text);
    box.value = '';
    autoGrow(box);
    countWords();

    const rec = Engine.score(text, q);
    const idx = state.qi;

    // 已有记录（追问后的第二次作答）→ 取较高分
    const prev = state.records[idx];
    if (prev) {
      if (rec.score > prev.score) {
        Object.assign(prev, rec, { answer: prev.answer + '\n\n（补充）' + text });
      } else {
        prev.answer = prev.answer + '\n\n（补充）' + text;
        // 合并覆盖到的关键词
        prev.hits = [...new Set([...prev.hits, ...rec.hits])];
        prev.miss = prev.miss.filter(m => !rec.hits.includes(m));
      }
    } else {
      state.records[idx] = { ...rec, qi: idx, q: q.q, answer: text, skipped: false, sec: elapsedQ() };
    }

    const cur = state.records[idx];

    // 追问：只追一次
    if (!state.followed[idx] && Engine.shouldFollow(cur, q)) {
      state.followed[idx] = true;
      await aiSay(INTERVIEWER.weak + ' ' + q.cue, 700);
      return;
    }

    await aiSay(Engine.quickFeedback(cur, q), 620);
    await sleep(280);

    // 追问后再答也会走到这里
    state.qi++;
    updateProgress();
    if (state.qi >= state.rounds.length) {
      await finishInterview();
    } else {
      await sleep(200);
      askCurrent();
    }
  }

  const elapsedQ = () => Math.max(1, Math.round((Date.now() - state.qStart) / 1000));

  /* 跳过本题 */
  $('#btn-skip').addEventListener('click', async () => {
    if (state.busy) return;
    const q = state.rounds[state.qi];
    if (!q) return;
    addMsg('note', '已跳过本题');
    if (!state.records[state.qi]) {
      state.records[state.qi] = {
        score: 0, kwScore: 0, coreScore: 0, structScore: 0, lenScore: 0,
        hits: [], miss: [], empty: true, skipped: true,
        qi: state.qi, q: q.q, answer: '（未作答）', sec: elapsedQ()
      };
    }
    stopSpeak(); stopRecog();
    state.qi++;
    updateProgress();
    if (state.qi >= state.rounds.length) await finishInterview();
    else await askCurrent();
  });

  /* 重读题目 */
  $('#btn-tts').addEventListener('click', () => {
    const q = state.rounds[state.qi];
    if (!HAS_TTS) { toast('当前浏览器不支持语音合成'); return; }
    if (q) speak(q.q); else toast('没有可朗读的题目');
  });

  /* 提前结束 */
  $('#btn-end').addEventListener('click', async () => {
    const left = state.rounds.length - state.qi;
    const msg = left > 0
      ? `还有 ${left} 题没答，提前结束会按已答题评分，未答题记 0 分。确定结束吗？`
      : '确定结束面试并生成报告吗？';
    if (await confirmBox('结束面试', msg, '结束并生成报告')) finishInterview();
  });

  /* 摄像头小窗点击切换显隐 */
  $('#cam-mini').addEventListener('click', () => {
    const v = $('#cam-mini-video');
    v.style.display = v.style.display === 'none' ? 'block' : 'none';
  });

  /* ==========================================================
   * 5) 报告
   * ========================================================== */
  const LEVELS = [
    { min: 85, name: '优秀', cls: 's-good', tip: '表现已经接近可以直接参加真实面试的水平。建议把重点放在「答得更短、更有重点」上。' },
    { min: 70, name: '良好', cls: 's-good', tip: '基础扎实，主要失分在表达结构和例子的具体程度上。' },
    { min: 55, name: '及格', cls: 's-mid', tip: '知识面覆盖到了，但回答偏零散，需要练「先结论、再分点、后举例」。' },
    { min: 0,  name: '待提升', cls: 's-low', tip: '目前的回答还停留在要点罗列，建议先把岗位的核心知识补齐，再练表达。' }
  ];

  async function finishInterview() {
    if (state.finished) return;
    state.finished = true;
    state.busy = true;
    clearInterval(state.timerId);
    stopSpeak();
    stopRecog();
    stopTracks();   // 面试结束立刻释放设备，不让摄像头指示灯一直亮着

    addMsg('ai', INTERVIEWER.closing);
    await sleep(700);

    renderReport();
    go('report');
    setNavState('面试已结束');
  }

  function renderReport() {
    const rs = state.records.filter(Boolean);
    const n = Math.max(1, state.rounds.length);

    // 未答的题补 0
    const full = [];
    for (let i = 0; i < state.rounds.length; i++) {
      full.push(state.records[i] || {
        score: 0, kwScore: 0, coreScore: 0, structScore: 0, lenScore: 0,
        hits: [], miss: [], empty: true, skipped: true, qi: i,
        q: state.rounds[i].q, answer: '（未作答）', sec: 0
      });
    }

    const avg = arr => arr.reduce((a, b) => a + b, 0) / (arr.length || 1);
    const total = Math.round(avg(full.map(r => r.score)));
    const dims = [
      { name: '技术深度', v: Math.round(avg(full.map(r => r.kwScore)) * 100) },
      { name: '表达清晰', v: Math.round(avg(full.map(r => (r.structScore * .5 + r.lenScore * .5))) * 100) },
      { name: '逻辑结构', v: Math.round(avg(full.map(r => r.structScore)) * 100) },
      { name: '岗位匹配', v: Math.round(avg(full.map(r => r.coreScore || 0)) * 100) }
    ];

    const lv = LEVELS.find(l => total >= l.min);
    const dur = Math.round((Date.now() - state.t0) / 1000);

    $('#report-sub').textContent =
      `${state.career.name} · 共 ${state.rounds.length} 题 · 用时 ${fmtTime(dur)} · 基于关键词覆盖、表达结构与完整度生成`;

    // 分数环
    const C = 2 * Math.PI * 68; // ≈427
    const ring = $('#score-ring-fg');
    ring.style.strokeDashoffset = C;
    $('#score-num').textContent = '0';
    $('#score-level').textContent = lv.name;
    $('#score-level').className = 'level ' + lv.cls;
    $('#score-comment').textContent = lv.tip;

    requestAnimationFrame(() => {
      setTimeout(() => {
        ring.style.strokeDashoffset = C - C * (total / 100);
        // 数字滚动
        const t0 = performance.now();
        const step = t => {
          const p = Math.min(1, (t - t0) / 900);
          $('#score-num').textContent = Math.round(total * (1 - Math.pow(1 - p, 3)));
          if (p < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }, 60);
    });

    // 维度
    $('#dim-list').innerHTML = dims.map(d => `
      <div class="dim">
        <div class="dim-head"><span>${d.name}</span><b>${d.v}</b></div>
        <div class="dim-track"><i data-w="${d.v}"></i></div>
      </div>`).join('');
    requestAnimationFrame(() => {
      $$('#dim-list .dim-track i').forEach(el => {
        setTimeout(() => { el.style.width = el.dataset.w + '%'; }, 80);
      });
    });

    // 逐题
    $('#qa-list').innerHTML = full.map((r, i) => {
      const cls = r.score >= 70 ? 's-good' : r.score >= 50 ? 's-mid' : 's-low';
      const hits = r.hits.length ? `<span class="kw-hit">${r.hits.join('、')}</span>` : '<span class="kw-miss">无</span>';
      const miss = r.miss.length ? `<span class="kw-miss">${r.miss.slice(0, 5).join('、')}</span>` : '<span class="kw-hit">无</span>';
      const tip = buildTip(r);
      return `
      <details class="qa">
        <summary>
          <span class="qa-idx">Q${i + 1}</span>
          <span class="qa-q">${escapeHtml(r.q)}</span>
          <span class="qa-score ${cls}">${r.skipped ? '跳过' : r.score}</span>
        </summary>
        <div class="qa-body">
          <p class="qa-ans">${escapeHtml((r.answer || '').slice(0, 260))}${(r.answer || '').length > 260 ? '…' : ''}</p>
          <p>命中关键词：${hits}</p>
          <p>未覆盖：${miss}</p>
          <p class="qa-tip"><b>建议：</b>${escapeHtml(tip)}</p>
        </div>
      </details>`;
    }).join('');

    // 建议
    $('#advice-list').innerHTML = buildAdvice(full, dims, dur).map((t, i) =>
      `<li><b>${String(i + 1).padStart(2, '0')}</b><span>${escapeHtml(t)}</span></li>`).join('');

    renderResumePanel();
  }

  /* 报告里的「结合你的简历」一节 */
  function renderResumePanel() {
    const panel = $('#resume-panel');
    if (!state.personalized || !state.analysis) { panel.hidden = true; return; }
    panel.hidden = false;

    const an = state.analysis;
    const m = an.matches.find(x => x.id === state.career.id) || an.matches[0];
    const fromResume = state.rounds.filter(r => r.fromResume).length;
    const items = [];
    let idx = 0;

    items.push({
      note: true,
      text: `本轮共 ${state.rounds.length} 题，其中 ${fromResume} 题是根据你的简历临时生成的` +
        (state.rounds[0] && state.rounds[0].personalized ? '，自我介绍题也改成了从你的简历聊起。' : '。')
    });

    const miss = m.miss.slice(0, 3).map(x => x.label);
    if (miss.length) {
      items.push({
        text: `简历里没体现「${miss.join('、')}」，而这几点在这个岗位里权重不低。补的办法：做一个能同时用到它们的小项目，写进简历时用「技术 → 动作 → 结果」三句式，比列名词有效得多。`
      });
    }

    if (an.entities.projects.length) {
      items.push({
        text: `「${an.entities.projects[0]}」是被追问概率最高的一段经历。把它按 STAR 整理成一版 90 秒的口播稿，能覆盖面试里大部分开放式提问。`
      });
    }

    if (m.hit.length) {
      items.push({
        text: `你已经写到的「${m.hit.slice(0, 4).map(h => h.label).join('、')}」，每个都准备一个「踩过什么坑、最后怎么绕过去」的版本。面试官判断深浅基本都靠这一问。`
      });
    }

    const second = an.matches.find(x => x.id !== state.career.id);
    if (second && second.score >= 40) {
      items.push({
        text: `你的背景和${second.name}（匹配度 ${second.score}）也有明显重合，可以作为备选方向一起投递，作为面试筹码很有用。`
      });
    }

    $('#resume-advice').innerHTML = items.map(x => x.note
      ? `<p class="rp-note">${escapeHtml(x.text)}</p>`
      : `<div class="rp-item"><b>${String(++idx).padStart(2, '0')}</b><span>${escapeHtml(x.text)}</span></div>`
    ).join('');
  }

  function buildTip(r) {
    if (r.skipped) return '这题没作答。哪怕只讲三点思路，也比跳过得分高——面试官更看重过程。';
    if (r.empty) return '回答太短，几乎没展开。下一轮至少给到「结论 + 两点理由 + 一个例子」。';
    const m = r.miss.filter(Boolean).slice(0, 3);
    if (r.score >= 75 && !m.length) return '这题答得不错，保持这个节奏。';
    if (m.length) return `补上「${m.join('、')}」会让回答更完整；另外试着把结论放在第一句。`;
    return '内容够了，但表达偏平铺。用「首先 / 其次 / 最后」串起来，听感会好很多。';
  }

  function buildAdvice(full, dims, dur) {
    const list = [];
    const weak = [...dims].sort((a, b) => a.v - b.v)[0];
    const total = Math.round(full.reduce((a, b) => a + b.score, 0) / full.length);

    if (dims.find(d => d.name === '逻辑结构').v < 60) {
      list.push('练一版固定的答题模板：先给结论（1 句）→ 分两点展开（每点 1 个动作）→ 补一个真实例子。面试现场直接套用。');
    }
    if (dims.find(d => d.name === '技术深度').v < 65) {
      const miss = [...new Set(full.flatMap(r => r.miss))].slice(0, 4);
      list.push(`这轮有 ${miss.length} 个高频点没覆盖到：${miss.join('、')}。按岗位 JD 把这几个点各写 200 字笔记，能讲清原理和取舍即可。`);
    }
    if (dur < 300) {
      list.push(`本次只用了 ${fmtTime(dur)}，平均每题不到 1 分钟。真实面试里每题给 1–2 分钟，试着把例子讲完整。`);
    }
    const skipped = full.filter(r => r.skipped).length;
    if (skipped) list.push(`有 ${skipped} 题被跳过。先把「完全不会」的题补齐，这类题在真实面试里最容易暴露。`);
    if (total >= 70) list.push('整体已经不错，下一步可以录下自己的回答回放一遍，重点听有没有「嗯、然后、那个」这类填充词。');
    if (!list.length) list.push('整体表现稳定。建议再面一次不同岗位，检验表达能力是否可迁移。');

    return list.slice(0, 4);
  }

  const escapeHtml = s => String(s || '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* 复制报告 */
  $('#btn-copy').addEventListener('click', async () => {
    const full = state.rounds.map((q, i) => state.records[i] || { q: q.q, score: 0, answer: '（未作答）' });
    const total = Math.round(full.reduce((a, b) => a + b.score, 0) / full.length);
    const lines = [
      `【模拟面试报告】${state.career.name}`,
      `综合得分：${total} / 100`,
      `题量：${state.rounds.length}　用时：${$('#timer').textContent}`,
      '',
      ...full.map((r, i) => `Q${i + 1}（${r.score} 分）${r.q}`),
      '',
      '本报告由「智能面试官在线版」生成'
    ];
    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast('报告已复制到剪贴板');
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('报告已复制'); }
      catch (e) { toast('复制失败，请手动选择文本'); }
      ta.remove();
    }
  });

  $('#btn-restart').addEventListener('click', () => {
    state.finished = false;
    startInterview();
  });
  $('#btn-change').addEventListener('click', () => {
    state.finished = false;
    state.started = false;
    go('home');
    setNavState('评分引擎就绪');
  });

  /* ==========================================================
   * 6) 生命周期与降级
   * ========================================================== */
  /* 释放摄像头/麦克风：面试结束、返回首页、关闭页面时都要调用，否则指示灯一直亮 */
  function stopTracks() {
    if (state.stream) {
      state.stream.getTracks().forEach(t => { try { t.stop(); } catch (_) {} });
      state.stream = null;
    }
    const pv = $('#cam-preview');
    if (pv) pv.srcObject = null;
    const mv = $('#cam-mini-video');
    if (mv) mv.srcObject = null;
    $('#cam-mini').hidden = true;
    if (state.audioCtx) { try { state.audioCtx.close(); } catch (_) {} state.audioCtx = null; }
    if (state.rafId) { try { cancelAnimationFrame(state.rafId); } catch (_) {} state.rafId = null; }
    $('.cam-box').classList.remove('is-live');
    $('#cam-badge').textContent = '未授权';
    $('#cam-badge').className = 'cam-badge';
    $('#mic-bar').style.width = '0%';
  }

  /* 「再面一次」时重新拉起摄像头（此时已授权，不会再次弹窗） */
  async function reopenCamera() {
    if (!HAS_GUM || state.stream) return;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      state.stream = s;
      const v = $('#cam-mini-video');
      if (v) v.srcObject = s;
      if (state.camOK) $('#cam-mini').hidden = false;
    } catch (_) {
      $('#cam-mini').hidden = true;
    }
  }

  function endInterview(silent) {
    clearInterval(state.timerId);
    stopSpeak();
    stopRecog();
    stopTracks();
    state.started = false;
    state.finished = true;
    if (silent) setNavState('评分引擎就绪');
  }

  window.addEventListener('beforeunload', e => {
    if (state.started && !state.finished) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  window.addEventListener('offline', () => {
    setNavState('已离线 · 仍可作答', 'warn');
    toast('网络已断开，评分在本地进行不受影响');
  });
  window.addEventListener('online', () => {
    setNavState('网络已恢复', 'ok');
  });

  // 权限在外部被撤销时，及时提示
  if (navigator.permissions && navigator.permissions.query) {
    try {
      navigator.permissions.query({ name: 'camera' }).then(p => {
        p.onchange = () => {
          if (p.state === 'denied') {
            chk('#chk-camera', '权限被撤销', 'bad');
            toast('摄像头权限被撤销，将使用纯文字模式');
          }
        };
      }).catch(() => {});
    } catch (_) {}
  }

  /* ==========================================================
   * 启动
   * ========================================================== */
  function init() {
    renderCareers();
    // 题量写入首页统计
    const statN = $$('.hero-stats .stat b');
    if (statN[1]) statN[1].textContent = CAREERS[0].rounds.length;
    setNavState('评分引擎就绪');
    // 优雅提示当前环境能力
    if (!HAS_GUM) setNavState('无媒体设备支持', 'warn');
    console.log('%c智能面试官 · 本地评分引擎已启动', 'color:#818cf8;font-weight:600');
  }

  init();
})();

/* Local Quiz Helper - 页面抓取脚本（v1.0.0）
 * 运行在所有 frame 中。iframe 里也有题目，所以每个 frame 自己扫描、自己入库，
 * 用 chrome.storage 作为共享总线（storage.onChanged 在所有 frame 都会触发）。
 *
 * 容错约定：任何一步失败都不抛到页面，只在控制台和面板里说清楚哪一步没成。
 * 扫描顺序：已知 class -> 结构推断（通用的 div/ul>li 形态）-> 纯文本行解析。
 */
(() => {
  'use strict';

  const IS_TOP = window === window.top;
  const BANK_KEY = 'tk_bank';
  const PING_KEY = 'tk_ping';
  const AUTO_KEY = 'tk_auto';
  const FOLLOW_KEY = 'tk_follow';
  const PREVIEW_REQ = 'tk_preview_req';
  const DIAG_KEY = 'tk_diag_' + Math.random().toString(36).slice(2, 8);
  const FRAME_TOKEN = Math.random().toString(36).slice(2, 8);
  const TAG = '[题库助手]';

  /* 在线课程平台页面上常混着姓名 / 学号 / 班级 / 考试时间这些字段，属于个人隐私。
     只处理“标签 + 冒号”的字段行，正文里正常提到这些词不动，避免误伤题干。 */
  const PRIVATE_LABEL = '姓名|学号|班级|班级名称|所在班级|学院|专业|考试时间|考试日期|答题时间|提交时间|交卷时间|剩余时间|准考证号|考生姓名|手机号|手机号码|身份证号|身份证号码';
  const RE_PRIV_LINE = new RegExp('^\\s*(?:' + PRIVATE_LABEL + ')\\s*[:：]');
  const RE_PRIV_INLINE = new RegExp('(?:' + PRIVATE_LABEL + ')\\s*[:：]\\s*[^\\s，,；;|。]{0,24}', 'g');
  const scrubPrivate = t => String(t || '')
    .split(/\r?\n/)
    .filter(line => line.trim() && !RE_PRIV_LINE.test(line))
    .join('\n')
    .replace(RE_PRIV_INLINE, ' ');

  const tidy = t => scrubPrivate(t).replace(/\u00a0/g, ' ').replace(/[\s\u3000]+/g, ' ').trim();
  const hash = s => {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  };
  const clip = (s, n) => (s || '').slice(0, n || 120);
  const errText = e => (e && (e.message || e.toString())) || '未知错误';

  /* 题干归一化：只留字、字母、数字，去掉标点与全部空白。
     同一道题在两次抓取之间只差空格/全角符号时，归一化后应当完全一致 */
  const normKey = s => tidy(s)
    .replace(/\[图片\]/g, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。、；：？！“”‘’（）()【】\[\]《》〈〉…—－\-·,.;:?!"'`~@#$%^&*+=|\\/<>]/g, '')
    .toLowerCase();

  /* 稳定 ID：题干前 30 字 + 题型 + 选项数。
     同一道题反复抓、选项顺序微调、多抓几个空格，id 都不变 */
  const makeId = q => hash(normKey(q.stem).slice(0, 30) + '#' + (q.type || '') + '#' + ((q.options || []).length));

  /* 旧版 id 规则（v1.0.0-rc 及以前）：题干 + 选项全文。只用于认出库里已有的老题，避免重抓时整库重复 */
  const legacyId = q => hash((q.stem || '') + '|' + (q.options || []).map(o => o.text).join('|'));

  /* 多选答案字母强制按 A–Z 排序后再存：同一道题在线课程平台可能给 ACB，也可能给 ABC，
     不排序就会出现「答案变了」的假象，去重和判分都会跟着错 */
  const sortLetters = s => [...new Set(String(s || '').replace(/[^A-Za-z]/g, '').toUpperCase().split(''))].sort().join('');

  function normalizeAnswer(q) {
    if (!q) return q;
    if (q.type === 'multi') {
      if (q.answer) q.answer = sortLetters(q.answer);
      if (q.myAnswer) q.myAnswer = sortLetters(q.myAnswer);
    } else if (q.type === 'single') {
      if (q.answer) q.answer = sortLetters(q.answer);
      if (q.myAnswer) q.myAnswer = sortLetters(q.myAnswer);
    }
    /* judge 保留「对/错」原文，填空题/简答题是自由文本，一律不动 */
    return q;
  }

  /* ---------------- 诊断：控制台 + 落库 ---------------- */
  let lastDiag = null;

  function makeDiag(extra) {
    return Object.assign({
      url: clip(location.href, 200),
      top: IS_TOP,
      title: clip(document.title, 80),
      ts: Date.now(),
      strategy: '',
      containerCount: 0,
      questionCount: 0,
      mode: '',
      error: '',
      hint: ''
    }, extra || {});
  }

  function reportDiag(diag) {
    lastDiag = diag;
    const where = diag.top ? '顶层' : '子框架';
    const line = `${TAG} ${where} ${diag.strategy || '-'} 容器 ${diag.containerCount} 题 ${diag.questionCount}${diag.mode ? ' 模式 ' + diag.mode : ''}`;
    try {
      if (diag.error) {
        console.group(line);
        console.warn(TAG + ' 失败原因：' + diag.error);
        if (diag.hint) console.info(TAG + ' 建议：' + diag.hint);
        console.groupEnd();
      } else if (diag.questionCount) {
        console.log(line);
      } else {
        console.group(line);
        console.warn(TAG + ' 未找到题目容器，请检查页面结构（或确认这是「已完成」的作业/章节测验页）');
        if (diag.selectorHits) console.table(diag.selectorHits);
        if (diag.hint) console.info(TAG + ' ' + diag.hint);
        console.groupEnd();
      }
    } catch (e) { /* 控制台不可用也不能崩 */ }
    chrome.storage.local.set({ [DIAG_KEY]: diag }).catch(() => {});
  }

  /* 取纯文字：<img> 换成 [图片] 占位，<br> 换成空格，其余脚本/样式/图标一律剔掉。
     题库里永远只存文字，不会出现标签、class 名、base64 图片串或整段 HTML */
  function textOf(el) {
    if (!el) return '';
    let c;
    try { c = el.cloneNode(true); } catch (e) { return tidy(el.textContent); }
    c.querySelectorAll('script,style,noscript,svg,i.icon').forEach(n => n.remove());
    c.querySelectorAll('img').forEach(n => {
      const alt = tidy(n.getAttribute('alt') || n.getAttribute('title') || '');
      const label = alt && alt.length <= 20 && !/^(image|img|图片|图标|avatar|logo)$/i.test(alt)
        ? `[图片:${alt}]` : '[图片]';
      n.replaceWith(document.createTextNode(' ' + label + ' '));
    });
    c.querySelectorAll('br').forEach(n => n.replaceWith(document.createTextNode(' ')));
    /* 公式/骨架常见的空容器，避免留一堆空白 */
    return tidy(c.textContent).replace(/(\[图片(:[^\]]{0,20})?\]\s*){2,}/g, '[图片] ');
  }

  function imgsOf(el) {
    if (!el) return [];
    return [...el.querySelectorAll('img')]
      .map(i => i.src || i.getAttribute('data-src') || '')
      /* data: 开头的是 base64 内联图，一条能有好几 MB，存进题库只会撑爆存储且没法用，直接丢 */
      .filter(s => /^https?:\/\//i.test(s) && s.length < 500 && !/\.gif(\?|$)/i.test(s))
      .slice(0, 5);
  }

  /* ---------------- 题型 ---------------- */
  function detectType(text) {
    if (/多\s*选/.test(text)) return 'multi';
    if (/判断/.test(text)) return 'judge';
    if (/填空/.test(text)) return 'blank';
    if (/简答|论述|问答|名词解释|分析题/.test(text)) return 'essay';
    return 'single';
  }

  function splitOption(text) {
    const t = tidy(text);
    const m = t.match(/^([A-Za-z])\s*[、.．:：)）]\s*(.+)$/);
    if (m) return { key: m[1].toUpperCase(), text: m[2].trim() };
    return null;
  }

  /* ---------------- 课程 / 章节 ---------------- */
  function pageInfoLocal() {
    let course = '';
    let section = '';
    const cn = document.querySelector('#courseName, .courseName, .course-name, h1.courseTitle');
    if (cn) course = tidy(cn.textContent);

    const t = tidy(document.title);
    if (!course && t) {
      const parts = t.split(/[-—_|]/).map(s => s.trim()).filter(Boolean);
      if (parts.length >= 2) {
        course = parts[0];
        section = parts.slice(1).join(' - ');
      } else {
        course = t;
      }
    }
    if (!course) course = '未分类课程';
    if (!section) {
      const h = document.querySelector('.mark_title, .chapterName, .posCatalog_name, .prev_title');
      section = h ? tidy(h.textContent) : (t && t !== course ? t : '未分类章节');
    }
    return { course: course.slice(0, 60), section: section.slice(0, 60) };
  }

  /* iframe 里读不到外层标题，向顶层要一次；拿不到就用本地猜的 */
  function getInfo() {
    if (IS_TOP) return Promise.resolve(pageInfoLocal());
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMsg);
        resolve(pageInfoLocal());
      }, 700);
      function onMsg(e) {
        if (e.data && e.data.__tkInfo) {
          clearTimeout(timer);
          window.removeEventListener('message', onMsg);
          resolve(e.data.__tkInfo);
        }
      }
      window.addEventListener('message', onMsg);
      try { window.top.postMessage({ __tkNeedInfo: true }, '*'); } catch (e) {}
    });
  }

  /* ---------------- 解析单个题目容器 ---------------- */
  function parseBox(box, info) {
    try {
    const stemEl = box.querySelector(
      '.mark_name, .Zy_TItle, .qtContent, .question-title, .stem, .subject, h3, h2'
    );
    const knownOpts = queryAllSafe(
      box,
      '.Zy_ulTop li, ul.mark_letter li, .answerList li, .option-list li, .options li, .after, li.after'
    );
    /* class 不认识时，改用“叶片文字以 A. 开头”的形状识别 */
    const optNodes = knownOpts.length ? knownOpts : optionNodesOf(box);

    let stem = textOf(stemEl);
    if (tidy(stem).length < 3) stem = stemFromBox(box, optNodes);

    /* 题型要在剥掉「[判断题]」这类标记之前判断，否则信息就没了 */
    const type = detectType(tidy(stem));

    stem = tidy(stem)
      .replace(/^\s*\d{1,3}\s*[.、．)）]\s*/, '')
      .replace(/[\[【（(]\s*(单项选择题|多项选择题|不定项选择题|单选题|多选题|判断题|填空题|简答题|论述题|分析题|名词解释)\s*[\]】）)]/g, '')
      .trim();
    if (stem.length < 3) return null;

    /* 选项：文字 + 每项自己的图片 */
    const options = [];
    optNodes.forEach(li => {
      const raw = textOf(li);
      const p = splitOption(raw);
      if (p) {
        if (!options.some(o => o.key === p.key)) options.push(p);
      } else if (raw.length < 100 && options.length < 8 && !/^(答案|解析|我的)/.test(raw)) {
        options.push({ key: String.fromCharCode(65 + options.length), text: raw });
      }
    });

    if (!options.length && type === 'judge') {
      options.push({ key: 'A', text: '对' }, { key: 'B', text: '错' });
    }

    /* 正确答案：先找显式标注，再看被标为正确的选项 */
    let answer = '';
    const full = textOf(box);
    const patterns = [
      /【答案】\s*[:：]?\s*([A-Za-z][A-Za-z\s,，、]*)/,
      /正确答案\s*[:：]?\s*([A-Za-z][A-Za-z\s,，、]*)/,
      /标准答案\s*[:：]?\s*([A-Za-z][A-Za-z\s,，、]*)/
    ];
    for (const re of patterns) {
      const m = full.match(re);
      if (m) {
        answer = m[1].replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 6);
        if (answer) break;
      }
    }
    if (!answer) {
      box.querySelectorAll('li, .after, span, i, em').forEach(el => {
        if (answer) return;
        const cls = String(el.className || '');
        if (/rightAnswer|correct|dui|right/i.test(cls) && !/copyright|bright/i.test(cls)) {
          const p = splitOption(textOf(el));
          if (p) answer = p.key;
          else {
            const s = textOf(el);
            if (/^(对|正确|√|T|true)$/i.test(s)) answer = 'A';
            if (/^(错|错误|×|F|false)$/i.test(s)) answer = 'B';
          }
        }
      });
    }
    /* 判断题的答案常写成「正确答案：错」，不是字母 */
    if (!answer && type === 'judge') {
      const jm = full.match(/(?:正确答案|参考答案|【答案】|答案)\s*[:：]?\s*(正确|错误|对|错|√|×|T|F)(?!答案)/i);
      if (jm) answer = /^(对|正确|√|T)$/i.test(jm[1]) ? 'A' : 'B';
    }

    /* 从"我的答案"里兜底（有些页面只显示自己答的和一个红绿标记） */
    if (!answer) {
      const m2 = full.match(/我的答案\s*[:：]?\s*([A-Za-z][A-Za-z\s,，、]*)/);
      if (m2 && /正确|答对|\u2714|\u221A/.test(full)) {
        answer = m2[1].replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 6);
      }
    }

    const images = imgsOf(box);
    /* 既没选项、没有答案、又不是主观题的，大概率是把标题栏当题了 */
    if (!options.length && type === 'single' && !images.length && !answer) return null;

    const mym = full.match(/我的答案\s*[:：]?\s*([A-Za-z][A-Za-z\s,，、]*)/);
    let myAnswer = mym ? mym[1].replace(/[^A-Za-z]/g, '').toUpperCase() : '';
    if (!myAnswer && type === 'judge') {
      const jm2 = full.match(/我的答案\s*[:：]?\s*(正确|错误|对|错|√|×|T|F)(?!答案)/i);
      if (jm2) myAnswer = /^(对|正确|√|T)$/i.test(jm2[1]) ? 'A' : 'B';
    }
    const scm = full.match(/得分\s*[:：]\s*([\d.]+)/);
    const exEl = box.querySelector('.answerCon, .analysis, .answerAnalysis, .myRemark, .analysisCon, .answer_explain');
    const exm = full.match(/(?:答案解析|解析|试题解析)\s*[:：]\s*([\s\S]{0,600})/);

    return {
      id: '', type, stem, options, answer,
      myAnswer,
      score: scm ? scm[1] : '',
      explain: exEl ? textOf(exEl).slice(0, 600) : (exm ? tidy(exm[1]).slice(0, 600) : ''),
      hasImage: images.length > 0,
      images,
      course: info.course,
      section: info.section,
      frame: location.href.slice(0, 200),
      source: 'dom',
      ts: Date.now()
    };
    } catch (e) {
      console.warn(TAG + ' parseBox 出错：' + errText(e));
      return null;
    }
  }

  /* ---------------- 扫描：三级策略 ---------------- */
  const KNOWN_SELECTORS = [
    '.questionLi', '.TiMu', '.singleQuesId',
    '[class*="TiMu"]', '[class*="questionLi"]',
    '.question-item', '.q-item', '.subject_node', '.mark_item',
    '.question', '.exam-question', '.topic-item',
    /* 未作答页常把 class 换掉，但题目块仍保留 id="question123456" */
    '[id^="question"]'
  ];

  const OPTION_TEXT = /^[（(]?[A-H][）).、．:：]\s*\S/;

  function queryAllSafe(root, sel) {
    try { return Array.from(root.querySelectorAll(sel)); } catch (e) { return []; }
  }

  function isLeafish(el) {
    return !el.querySelector('li, div, p, span, dd, tr, label');
  }

  /* 选项外面常包一层 <label><input type="radio">A. xxx</label>：
     label 里有 input，按 isLeafish 会被判成“非叶子”直接漏掉，所以单看一眼直接子元素 */
  const INLINE_NOISE = 'input, img, button, svg, use, br';

  function isTextish(el) {
    return Array.from(el.children).every(c => {
      try { return c.matches(INLINE_NOISE); } catch (e) { return false; }
    });
  }

  /* 不认 class，只认形状：叶子节点文字以 “A. / B、 / (C)” 开头 */
  function optionNodesOf(el) {
    const out = [];
    queryAllSafe(el, 'li, div, p, span, dd, tr, label').forEach(n => {
      if (!isLeafish(n) && !isTextish(n)) return;
      const t = tidy(n.textContent);
      if (t.length < 2 || t.length > 300) return;
      if (OPTION_TEXT.test(t)) out.push(n);
    });
    return out;
  }

  function dedupeNested(list, keepDeepest) {
    const uniq = Array.from(new Set(list));
    return uniq.filter(el => !uniq.some(o => {
      if (o === el) return false;
      return keepDeepest ? el.contains(o) : o.contains(el);
    }));
  }

  /* 把选项文字从整块里扣掉，剩下的当题干 */
  function stemFromBox(box, optNodes) {
    let full = textOf(box);
    optNodes.forEach(n => {
      const t = tidy(n.textContent);
      if (t) full = full.split(t).join(' ');
    });
    return tidy(full.replace(/(我的答案|正确答案|答案|参考答案|得分|答案解析|试题解析|解析)\s*[:：][\s\S]*$/, ''));
  }

  /* 结构推断：一个块里既有题干又有一串 A/B/C 选项，就当一道题。
     做法是先把“选项样”的叶子节点找出来，再往上数 6 层，谁数到 2~10 个选项谁就是题目块。
     这样不会对每个元素做一次 querySelectorAll，几千个 div 的页面也不会卡。 */
  function structuralContainers() {
    const leaves = queryAllSafe(document, 'li, p, div, span, dd, tr, label');
    const optLeaves = [];
    for (const n of leaves) {
      if (optLeaves.length >= 400) break;
      if (!isLeafish(n) && !isTextish(n)) continue;
      const t = tidy(n.textContent);
      if (t.length < 2 || t.length > 300) continue;
      if (OPTION_TEXT.test(t)) optLeaves.push(n);
    }
    if (optLeaves.length < 2) return [];

    const counts = new Map();
    optLeaves.forEach(n => {
      let p = n.parentElement;
      for (let d = 0; p && d < 6; d++, p = p.parentElement) {
        counts.set(p, (counts.get(p) || 0) + 1);
      }
    });

    const cands = [];
    counts.forEach((cnt, el) => {
      if (cnt < 2 || cnt > 10) return;
      const textLen = (el.textContent || '').length;
      if (textLen < 12 || textLen > 6000) return;
      cands.push({ el, score: cnt * 10 });
    });
    if (!cands.length) return [];

    cands.sort((a, b) => b.score - a.score);
    /* 先剔掉「只有选项、没有题干」的层——选项单独装在 <ul>/<ol> 里时最常见，
       再取最外层，否则题干被留在外层，整道题解析不出来 */
    /* 题干里出现两个以上「1. 2.」编号的，多半是把好几道题包在一起的外壳，别要 */
    const qMarks = s => (s.match(/(?:^|\s)\d{1,3}[.、．)）]/g) || []).length;
    const withStem = cands.filter(c => {
      const stem = tidy(stemFromBox(c.el, optionNodesOf(c.el)));
      return stem.length >= 4 && qMarks(stem) <= 1;
    });
    return dedupeNested(withStem.map(c => c.el), false).slice(0, 200);
  }

  function findContainers() {
    const selectorHits = {};
    const tries = [];
    KNOWN_SELECTORS.forEach(s => {
      const found = queryAllSafe(document, s);
      selectorHits[s] = found.length;
      if (!found.length) return;
      /* 同一个容器会被多个选择器重复命中（.questionLi 与 [class*=questionLi]），
         保留最内层；外层 .mark_item 这种包装块套着 4 道题，当成一道就会全部解析失败 */
      const list = dedupeNested(found, true);
      tries.push({ sel: s, list });
    });

    /* 哪个选择器真能解析出题目就用哪个，其次比题数。
       在线课程平台「作业详情」页踩过的坑：.mark_item 把 4 道题包成 1 个大块，解析直接全空 */
    let best = null, bestScore = -1;
    tries.forEach(t => {
      let parsed = 0;
      t.list.slice(0, 40).forEach(el => {
        try { if (parseBox(el, { course: '', section: '' })) parsed++; } catch (e) { /* 单块失败不影响比较 */ }
      });
      const score = parsed * 1000 + t.list.length;
      if (score > bestScore) { bestScore = score; best = t; }
    });
    if (best && bestScore >= 1000) return { containers: best.list, strategy: 'class选择器', selectorHits };

    const structural = structuralContainers();
    if (structural.length) return { containers: structural, strategy: '结构推断', selectorHits };

    /* 都解析不出题时，退回命中数量最多的那批，交给后续流程报错与诊断 */
    const fallback = tries.sort((a, b) => b.list.length - a.list.length)[0];
    return { containers: fallback ? fallback.list : [], strategy: fallback ? 'class选择器' : '', selectorHits };
  }

  function scanDocument(info) {
    let found;
    try {
      found = findContainers();
    } catch (e) {
      const d = makeDiag({ error: '查找题目容器出错：' + errText(e), hint: '页面 DOM 异常，刷新页面再试' });
      reportDiag(d);
      return { list: [], diag: d };
    }

    const out = [];
    const seen = new Set();
    let failed = 0;

    found.containers.forEach(box => {
      try {
        const q = parseBox(box, info);
        if (!q) { failed++; return; }
        /* 同一页里同一个容器被两个选择器命中时，靠归一化后的题干+选项认出来并丢掉后者 */
        const k = normKey(q.stem) + '#' + normKey(q.options.map(o => o.text).join('|'));
        if (seen.has(k)) return;
        seen.add(k);
        q.id = makeId(q);
        normalizeAnswer(q);
        out.push(q);
      } catch (e) {
        failed++;
        console.warn(TAG + ' 单题解析失败，已跳过：' + errText(e));
      }
    });

    const diag = makeDiag({
      strategy: found.strategy,
      selectorHits: found.selectorHits,
      containerCount: found.containers.length,
      questionCount: out.length,
      parseFailed: failed,
      mode: out.length ? 'dom' : '',
      hint: found.containers.length
        ? (out.length ? '' : '找到了容器却没解析出题干/选项，把「导出页面结构」的 JSON 发出来')
        : '未找到题目容器，请检查页面结构；确认是「已完成」的作业或章节测验，并把页面滚到底再试'
    });
    return { list: out, diag };
  }

  /* ---------------- 文本模式解析（DOM 选择器全失败时兜底）
   * 依据在线课程平台真实的已提交页面排版：
   *   49.[单选题]
   *   静滴去甲肾上腺素发生外漏,最佳的处理方式是（ ）
   *   A.局部注射局部麻醉药
   *   ...
   *   我的答案：C
   *   正确答案：C
   *   得分：2.0分
   * 只要页面上能看到这些字，就算 class 全改了也能抓下来。
   * ------------------------------------------------------------------ */
  function scanByText(info) {
    const body = document.body;
    /* innerText 会保留视觉换行，是首选；个别环境没有就退回 textContent */
    let raw = body ? (body.innerText || body.textContent || '') : '';
    if (!raw) return [];
    /* 答案信息和题干挤在同一行时先切开，否则答案会被吞进题干 */
    raw = raw.replace(/(我的答案|正确答案|参考答案|得分|答案解析|试题解析)(?=\s*[：:])/g, '\n$1');
    const lines = raw
      .replace(/\r/g, '')
      .split('\n')
      .map(l => l.replace(/[\u00a0\u3000]/g, ' ').trim())
      .filter(l => l !== '');

    const START = /^(\d{1,3})\s*[.．、]\s*[\[【]?\s*(单选题|多选题|判断题|填空题|简答题|论述题|分析题)\s*[\]】]?/;
    const OPT = /^([A-H])\s*[.．、]\s*(.+)$/;
    const blocks = [];
    let cur = null;
    let capturing = false;

    const push = () => {
      if (cur && cur.stem) blocks.push(cur);
      cur = null;
      capturing = false;
    };

    lines.forEach(line => {
      const s = line.match(START);
      if (s) {
        push();
        cur = {
          type: detectType(s[2]),
          stem: '',
          options: [],
          answer: '',
          myAnswer: '',
          score: '',
          explain: '',
          hasImage: false,
          images: []
        };
        const rest = line.slice(s[0].length).trim();
        if (rest) cur.stem = rest;
        return;
      }
      if (!cur) return;

      if (capturing) {
        cur.explain = (cur.explain ? cur.explain + ' ' : '') + line;
        return;
      }

      let m;
      if (/^(答案解析|解析|试题解析)\s*[:：]?/.test(line)) {
        cur.explain = line.replace(/^(答案解析|解析|试题解析)\s*[:：]?\s*/, '');
        capturing = true;
        return;
      }
      if ((m = line.match(/^我的答案\s*[:：]\s*(.*)$/))) { cur.myAnswer = m[1].trim(); return; }
      if ((m = line.match(/^正确答案\s*[:：]\s*(.*)$/))) { cur.answer = m[1].trim(); return; }
      if ((m = line.match(/^得分\s*[:：]\s*(.*)$/))) { cur.score = m[1].trim(); return; }
      if ((m = line.match(OPT))) {
        if (!cur.options.some(o => o.key === m[1])) {
          cur.options.push({ key: m[1], text: m[2].trim() });
        }
        return;
      }
      /* 还没出现选项、也没有答案信息 → 属于题干（题干可能跨多行） */
      if (!cur.options.length && !cur.answer && !/^(第\s*\d+\s*题|上一题|下一题)/.test(line)) {
        cur.stem = (cur.stem ? cur.stem + ' ' : '') + line;
      }
    });
    push();

    /* 清洗答案：只保留字母；判断/主观题保留原文 */
    return blocks
      .filter(b => b.stem.length >= 3 && (b.options.length >= 2 || b.answer))
      .map(b => {
        b.stem = b.stem
          .replace(/[（(]\s*[)）]\s*$/, '')
          .replace(/\s+/g, ' ')
          .trim();
        const keyLike = /^[A-Ha-h][A-Ha-h\s,，、]*$/;
        if (keyLike.test(b.answer)) b.answer = b.answer.replace(/[^A-Za-z]/g, '').toUpperCase();
        if (keyLike.test(b.myAnswer)) b.myAnswer = b.myAnswer.replace(/[^A-Za-z]/g, '').toUpperCase();
        if (b.type === 'judge') {
          const jmap = s => /^(对|正确|√|T|true)$/i.test(s) ? 'A' : /^(错|错误|×|F|false)$/i.test(s) ? 'B' : s;
          b.answer = jmap(b.answer);
          b.myAnswer = jmap(b.myAnswer);
        }
        if (!b.options.length && b.type === 'judge') {
          b.options.push({ key: 'A', text: '对' }, { key: 'B', text: '错' });
        }
        return {
          ...normalizeAnswer(b),
          id: makeId(b),
          course: info.course,
          section: info.section,
          frame: location.href.slice(0, 200),
          source: 'text',
          ts: Date.now()
        };
      });
  }

  /* ---------------- 答题卡（题号导航）模式 ----------------
     新版解析页/答题卡一次只渲染一道题，右侧一排 1..N 的方块用来切题。
     这里不认识 class，只认「同一个父节点下、一串纯数字的小方块」，逐个点开各抓一次。 */
  const wait = ms => new Promise(r => setTimeout(r, ms));

  function findPagerNav() {
    let nodes;
    try { nodes = queryAllSafe(document, 'a,button,li,dd,span,div'); } catch (e) { return []; }
    const groups = new Map();
    nodes.forEach(n => {
      if (n.children.length) return;
      const t = (n.textContent || '').trim();
      if (!/^\d{1,3}$/.test(t)) return;
      const no = +t;
      if (no < 1 || no > 200) return;
      let r;
      try { r = n.getBoundingClientRect(); } catch (e) { return; }
      if (!r || !r.width || !r.height) return;
      if (r.width > 80 || r.height > 80) return;   // 题号方块一般 20~50px
      const p = n.parentElement;
      if (!p) return;
      if (!groups.has(p)) groups.set(p, []);
      groups.get(p).push({ el: n, no });
    });
    let best = [];
    groups.forEach(arr => {
      const seen = new Set();
      const uniq = [];
      arr.forEach(x => { if (!seen.has(x.no)) { seen.add(x.no); uniq.push(x); } });
      if (uniq.length > best.length) best = uniq;
    });
    if (best.length < 3) return [];
    return best.sort((a, b) => a.no - b.no);
  }

  /* 页面正文指纹：只用来判断「点完题号正文有没有换」，不做解析 */
  /* 在线课程平台登录态一掉就会整页跳登录 / 统一认证，或者干脆只剩一个错误页。
     抓题时每翻一页都看一眼，命中就收手，别把已经抓到的题丢在半路 */
  function pageProblem() {
    const url = String(location.href || '');
    if (/passport\d*\.chaoxing|login|sso|authserver|统一身份认证/i.test(url)) return 'login';
    const body = document.body ? String(document.body.innerText || document.body.textContent || '') : '';
    const head = (document.title || '') + ' ' + body.slice(0, 300);
    if (/(ERR_|net::|无法访问此网站|连接已重置|网络连接错误)/i.test(head)) return 'network';
    if (/(请重新登录|请先登录|请登录|登录已失效|登录超时)/.test(head) && !document.querySelector('.questionLi,.TiMu,.mark_item')) return 'login';
    return '';
  }

  function sigOfBody() {
    let t = '';
    try { t = (document.body && (document.body.innerText || textOf(document.body))) || ''; } catch (e) { t = ''; }
    return t.replace(/\s+/g, '').slice(0, 1500);
  }

  /* scrollIntoView 在部分环境不存在，单独兜住；点击要补齐 pointer/mouse 全套事件，
     有的 SPA 只监听 mousedown 或 pointerdown，光 .click() 不换题 */
  /* 只读红线：答题卡题号有时会跟页脚按钮混在一起，点到「提交/保存/交卷」就完了。
     任何按钮文字命中这些词，一律不点；输入类控件也不碰。 */
  const DANGER_TEXT = /(提交|交卷|保存|确认|开始答题|重新答题|重做|删除)/;
  function isDangerous(el) {
    try {
      if (!el) return true;
      const tag = (el.tagName || '').toLowerCase();
      if (/^(input|textarea|select|form)$/.test(tag)) return true;
      const t = tidy(el.innerText || el.textContent || '').slice(0, 20);
      const parent = el.closest && el.closest('button,a,[role="button"],input[type="submit"]');
      const pt = parent ? tidy(parent.innerText || parent.textContent || '').slice(0, 20) : '';
      return DANGER_TEXT.test(t) || DANGER_TEXT.test(pt);
    } catch (e) {
      return true;   // 判断不了就当危险，宁可不点
    }
  }

  function tapEl(el) {
    if (isDangerous(el)) {
      console.warn(TAG + ' 已拦下一次危险点击：' + tidy(el && (el.textContent || '')).slice(0, 20));
      return false;
    }
    try { if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) { /* 滚不动不影响点击 */ }
    const o = { bubbles: true, cancelable: true, view: window };
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(t => {
      try {
        const M = /^pointer/.test(t) && window.PointerEvent ? window.PointerEvent : window.MouseEvent;
        el.dispatchEvent(new M(t, o));
      } catch (e) { /* 少一个事件也不要紧 */ }
    });
    return true;
  }

  async function waitChange(prev, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await wait(150);
      if (sigOfBody() !== prev) return true;
    }
    return false;
  }

  /* ---------------- 跟随模式：用户自己点题号/下一题，页面一变就收录 ----------------
     不依赖任何点击选择器，也不管页面是不是 isTrusted 校验，最笨但最稳 */
  let followMO = null, followTimer = 0, followSig = '', followGot = 0;

  function startFollow() {
    if (followMO) return true;
    followSig = sigOfBody();
    try {
      followMO = new MutationObserver(() => {
        clearTimeout(followTimer);
        followTimer = setTimeout(async () => {
          const sig = sigOfBody();
          if (sig === followSig) return;      // 倒计时之类的小改动不重复扫
          followSig = sig;
          if (scanning) return;
          try {
            const r = await runScan(false);
            if (r && r.added) {
              followGot += r.added;
              const el = panel && panel.getElementById('msg');
              if (el) el.textContent = `跟随收录中：刚新增 ${r.added} 题${r.blank ? `（${r.blank} 题暂无答案）` : ''}，本次已收 ${followGot} 题`;
              refreshCount();
            }
          } catch (e) { /* 跟随失败不能影响页面 */ }
        }, 900);
      });
      followMO.observe(document.body, { childList: true, subtree: true, characterData: true });
      return true;
    } catch (e) {
      followMO = null;
      return false;
    }
  }

  function stopFollow() {
    if (followMO) { try { followMO.disconnect(); } catch (e) { /* 已经断开 */ } }
    followMO = null;
    clearTimeout(followTimer);
  }

  /* 题号方块本身可能只是个装饰 span，真正挂点击的是 <li>/<a>/带 onclick 的祖先。
     按「自身 → 最近的 li/a/button/[role=button]/[onclick] → 父节点」依次试 */
  function tapTargets(el) {
    const out = [el];
    let up = null;
    try { up = el.closest && el.closest('li,a,button,[role="button"],[onclick]'); } catch (e) { up = null; }
    if (up && up !== el) out.push(up);
    const p = el.parentElement;
    if (p && p !== el && out.indexOf(p) < 0) out.push(p);
    return out.slice(0, 3);
  }

  async function crawlPager() {
    const nav = findPagerNav();
    if (nav.length < 2) return { error: '没找到答题卡题号，逐题抓取不适用' };
    const msgEl = () => (panel && panel.getElementById('msg'));
    const collected = [];
    const seen = new Set();
    const info = await getInfo();
    let stuck = 0;
    let timedOut = false;
    let aborted = false;
    let problem = '';                        // 'login' / 'network'：抓一半被风控或掉线
    const navList = nav.slice(0, 120);        // 极端情况（题号被误识别成上百个）封顶
    const deadline = Date.now() + 180000;     // 整轮最多 3 分钟，防卡死

    for (let i = 0; i < navList.length; i++) {
      if (Date.now() > deadline) { timedOut = true; break; }
      problem = pageProblem();
      if (problem) break;
      const el = msgEl();
      if (el) el.textContent = `答题卡逐题抓取 ${i + 1}/${navList.length}…`;
      const before = sigOfBody();
      /* 翻题前随机停 0.5–1 秒：连续快速点题号容易被当成脚本，页面也可能没渲染完 */
      if (i > 0) await wait(500 + Math.random() * 500);
      let moved = false;
      for (const t of tapTargets(navList[i].el)) {
        tapEl(t);
        moved = await waitChange(before, 1500);
        if (moved) break;
      }
      if (!moved && i > 0) {   // 第 1 题本来就显示着；第 2 题还点不动，说明题号不是开关
        problem = pageProblem();
        if (problem) break;    // 掉线导致点不动，按登录失效 / 网络波动处理，不算「题号是装饰」
        stuck++;
        aborted = true;
        break;
      }
      try {
        const r = scanDocument(info);
        (r.list || []).forEach(q => {
          const k = q.id || makeId(q);
          if (seen.has(k)) return;
          seen.add(k);
          collected.push(q);
        });
      } catch (e) {
        console.warn(TAG + ` 答题卡第 ${i + 1} 题抓取失败：` + errText(e));
      }
    }
    if (!problem) problem = pageProblem();
    /* 抓多少先落多少：中途掉线也不丢已抓到的题，下次重抓同 id / 同题干自动跳过 */
    if (!collected.length) {
      if (problem) return { error: problem === 'login'
        ? '检测到登录失效，请重新登录后再抓（已抓到的题不受影响）'
        : '检测到网络波动，请网络恢复后再抓（已抓到的题不受影响）' };
      return { error: '逐题翻页后仍没解析出题目，请导出页面结构' };
    }
    const r = await mergeToBank(collected);
    try { tapEl(nav[0].el); } catch (e) { /* 回不到第一题就算了 */ }
    return { total: collected.length, added: r.added, updated: r.updated, stuck, timedOut, aborted, problem, blank: collected.filter(q => !q.answer).length };
  }

  /* ---------------- 入库 ---------------- */
  async function mergeToBank(list) {
    if (!list.length) return { added: 0, updated: 0, total: 0 };
    list.forEach(normalizeAnswer);
    try {
      const store = await chrome.storage.local.get(BANK_KEY);
      const bank = store[BANK_KEY] || { courses: {}, updated: 0 };
    let added = 0;
    let updated = 0;
    list.forEach(q => {
      const c = (bank.courses[q.course] ||= { sections: {} });
      const arr = (c.sections[q.section] ||= []);
      const nk = normKey(q.stem);
      const lg = legacyId(q);
      /* 三道关认同一道题：新 id / 旧版 id / 归一化题干。
         最后一道是关键——老库里存的是旧 id，靠题干比对才能不重抓一遍就翻倍 */
      const old = arr.find(x => x.id === q.id || x.id === lg || normKey(x.stem) === nk);
      if (!old) {
        arr.push(q);
        added++;
        return;
      }
      /* 同一道题再次抓到时，把这次新拿到的字段补进去 */
      normalizeAnswer(old);
      let upgraded = false;
      if (!old.answer && q.answer) { old.answer = q.answer; upgraded = true; }
      if (!old.myAnswer && q.myAnswer) { old.myAnswer = q.myAnswer; upgraded = true; }
      if (!old.score && q.score) { old.score = q.score; upgraded = true; }
      if (!old.explain && q.explain) { old.explain = q.explain; upgraded = true; }
      if (!(old.images && old.images.length) && q.images && q.images.length) {
        old.images = q.images;
        old.hasImage = true;
        upgraded = true;
      }
      if (upgraded) updated++;
    });
    bank.updated = Date.now();
    await chrome.storage.local.set({ [BANK_KEY]: bank });
    return { added, updated, total: list.length };
    } catch (e) {
      console.warn(TAG + ' 写入题库失败：' + errText(e));
      return { added: 0, updated: 0, total: 0, error: '写入题库失败：' + errText(e) };
    }
  }

  async function bankCount() {
    try {
      const store = await chrome.storage.local.get(BANK_KEY);
      const bank = store[BANK_KEY];
      if (!bank) return 0;
      let n = 0;
      Object.values(bank.courses || {}).forEach(c =>
        Object.values(c.sections || {}).forEach(a => (n += a.length))
      );
      return n;
    } catch (e) {
      return 0;
    }
  }

  /* ---------------- 执行一次扫描 ---------------- */
  let scanning = false;
  async function runScan(silent) {
    if (scanning) return { added: 0, total: 0, busy: true };
    scanning = true;
    let diag = null;
    try {
      const info = await getInfo();
      const dom = scanDocument(info);
      diag = dom.diag;
      let list = dom.list;
      let mode = 'dom';

      if (!list.length) {
        try {
          list = scanByText(info);
          mode = 'text';
          diag.mode = 'text';
        } catch (e) {
          diag.error = '文本模式解析出错：' + errText(e);
          diag.hint = '把「导出页面结构」的 JSON 发出来';
        }
      }

      if (!list.length) {
        diag.questionCount = 0;
        if (diag.mode !== 'text') diag.mode = '';
        reportDiag(diag);
        return { added: 0, updated: 0, total: 0, info, mode, diag };
      }
      diag.questionCount = list.length;

      /* 一页只出来一两道、但页面上有答题卡题号时，直接把原因写清楚 */
      try {
        const pagerCount = findPagerNav().length;
        if (pagerCount >= 3) {
          diag.pagerCount = pagerCount;
          if (pagerCount > list.length) {
            diag.hint = `检测到答题卡共 ${pagerCount} 题，但本页只解析到 ${list.length} 题：这版页面一次只显示一道题，点「逐题抓取（答题卡）」可逐题翻页收录`;
          }
        }
      } catch (e) { /* 识别答题卡失败不影响正常抓取 */ }

      /* 没做过的题也收：答案留空，工作台标「未验证」、体检列「没有答案」，
         做完提交后再抓一次，mergeToBank 只补空答案，不会翻倍。
         只挡一种情况：整页既没答案、选项也不成形，那种多半是断句碎片。 */
      const blank = list.filter(q => !q.answer).length;
      if (silent && blank === list.length) {
        const shaped = list.filter(q =>
          (q.options && q.options.length >= 2) || q.hasImage || q.type === 'blank' || q.type === 'essay'
        ).length;
        if (!shaped) {
          diag.hint = '整页没解析出成形题目（没答案也没选项），已跳过不写库';
          reportDiag(diag);
          return { added: 0, updated: 0, total: list.length, blank, skipped: true, info, mode, diag };
        }
      }
      const r = await mergeToBank(list);
      reportDiag(diag);
      return { ...r, blank, info, mode, diag };
    } catch (e) {
      const d = makeDiag({
        error: '扫描中断：' + errText(e),
        hint: '若是「Extension context invalidated」，刷新页面即可；否则把这条报错发给豆包'
      });
      reportDiag(d);
      return { added: 0, total: 0, error: d.error, diag: d };
    } finally {
      scanning = false;
    }
  }

  /* ---------------- 顶层：面板 ---------------- */
  let panel = null;

  /* 面板只是辅助，建不出来也不能让抓取停摆 */
  function buildPanel() {
    if (panel) return panel;
    try {
      return buildPanelInner();
    } catch (e) {
      console.warn(TAG + ' 面板创建失败（不影响抓取，用扩展图标看统计）：' + errText(e));
      return null;
    }
  }

  function buildPanelInner() {
    /* 重复注入（popup 的「显示题库按钮」）不能叠出两个面板 */
    const exist = document.getElementById('tk-panel-host');
    if (exist && exist.shadowRoot) {
      panel = exist.shadowRoot;
      return panel;
    }
    const host = document.createElement('div');
    host.id = 'tk-panel-host';
    host.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;font:13px/1.5 -apple-system,"Microsoft YaHei",sans-serif;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        .wrap{display:flex;flex-direction:column;align-items:flex-end;gap:8px}
        .btn{border:0;border-radius:8px;padding:9px 14px;background:#2b6cf6;color:#fff;cursor:pointer;font-size:13px;box-shadow:0 4px 14px rgba(43,108,246,.35)}
        .btn:hover{background:#1d5bd8}
        .card{background:#fff;border:1px solid #e3e7ee;border-radius:12px;padding:12px;width:262px;box-shadow:0 10px 30px rgba(0,0,0,.12);display:none}
        .card.on{display:block}
        .hd{font-weight:600;margin-bottom:8px;color:#1a1a1a}
        .cnt{color:#2b6cf6;font-weight:700}
        .row{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
        .sm{border:1px solid #dfe4ec;background:#f7f9fc;border-radius:6px;padding:6px 10px;cursor:pointer;font-size:12px;color:#333}
        .sm:hover{background:#eef3fc;border-color:#b9cdf8}
        .msg{margin-top:8px;font-size:12px;color:#666;min-height:16px;line-height:1.5}
        .close{float:right;cursor:pointer;color:#999;font-size:12px}
        .tog{display:flex;align-items:center;gap:6px;margin-top:8px;font-size:12px;color:#666}
        .sign{margin-top:8px;text-align:right;line-height:1}
        .sign img{height:20px;vertical-align:middle;opacity:.8}
        .sign .fb{font-family:"华文行楷","STXingkai","楷体",serif;font-size:18px;color:#1a1a1a;opacity:.75}
      </style>
      <div class="wrap">
        <div class="card" id="card">
          <div class="hd"><span class="close" id="x">收起</span>Local Quiz Helper</div>
          <div>已收录：<span class="cnt" id="cnt">0</span> 题</div>
          <div class="tog"><input type="checkbox" id="auto" checked /><label for="auto">打开页面自动抓取</label></div>
          <div class="tog"><input type="checkbox" id="follow" /><label for="follow">跟随模式（我点下一题，自动收录）</label></div>
          <div class="row">
            <button class="sm" id="one">只抓当前这题</button>
            <button class="sm" id="grab">抓取本页（含子框架）</button>
          </div>
          <div class="row">
            <button class="sm" id="pager" style="display:none">逐题抓取（答题卡）</button>
            <button class="sm" id="debug">导出页面结构</button>
          </div>
          <div class="msg" id="msg"></div>
          <div class="sign" id="sign"></div>
        </div>
        <button class="btn" id="toggle">题库</button>
      </div>`;
    document.documentElement.appendChild(host);
    panel = root;

    const $ = id => root.getElementById(id);

    /* 「题库」按钮可拖动：分屏或工作台窗口挡住右下角时，拖开就行；位置记在本机 */
    let drag = null, justDragged = false;
    try {
      const p = JSON.parse(localStorage.getItem('tk_panel_pos') || 'null');
      if (p && Number.isFinite(p.left) && Number.isFinite(p.top)) {
        host.style.right = 'auto';
        host.style.bottom = 'auto';
        host.style.left = Math.max(4, Math.min(window.innerWidth - 80, p.left)) + 'px';
        host.style.top = Math.max(4, Math.min(window.innerHeight - 44, p.top)) + 'px';
      }
    } catch (e) { /* 存坏了就按默认右下角 */ }
    $('toggle').addEventListener('pointerdown', e => {
      const r = host.getBoundingClientRect();
      drag = { x: e.clientX, y: e.clientY, l: r.left, t: r.top, moved: false };
    });
    $('toggle').addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      drag.moved = true;
      justDragged = true;
      host.style.right = 'auto';
      host.style.bottom = 'auto';
      host.style.left = Math.max(4, Math.min(window.innerWidth - 70, drag.l + dx)) + 'px';
      host.style.top = Math.max(4, Math.min(window.innerHeight - 40, drag.t + dy)) + 'px';
    });
    $('toggle').addEventListener('pointerup', () => {
      if (drag && drag.moved) {
        const r = host.getBoundingClientRect();
        try { localStorage.setItem('tk_panel_pos', JSON.stringify({ left: r.left, top: r.top })); } catch (e) { /* 存不了就下次回默认位置 */ }
      }
      drag = null;
    });

    $('toggle').onclick = () => {
      if (justDragged) { justDragged = false; return; }
      $('card').classList.toggle('on');
      refreshCount();
    };
    /* 双击按钮回到右下角，拖丢了也能找回来 */
    $('toggle').ondblclick = () => {
      try { localStorage.removeItem('tk_panel_pos'); } catch (e) { /* 无所谓 */ }
      host.style.left = 'auto';
      host.style.top = 'auto';
      host.style.right = '16px';
      host.style.bottom = '16px';
    };
    $('x').onclick = () => $('card').classList.remove('on');

    chrome.storage.local.get(AUTO_KEY).then(s => {
      $('auto').checked = s[AUTO_KEY] !== false;
    });
    $('auto').onchange = e => chrome.storage.local.set({ [AUTO_KEY]: e.target.checked });

    /* 署名：优先用项目里的「镱」花体 PNG（墨黑，浅色卡片用）；加载不到就退回华文行楷文字 */
    (() => {
      const box = $('sign');
      const img = document.createElement('img');
      img.alt = '镱';
      img.onerror = () => {
        box.innerHTML = '';
        const t = document.createElement('span');
        t.className = 'fb';
        t.textContent = '镱';
        box.appendChild(t);
      };
      img.src = chrome.runtime.getURL('assets/sign-yi.png');
      box.appendChild(img);
    })();

    /* 跟随模式：勾上后不用点任何抓取按钮，用户自己翻题，页面一变就收录 */
    chrome.storage.local.get(FOLLOW_KEY).then(s => {
      const on = !!s[FOLLOW_KEY];
      $('follow').checked = on;
      if (on && startFollow()) $('msg').textContent = '跟随模式已开：点下一题就会自动收录';
    });
    $('follow').onchange = e => {
      const on = e.target.checked;
      chrome.storage.local.set({ [FOLLOW_KEY]: on });
      if (on) {
        followGot = 0;
        $('msg').textContent = startFollow() ? '跟随模式已开：点下一题就会自动收录' : '跟随模式启动失败，改用「只抓当前这题」';
      } else {
        stopFollow();
        $('msg').textContent = `跟随模式已关，本次跟随收录了 ${followGot} 题`;
      }
    };

    /* 只抓当前这一题：不翻页、不点击，纯读当前渲染的内容 */
    $('one').onclick = async () => {
      $('msg').textContent = '抓取当前这题…';
      try {
        const r = await runScan(false);
        if (r.error) { $('msg').textContent = '出错了：' + r.error; return; }
        let total = 0;
        try { total = await bankCount(); } catch (e) { /* 读不到总数就不显示 */ }
        const done = r.added ? `新增 ${r.added} 题` : (r.updated ? `补全 ${r.updated} 题` : '这题题库里已经有，没重复添加');
        const noAns = r.total && r.blank ? '，暂无答案（按「无答案」入库）' : '';
        $('msg').textContent = `当前这题：${r.total ? '解析到 1 题，' + done + noAns : '没解析到题目，换个页面或导出结构'}；题库共 ${total} 题`;
        refreshCount();
      } catch (e) {
        $('msg').textContent = '抓取出错：' + errText(e);
      }
    };

    $('grab').onclick = async () => {
      $('msg').textContent = '扫描中…';
      try {
        const r = await runScan(false);
        /* 广播给子框架，它们各自扫自己那份 */
        await chrome.storage.local.set({ [PING_KEY]: Date.now() });
        if (r.busy) { $('msg').textContent = '正在扫描，稍等一下再点'; return; }
        if (r.error) {
          $('msg').textContent = `扫描出错：${r.error}`;
          return;
        }
        setTimeout(async () => {
          let total = 0;
          try { total = await bankCount(); } catch (e) { /* 存储读不到就不显示总数 */ }
          const extra = r.skipped
            ? '（整页没解析出成形题目，已跳过）'
            : (r.blank ? `（其中 ${r.blank} 题暂无答案，已按「无答案」入库；只读抓取，未点保存/提交）` : '');
          const how = r.mode === 'text' ? '［文本模式］' : '';
          const why = r.total ? '' : '（未找到题目容器，请检查页面结构）';
          const pagerN = refreshPager();
          const pagerTip = pagerN >= 3 && pagerN > r.total
            ? `；检测到答题卡共 ${pagerN} 题，点「逐题抓取」逐页收录`
            : '';
          $('msg').textContent = `本页 ${r.total} 题${how}${why}，新增 ${r.added} 题${r.updated ? `，补全 ${r.updated} 题` : ''}${extra}${pagerTip}；题库共 ${total} 题`;
          refreshCount();
        }, 1400);
      } catch (e) {
        $('msg').textContent = '扫描出错：' + errText(e);
      }
    };

    /* 答题卡题号检测：≥3 个才显示「逐题抓取」，避免普通页面上乱冒按钮 */
    const refreshPager = () => {
      const btn = $('pager');
      if (!btn) return 0;
      let n = 0;
      try { n = findPagerNav().length; } catch (e) { n = 0; }
      btn.style.display = n >= 3 ? '' : 'none';
      btn.textContent = n >= 3 ? `逐题抓取（答题卡 ${n} 题）` : '逐题抓取（答题卡）';
      return n;
    };

    $('pager').onclick = async () => {
      const n = findPagerNav().length;
      if (!n) { $('msg').textContent = '没找到答题卡题号'; return; }
      if (!confirm(`将依次点开右侧 ${n} 个题号，每题抓一次（只读，不会答题也不会交卷），大约 ${Math.ceil(n * 0.8)} 秒，中途别关页面。继续？`)) return;
      $('msg').textContent = '逐题抓取中，先别动页面…';
      try {
        const r = await crawlPager();
        if (r.error) { $('msg').textContent = r.error; return; }
        let total = 0;
        try { total = await bankCount(); } catch (e) { /* 读不到总数不影响结果 */ }
        const warn = r.aborted
          ? '（题号点了不换题，这版答题卡多半只是状态显示：勾「跟随模式」，自己点下一题就会自动收录）'
          : ((r.stuck ? `（有 ${r.stuck} 题点开没变化，可能是同一题或加载太慢，建议再点一次）` : '') + (r.timedOut ? '（到 3 分钟上限提前收工，剩下的可再点一次）' : ''));
        $('msg').textContent = r.problem
          ? `已抓取 ${r.total} 题，检测到${r.problem === 'login' ? '登录失效' : '网络波动'}，请重新登录后继续抓取，插件会自动跳过已有题目`
          : `逐题抓取完成：本页 ${r.total} 题，新增 ${r.added} 题${r.updated ? `，补全 ${r.updated} 题` : ''}${r.blank ? `（${r.blank} 题暂无答案）` : ''}；题库共 ${total} 题${warn}`;
        if (r.problem) {
          refreshCount();
          return;
        }
        if (r.aborted && !followMO && startFollow()) {   // 点不动就直接切到跟随模式，省得再解释一遍
          $('follow').checked = true;
          chrome.storage.local.set({ [FOLLOW_KEY]: true });
        }
        refreshCount();
        refreshPager();
      } catch (e) {
        $('msg').textContent = '逐题抓取出错：' + errText(e);
      }
    };
    refreshPager();

    $('debug').onclick = () => {
      const containers = [];
      ['.questionLi', '.TiMu', '.singleQuesId', '.question'].forEach(s =>
        queryAllSafe(document, s).forEach(el => {
          if (containers.length < 3) containers.push(el.outerHTML.slice(0, 4000));
        })
      );
      const frames = Array.from(document.querySelectorAll('iframe')).map(f => f.src).filter(Boolean);
      let structural = -1;
      try { structural = structuralContainers().length; } catch (e) { structural = -1; }
      const dump = {
        url: location.href,
        title: document.title,
        pageInfo: pageInfoLocal(),
        扫描策略: lastDiag ? lastDiag.strategy : '（本次还没扫过）',
        最近诊断: lastDiag,
        已知选择器命中: lastDiag ? lastDiag.selectorHits : null,
        结构推断候选数: structural,
        iframe数量: frames.length,
        iframe地址: frames.slice(0, 10),
        提示: frames.length ? '题目可能在 iframe 里，请在具体测验页再点一次导出' : '',
        答题卡: (() => {
          try {
            return findPagerNav().slice(0, 8).map(x => ({
              题号: x.no,
              标签: x.el.tagName,
              class: String(x.el.className || '').slice(0, 120),
              id: String(x.el.id || ''),
              父节点: x.el.parentElement ? x.el.parentElement.tagName + '.' + String(x.el.parentElement.className || '').slice(0, 120) : '',
              有onclick: !!x.el.onclick,
              元素HTML: (x.el.outerHTML || '').slice(0, 300),
              父节点HTML: x.el.parentElement ? (x.el.parentElement.outerHTML || '').slice(0, 800) : ''
            }));
          } catch (e) { return String(e); }
        })(),
        样本HTML: containers,
        正文片段: document.body ? (document.body.innerText || '').slice(0, 3000) : ''
      };
      const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'tk-页面结构-' + Date.now() + '.json';
      a.click();
      $('msg').textContent = '已导出';
    };

    setTimeout(refreshCount, 300);
    return root;
  }

  async function refreshCount() {
    if (!panel) return;
    const el = panel.getElementById('cnt');
    if (el) el.textContent = await bankCount();
  }

  /* ---------------- 跨 frame 触发 ---------------- */
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch[PING_KEY]) {
      runScan(false).then(r => {
        if (IS_TOP && r.total) refreshCount();
      });
    }
    if (ch[BANK_KEY] && IS_TOP) refreshCount();
    /* 工作台「题目预览」：只读扫描，结果写到按 frame 分开的键里，由工作台汇总 */
    if (ch[PREVIEW_REQ]) {
      const rid = ch[PREVIEW_REQ].newValue && ch[PREVIEW_REQ].newValue.id;
      if (!rid) return;
      (async () => {
        try {
          const info = await getInfo();
          const dom = scanDocument(info);
          let list = dom.list;
          let mode = 'dom';
          let diag = dom.diag;
          if (!list.length) {
            try {
              list = scanByText(info);
              mode = 'text';
              diag.mode = 'text';
            } catch (e) {
              diag.error = '文本模式解析出错：' + errText(e);
            }
          }
          diag.questionCount = list.length;
          reportDiag(diag);
          await chrome.storage.local.set({
            [`tk_preview_${rid}_${FRAME_TOKEN}`]: { list, mode, info, url: location.href, diag }
          });
        } catch (e) {
          reportDiag(makeDiag({ error: '预览扫描失败：' + errText(e) }));
          try {
            await chrome.storage.local.set({
              [`tk_preview_${rid}_${FRAME_TOKEN}`]: { list: [], mode: 'dom', error: errText(e) }
            });
          } catch (e2) { /* 存储不可用时只能放弃这次预览 */ }
        }
      })();
    }
  });

  /* ---------------- 启动 ---------------- */
  if (IS_TOP) {
    /* 应答子框架的课程/章节询问 */
    window.addEventListener('message', e => {
      if (e.data && e.data.__tkNeedInfo && e.source) {
        try { e.source.postMessage({ __tkInfo: pageInfoLocal() }, '*'); } catch (err) {}
      }
    });
  }

  /* 全站注入：先判断这页像不像题目页。不像就不建面板、也不自动扫，
     免得每个网页右下角都挂个按钮，也免得把网页正文当题目收进题库 */
  const PLATFORM_HOST = /(^|\.)(chaoxing\.com|chaoxing\.cn|edu\.cn|zhihuishu\.com|icourse163\.org|xuetangx\.com|yuketang\.cn|mosoteach\.cn|icve\.com\.cn|smartedu\.cn)$/i;

  function looksLikeQuiz() {
    try {
      if (PLATFORM_HOST.test(location.hostname)) return true;
      const n = document.querySelectorAll('input[type="radio"],input[type="checkbox"]').length;
      if (n < 4) return false;
      const t = ((document.body && document.body.innerText) || '').slice(0, 20000);
      return /(单选题|多选题|判断题|填空题|简答题|第\s*\d+\s*题)/.test(t);
    } catch (e) {
      return false;
    }
  }

  const boot = async () => {
    try {
      const firstRun = !window.__tkBooted;
      window.__tkBooted = true;
      const forced = window.__tkForcePanel === true;
      const quiz = forced || looksLikeQuiz();
      if (IS_TOP && quiz) buildPanel();
      if (!firstRun || !quiz) return;   // 重复注入只补面板；非题目页什么都不做
      const s = await chrome.storage.local.get(AUTO_KEY);
      if (s[AUTO_KEY] === false) return;
      setTimeout(() => {
        runScan(true).then(r => {
          if (!IS_TOP) return;
          if (r.added || r.updated) {
            refreshCount();
            const msg = panel && panel.getElementById('msg');
            if (msg) msg.textContent = `已自动收录 ${r.added} 题${r.updated ? `，补全 ${r.updated} 题` : ''}${r.blank ? `（${r.blank} 题暂无答案）` : ''}`;
          }
        }).catch(e => console.warn(TAG + ' 自动抓取失败：' + errText(e)));
      }, 1500);
    } catch (e) {
      console.warn(TAG + ' 初始化失败（扩展可能刚被重载，刷新页面就好）：' + errText(e));
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  /* 兜底：本脚本自己抛的错不让它静默消失，至少在控制台留一行可读的话 */
  window.addEventListener('error', e => {
    if (e && e.message) console.warn(TAG + ' 未捕获错误：' + e.message);
  });
  window.addEventListener('unhandledrejection', e => {
    console.warn(TAG + ' 未处理的 Promise 拒绝：' + errText(e && e.reason));
  });
})();


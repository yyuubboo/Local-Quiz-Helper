'use strict';

/* ================= 导入：文件 -> 文本 -> 题目 =================
   支持 .pdf / .docx / .doc(HTML 版) / .txt / .md / .csv
   扫描版 PDF 没有文字层，只能靠粘贴文本走同一条解析管线。
*/

const IMP = {
  raw: '',          // 文件读出来的原始文本
  cleaned: '',      // 清洗后（进编辑区的那份）
  list: [],
  lastErr: ''
};

const TK = () => window.TK;

const RE_TYPES = '单选题|多选题|判断题|填空题|简答题|论述题|分析题|名词解释|不定项选择题|多项选择题|单项选择题|是非题';
const RE_NUM = /^\s*(?:第\s*)?(\d{1,3})\s*[.、．,，)）:：]\s*/;
const RE_BRACKET = /^\s*(\d{1,3})\s*[\[【(（]\s*(单选题|多选题|判断题|填空题|简答题|论述题|分析题|不定项选择题|多项选择题|单项选择题|是非题)\s*[\]】)）]/;
const RE_DI = /^\s*第\s*(\d{1,3})\s*题\s*[.、．:：]?\s*/;
const RE_TYPE_INLINE = new RegExp('[\\[【(（]\\s*(' + RE_TYPES + ')\\s*[\\]】)）]');
const RE_OPT = /^\s*[（(]?([A-H])\s*[）).、．:：,，]\s*(.*)$/;
const RE_OPT_SPACE = /^\s*([A-H])\s+(\S.*)$/;
const RE_ANS = /^\s*[\[【(（]?\s*(?:正确|参考|标准|你的)?\s*答案\s*[\]】)）]?\s*[:：]?\s*(.*)$/;
const RE_MINE = /^\s*[\[【(（]?\s*(?:我的|考生|学生|您)\s*答案\s*[\]】)）]?\s*[:：]?\s*(.*)$/;
const RE_SCORE = /^\s*[\[【(（]?\s*得\s*分\s*[\]】)）]?\s*[:：]?\s*([\d.]+)/;
const RE_EXP = /^\s*[\[【(（]?\s*(?:答案解析|试题解析|题目解析|解析)\s*[\]】)）]?\s*[:：]?\s*(.*)$/;
const RE_PAGENO = /^\s*[-—–－]?\s*\d{1,4}\s*[-—–－]?\s*$/;
const RE_HEADER = /^\s*(第\s*\d+\s*页|共\s*\d+\s*页|Page\s*\d+)/i;

/* 隐私字段：姓名 / 学号 / 班级 / 考试时间 等。导入的 PDF、Word 里常带表头，
   直接剔掉整行；同一行内联出现的也一并抹掉，避免跟着题干进题库。 */
const PRIVATE_LABEL = '姓名|学号|班级|班级名称|所在班级|学院|专业|考试时间|考试日期|答题时间|提交时间|交卷时间|剩余时间|准考证号|考生姓名|手机号|手机号码|身份证号|身份证号码';
const RE_PRIV_LINE = new RegExp('^\\s*(?:' + PRIVATE_LABEL + ')\\s*[:：]');
const RE_PRIV_INLINE = new RegExp('(?:' + PRIVATE_LABEL + ')\\s*[:：]\\s*[^\\s，,；;|。]{0,24}', 'g');

const TYPE_MAP = [
  [/不定项|多项选择/, 'multi'],
  [/多项选择/, 'multi'],
  [/单项选择|单选/, 'single'],
  [/判断|是非/, 'judge'],
  [/填空/, 'blank'],
  [/简答|论述|问答|名词解释|分析/, 'essay']
];

function typeFromWord(word) {
  const w = String(word || '');
  for (const [re, t] of TYPE_MAP) if (re.test(w)) return t;
  return '';
}

function cleanInline(s) {
  return String(s == null ? '' : s)
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .replace(/[\u00a0\u3000]/g, ' ')
    .replace(/\t/g, ' ')
    .replace(/ {2,}/g, ' ')
    // 汉字之间、标点前后的孤立空格（Word 两端对齐导出 PDF 的典型毛病）
    .replace(/([\u4e00-\u9fa5])\s+(?=[\u4e00-\u9fa5])/g, '$1')
    .replace(/\s+(?=[，。；：？！、）】」》”’])/g, '')
    .replace(/([（【「《“‘])\s+/g, '$1')
    .trim();
}

/* ---------- 1. 文本清洗：去掉 PDF/Word 的断行与多余空白 ---------- */
/* 整行都是「姓名：张三」这类字段就丢掉；夹在题干里的字段就地抹掉 */
function scrubPrivate(text) {
  return String(text || '')
    .split('\n')
    .map(line => cleanInline(line))
    .filter(line => line && !RE_PRIV_LINE.test(line))
    .map(line => line.replace(RE_PRIV_INLINE, ' ').replace(/ {2,}/g, ' ').trim())
    .join('\n');
}

function normalizeText(raw) {
  const lines = scrubPrivate(String(raw || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' '))
    .split('\n')
    .filter(l => {
      if (!l) return false;
      if (RE_PAGENO.test(l) || RE_HEADER.test(l)) return false;
      return true;
    });

  const merged = [];
  const endsSentence = /[。？！；：:;!?]$/;
  lines.forEach(line => {
    const isStart = RE_NUM.test(line) || RE_BRACKET.test(line) || RE_DI.test(line);
    const isOpt = RE_OPT.test(line) || RE_OPT_SPACE.test(line);
    const isMeta = RE_ANS.test(line) || RE_MINE.test(line) || RE_SCORE.test(line) || RE_EXP.test(line);
    const prev = merged[merged.length - 1];
    if (!isStart && !isOpt && !isMeta && prev && !isStartLine(prev) && !endsSentence.test(prev) && !/[A-H]\s*[.、．)）]$/.test(prev)) {
      // 上一行没结束 -> 接着上一行（PDF 硬换行）
      const glue = /[A-Za-z0-9]$/.test(prev) && /^[A-Za-z0-9]/.test(line) ? ' ' : '';
      merged[merged.length - 1] = prev + glue + line;
      return;
    }
    merged.push(line);
  });

  function isStartLine(l) {
    return RE_NUM.test(l) || RE_BRACKET.test(l) || RE_DI.test(l);
  }

  // 选项被挤在同一行时拆开：A.xxx B.xxx
  return merged
    .map(l => l.replace(/\s+(?=[A-H]\s*[.、．)）]\s*\S)/g, '\n'))
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/* ---------- 2. 文本 -> 题目 ---------- */
function splitAnswerLetter(s) {
  const t = String(s || '').trim();
  const m = t.match(/^[（(]?\s*([A-Ha-h])\s*[)）.、．:：]?\s*/);
  if (!m) return '';
  // 只有形如 “C”“C.”“C、xxx” 才当选项字母，避免把 “AB 型血” 误判
  if (/^[A-Ha-h]$/.test(t) || /^[（(]?[A-Ha-h][)）.、．:：]/.test(t)) return m[1].toUpperCase();
  return '';
}

function normJudge(s) {
  const t = String(s || '').trim().replace(/[。.]$/, '');
  if (/^(对|正确|是|√|✓|T|true|True)$/i.test(t)) return 'A';
  if (/^(错|错误|否|×|✗|F|false|False)$/i.test(t)) return 'B';
  return '';
}

function normLetters(s) {
  const up = String(s || '').toUpperCase().replace(/[^A-H]/g, '');
  return [...up].sort().join('');
}

function looksJudgeOptions(opts) {
  if (opts.length !== 2) return false;
  const a = opts[0].text.trim(), b = opts[1].text.trim();
  return /^(对|正确|是|√|T)$/i.test(a) && /^(错|错误|否|×|F)$/i.test(b);
}

function parseQuestions(text) {
  const lines = scrubPrivate(text).split('\n');
  const list = [];
  let cur = null;
  let mode = ''; // 'explain' 时后续行都算解析
  let pendingCase = ''; // 题前的病例/材料，挂到下一题

  const push = () => {
    if (!cur) return;
    finalize(cur, list);
    cur = null;
    mode = '';
  };

  const ensure = () => cur || (cur = blankQ());

  lines.forEach(raw => {
    const line = raw.trim();
    if (!line) return;

    // 新题
    const bm = line.match(RE_BRACKET);
    const dm = line.match(RE_DI);
    const nm = !bm && !dm && line.match(RE_NUM);
    if (bm || dm || nm) {
      const numMrg = bm || dm || nm;
      const rest = line.slice(numMrg[0].length).trim();
      // “2020年…” 这类被误判的数字开头，退回正文
      if (cur && rest && !bm && !dm && !/[\u4e00-\u9fa5A-Za-z]/.test(rest.slice(0, 1)) === false && rest.length > 40 && /^\d{3,}$/.test((nm && nm[1]) || '')) {
        // 三位以上纯数字开头更可能是年份/编号，不做切题
      } else {
        push();
        cur = blankQ();
        const tm = line.match(RE_TYPE_INLINE);
        if (tm) cur.type = typeFromWord(tm[1]);
        cur.stem = rest.replace(RE_TYPE_INLINE, '').trim();
        if (pendingCase) {
          cur.stem = pendingCase + cur.stem;
          pendingCase = '';
        }
        return;
      }
    }

    if (!cur) {
      // 病例/材料类引言：攒着挂到下一道题
      if (/^(病例|案例|资料|背景|材料|患者|某男|某女|男性|女性)/.test(line) && !RE_OPT.test(line)) {
        pendingCase = (pendingCase ? pendingCase : '') + line + ' ';
        return;
      }
      const tm0 = line.match(RE_TYPE_INLINE);
      if (!tm0 && !RE_OPT.test(line)) return;
      cur = blankQ();
      if (pendingCase) cur.stem = pendingCase;
      pendingCase = '';
    }

    if (mode === 'explain') {
      if (/^(病例|案例|资料|背景|材料|患者|某男|某女|男性|女性)/.test(line)) {
        mode = '';
        pendingCase = line + ' ';
        return;
      }
      cur.explain = (cur.explain ? cur.explain + ' ' : '') + line;
      return;
    }

    let m;
    if ((m = line.match(RE_EXP))) {
      cur.explain = m[1].trim();
      mode = 'explain';
      return;
    }
    if ((m = line.match(RE_MINE))) { cur.myAnswer = m[1].trim(); return; }
    if ((m = line.match(RE_ANS))) {
      // “答案解析”已被上面拦掉；“答案：”后面的内容可能为空（下一行才是答案）
      if (m[1].trim()) cur.answer = m[1].trim();
      else mode = 'answerNext';
      return;
    }
    if ((m = line.match(RE_SCORE))) { cur.score = m[1]; return; }
    if ((m = line.match(RE_OPT)) && m[2].trim()) {
      cur.options.push({ key: m[1].toUpperCase(), text: m[2].trim() });
      return;
    }
    if (cur.options.length >= 2 && (m = line.match(RE_OPT_SPACE))) {
      cur.options.push({ key: m[1].toUpperCase(), text: m[2].trim() });
      return;
    }
    if (mode === 'answerNext') { cur.answer = line; mode = ''; return; }

    // 续行：选项还没出现就补题干，否则补最后一个选项
    if (!cur.options.length) {
      const tm = line.match(RE_TYPE_INLINE);
      if (tm && !cur.type) cur.type = typeFromWord(tm[1]);
      cur.stem = (cur.stem ? cur.stem + ' ' : '') + line.replace(RE_TYPE_INLINE, '').trim();
    } else {
      const last = cur.options[cur.options.length - 1];
      const glue = /[A-Za-z0-9]$/.test(last.text) && /^[A-Za-z0-9]/.test(line) ? ' ' : '';
      last.text = last.text + glue + line;
    }
  });
  push();

  // 无题号、整段只有题干+答案的情况：按“答案”切块兜底
  if (!list.length) {
    const chunks = String(text).split(/\n(?=\s*[\[【(（]?\s*(?:正确|参考|标准)?\s*答案\s*[:：])/);
    if (chunks.length > 1) return parseQuestions(chunks.map(c => c.trim()).filter(Boolean).join('\n\n'));
  }
  return list;
}

function blankQ() {
  return { type: '', stem: '', options: [], answer: '', myAnswer: '', score: '', explain: '', hasImage: false, images: [] };
}

function finalize(q, out) {
  const stem = cleanInline(q.stem).replace(/^(病例|案例|资料|背景|材料)\s*[：:]\s*/, '【$1】');
  if (!stem || stem.length < 2) return;

  q.options = q.options
    .map(o => ({ key: o.key, text: cleanInline(o.text) }))
    .filter(o => o.text)
    .sort((a, b) => a.key.localeCompare(b.key));

  // 题干里塞了题型标记
  if (!q.type) {
    const tm = stem.match(RE_TYPE_INLINE);
    if (tm) q.type = typeFromWord(tm[1]);
    else if (/^[\(（]?\s*多选/.test(stem)) q.type = 'multi';
    else if (/^[\(（]?\s*判断/.test(stem)) q.type = 'judge';
  }

  const rawAns = String(q.answer || '').trim();
  if (!q.type) {
    if (looksJudgeOptions(q.options)) q.type = 'judge';
    else if (q.options.length >= 2) q.type = normLetters(rawAns).length > 1 ? 'multi' : 'single';
    else if (normJudge(rawAns)) q.type = 'judge';
    else if (normLetters(rawAns)) q.type = 'single';
    else q.type = rawAns ? 'essay' : 'single';
  }

  if (q.type === 'judge') {
    const j = normJudge(rawAns) || splitAnswerLetter(rawAns);
    q.answer = j;
    if (!q.options.length) q.options = [{ key: 'A', text: '对' }, { key: 'B', text: '错' }];
  } else if (q.type === 'single' || q.type === 'multi') {
    const letters = normLetters(rawAns) || splitAnswerLetter(rawAns);
    q.answer = letters || '';
  } else {
    q.answer = rawAns;
  }

  if (q.type === 'judge') {
    const mj = normJudge(q.myAnswer) || splitAnswerLetter(q.myAnswer);
    if (mj) q.myAnswer = mj;
  }

  q.stem = stem;
  q.source = 'import';
  q.ts = Date.now();
  q.id = hashId(q.stem + '|' + q.options.map(o => o.key + o.text).join('|'));
  out.push(q);
}

function hashId(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return 'q' + (h >>> 0).toString(36) + s.length.toString(36);
}

/* ---------- 3. 文件读取 ---------- */
function decodeBytes(buf) {
  const u8 = new Uint8Array(buf);
  const utf8 = new TextDecoder('utf-8').decode(u8);
  const bad = (utf8.match(/\uFFFD/g) || []).length;
  if (bad <= 2 + utf8.length / 2000) return utf8;
  for (const enc of ['gbk', 'gb18030', 'big5']) {
    try {
      const alt = new TextDecoder(enc).decode(u8);
      if ((alt.match(/\uFFFD/g) || []).length < bad) return alt;
    } catch (e) { /* 浏览器不支持该编码就算了 */ }
  }
  return utf8;
}

async function readDocx(buf) {
  const xml = await unzipEntry(buf, 'word/document.xml');
  return xmlToText(xml);
}

async function unzipEntry(buf, want) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 docx（zip 结构损坏）');
  const total = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder('utf-8');
  for (let i = 0; i < total; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true);
    const elen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + elen + clen;
    if (name !== want) continue;

    const lnlen = dv.getUint16(lho + 26, true);
    const lelen = dv.getUint16(lho + 28, true);
    const start = lho + 30 + lnlen + lelen;
    const data = u8.subarray(start, start + (csize || u8.length - start));
    if (method === 0) return dec.decode(data);
    if (method !== 8) throw new Error('docx 用了不支持的压缩方式');
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return await new Response(stream).text();
  }
  throw new Error('docx 里找不到正文');
}

function xmlToText(xml) {
  return String(xml)
    .replace(/<w:tab[^>]*\/>/g, '\t')
    .replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tc>/g, '\t')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d))
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function htmlToText(html) {
  const s = String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  return s;
}

async function pdfToText(buf) {
  let pdfjs;
  try {
    pdfjs = await import(chrome.runtime.getURL('vendor/pdf.min.mjs'));
  } catch (e) {
    throw new Error('PDF 解析组件没加载起来（vendor 目录缺失？）');
  }
  pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdf.worker.min.mjs');
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buf),
    cMapUrl: chrome.runtime.getURL('vendor/cmaps/'),
    cMapPacked: true,
    isEvalSupported: false
  }).promise;

  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let lastY = null;
    let line = '';
    const out = [];
    tc.items.forEach(it => {
      if (typeof it.str !== 'string') return;
      const y = it.transform ? Math.round(it.transform[5]) : lastY;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 3) {
        out.push(line);
        line = '';
      }
      line += it.str;
      if (it.hasEOL) { out.push(line); line = ''; lastY = null; }
      else lastY = y;
    });
    if (line) out.push(line);
    pages.push(out.join('\n'));
    page.cleanup();
  }
  doc.destroy();
  return pages.join('\n');
}

async function fileToText(file) {
  const name = (file.name || '').toLowerCase();
  const buf = await file.arrayBuffer();

  if (/\.pdf$/.test(name)) return await pdfToText(buf);
  if (/\.docx$/.test(name)) return await readDocx(buf);
  if (/\.(txt|md|csv|json|text)$/.test(name)) return decodeBytes(buf);
  if (/\.doc$/.test(name)) {
    const txt = decodeBytes(buf);
    if (/<html|<body|<p\s|<div|<!doctype/i.test(txt)) return htmlToText(txt);
    throw new Error('这是老版二进制 .doc，读不了。用 Word 打开后「另存为 .docx」再导入。');
  }
  if (/\.(png|jpe?g|bmp|webp|tiff?)$/.test(name)) {
    throw new Error('图片没法直接识字。用手机/微信/QQ 的「提取文字」或在线课程平台自带的识别，把文字粘到下面的框里再解析。');
  }
  // 兜底：当纯文本试一次
  return decodeBytes(buf);
}

/* ---------- 4. 界面 ---------- */
function impEl() {
  return {
    file: $i('impFile'),
    zone: $i('impZone'),
    status: $i('impStatus'),
    ta: $i('impText'),
    parse: $i('impParse'),
    clear: $i('impClear'),
    course: $i('impCourse'),
    section: $i('impSection'),
    save: $i('impSave'),
    box: $i('impResult')
  };
}

function $i(id) { return document.getElementById(id); }

function impStatus(msg, bad) {
  const el = impEl().status;
  el.textContent = msg || '';
  el.className = 'sub' + (bad ? ' warn' : '');
}

function parseCurrent() {
  const e = impEl();
  const text = e.ta.value || '';
  IMP.cleaned = text;
  const list = parseQuestions(text);
  IMP.list = list;
  renderImportResult();
  return list;
}

function renderImportResult() {
  const e = impEl();
  const list = IMP.list;
  if (!list.length) {
    e.box.innerHTML = '<div class="empty">这一段没解析出题目<br/>检查：每道题是否以「1.」「第1题」「1、【单选题】」开头；选项是否为 A. B. C.；答案行是否写「答案：C」</div>';
    e.save.disabled = true;
    return;
  }
  const s = TK().stats(list);
  const noAns = list.filter(q => !q.answer).length;
  const head = `<div class="stats">
      <div class="stat"><u>解析出</u><b>${list.length}</b></div>
      <div class="stat"><u>单选</u><b>${s.single}</b></div>
      <div class="stat"><u>多选</u><b>${s.multi}</b></div>
      <div class="stat"><u>判断</u><b>${s.judge}</b></div>
      <div class="stat"><u>其他</u><b>${s.other}</b></div>
      <div class="stat"><u>缺答案</u><b>${noAns}</b></div>
    </div>`;

  const items = list.slice(0, 20).map((q, i) => {
    const opts = q.options.map(o => `<div class="o">${TK().esc(o.key)}. ${TK().esc(o.text)}</div>`).join('');
    return `<div class="qitem">
      <div class="t">${i + 1}. <span class="tag b">${TK().TYPE_NAME[q.type] || '单选题'}</span>${q.answer ? '<span class="tag g">有答案</span>' : '<span class="tag r">缺答案</span>'}${TK().esc(q.stem)}</div>
      ${opts}
      ${q.answer ? `<div class="a">答案：${TK().esc(q.answer)}</div>` : ''}
    </div>`;
  }).join('');

  e.box.innerHTML = head + items +
    (list.length > 20 ? `<div class="empty">还有 ${list.length - 20} 道，保存后在题库里看</div>` : '');
  e.save.disabled = false;
}

async function handleFile(file) {
  if (!file) return;
  const e = impEl();
  impStatus(`正在读取 ${file.name} …`);
  try {
    const text = await fileToText(file);
    IMP.raw = text;
    const cleaned = normalizeText(text);
    e.ta.value = cleaned;
    impStatus(`已读取 ${file.name} · 清洗后 ${cleaned.length} 字`);
    if (!cleaned.trim()) {
      impStatus(`${file.name} 里没有提取到文字：多半是扫描版/图片版 PDF。把文字复制粘贴到下面的框里再解析。`, true);
      return;
    }
    const list = parseCurrent();
    if (!list.length) impStatus(`已提取 ${cleaned.length} 字，但没认出题目结构 —— 在下面文本框里手工调一下再点「按此文本解析」。`, true);
  } catch (err) {
    IMP.raw = '';
    impStatus(err.message || String(err), true);
  }
}

function initImport() {
  const e = impEl();
  if (!e.file) return;

  e.file.onchange = ev => {
    const f = ev.target.files && ev.target.files[0];
    handleFile(f);
    ev.target.value = '';
  };

  ['dragenter', 'dragover'].forEach(t => e.zone.addEventListener(t, ev => {
    ev.preventDefault();
    e.zone.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach(t => e.zone.addEventListener(t, ev => {
    ev.preventDefault();
    e.zone.classList.remove('over');
  }));
  e.zone.addEventListener('drop', ev => {
    const f = ev.dataTransfer.files && ev.dataTransfer.files[0];
    handleFile(f);
  });
  e.zone.onclick = () => e.file.click();

  e.parse.onclick = () => {
    const list = parseCurrent();
    impStatus(list.length ? `解析出 ${list.length} 道题` : '还是没认出题目，看看格式提示', !list.length);
  };

  e.clear.onclick = () => {
    e.ta.value = '';
    IMP.list = [];
    e.box.innerHTML = '<div class="empty">已清空</div>';
    e.save.disabled = true;
    impStatus('');
  };

  e.save.onclick = async () => {
    const course = (e.course.value || '').trim();
    const section = (e.section.value || '').trim();
    if (!course) return TK().toast('先填课程名');
    if (!section) return TK().toast('先填章节名');
    if (!IMP.list.length) return TK().toast('没有可保存的题目');
    IMP.list.forEach(q => { q.course = course; q.section = section; });
    const added = await TK().mergeIntoBank(IMP.list);
    TK().toast(`导入完成，新增/补全 ${added} 题`);
    impStatus(`已保存 ${added} 题到「${course} / ${section}」`);
    e.save.disabled = true;
  };
}

window.TKImport = { normalizeText, parseQuestions, fileToText, initImport, IMP };
if (document.readyState !== 'loading') initImport();
else document.addEventListener('DOMContentLoaded', initImport);

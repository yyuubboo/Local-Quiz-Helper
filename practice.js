'use strict';

const BANK_KEY = 'tk_bank';
const WRONG_KEY = 'tk_wrong';
const PROG_KEY = 'tk_prog';

const $ = id => document.getElementById(id);
const TYPE_NAME = { single: '单选题', multi: '多选题', judge: '判断题', blank: '填空题', essay: '简答题' };

let all = [];        // 全部题目（扁平）
let queue = [];      // 本轮队列
let idx = 0;
let answers = {};    // id -> 'A' / 'AC'
let submitted = false;
let bankRef = { courses: {} };
let wrongIds = new Set();   // 错题本里的题目 id，用来决定「移出错题本」按钮显不显示
const STREAK_OUT = 2;       // 连续答对几次自动移出错题本

/* ---------------- 小工具 ---------------- */
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
function escapeXml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[m]))
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}
function download(name, content, mime) {
  const blob = new Blob(['\ufeff' + content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 1900);
}
const today = () => new Date().toISOString().slice(0, 10);

/* 导出前的清洗：去掉零宽字符/全角空格/多余空白，压成一行，适合单元格和背题。
   [图片] 占位保留——它提示这题原本带图，删掉就看不出来了 */
function cleanText(s) {
  return String(s == null ? '' : s)
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[\u00a0\u3000]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function csvCell(v) {
  const s = String(v == null ? '' : v).replace(/\r?\n/g, ' ');
  return /[",]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/* ---------------- 加载题库 ---------------- */
async function loadBank() {
  const store = await chrome.storage.local.get([BANK_KEY, WRONG_KEY]);
  const bank = store[BANK_KEY] || { courses: {} };
  bankRef = bank;
  all = [];
  Object.entries(bank.courses || {}).forEach(([course, c]) => {
    Object.entries(c.sections || {}).forEach(([section, arr]) => {
      arr.forEach(q => all.push({ ...q, course, section }));
    });
  });
  const wrong = store[WRONG_KEY] || [];
  wrongIds = new Set(wrong.map(x => x.id));
  $('stat').innerHTML = `题库 <b>${all.length}</b> 题 · 错题本 <b>${wrong.length}</b> 题`;
  return bank;
}

/* ---------------- 课程 / 章节 UI ---------------- */
function renderCourses(bank) {
  const sel = $('course');
  sel.innerHTML = '';
  Object.keys(bank.courses || {}).forEach(name => {
    const n = Object.values(bank.courses[name].sections || {}).reduce((a, b) => a + b.length, 0);
    const o = document.createElement('option');
    o.value = name;
    o.textContent = `${name}（${n} 题）`;
    sel.appendChild(o);
  });
  renderSections(bank);
  sel.onchange = () => renderSections(bank);
}

function renderSections(bank) {
  const course = $('course').value;
  const wrap = $('secs');
  wrap.innerHTML = '';
  const secs = bank.courses?.[course]?.sections || {};
  if (!Object.keys(secs).length) {
    wrap.innerHTML = '<span class="empty" style="padding:12px 0">这个课程还没有章节数据</span>';
    return;
  }
  Object.entries(secs).forEach(([name, arr]) => {
    const l = document.createElement('label');
    l.innerHTML = `<input type="checkbox" value="${encodeURIComponent(name)}" checked />
      <span>${escapeHtml(name)}</span><span class="n">${arr.length}</span>`;
    wrap.appendChild(l);
  });
}

function selectedSections() {
  return [...document.querySelectorAll('#secs input:checked')].map(i => decodeURIComponent(i.value));
}

/* ---------------- 当前导出范围的题目 ---------------- */
function scopeQuestions() {
  const course = $('course').value;
  const secs = selectedSections();
  return all.filter(q => q.course === course && secs.includes(q.section));
}

/* ---------------- 组卷 ---------------- */
function shuffleLocal(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildQueue() {
  const mode = $('mode').value;
  const limit = parseInt($('limit').value || '0', 10) || 0;

  if (mode === 'wrong') {
    return chrome.storage.local.get(WRONG_KEY).then(s => {
      let list = (s[WRONG_KEY] || []).slice();
      if (limit) list = list.slice(0, limit);
      return list;
    });
  }

  if (mode === 'fav') {
    let list = all.filter(q => q.fav);
    if (limit) list = list.slice(0, limit);
    return Promise.resolve(list);
  }

  let list = scopeQuestions();
  if (!list.length) return Promise.resolve([]);
  if (mode === 'random') list = shuffleLocal(list.slice());
  if (limit) list = list.slice(0, limit);
  return Promise.resolve(list);
}

/* ---------------- 开始 / 恢复 ---------------- */
async function start() {
  queue = await buildQueue();
  if (!queue.length) {
    alert('所选范围没有题目。换个章节，或先去在线课程平台抓题。');
    return;
  }
  idx = 0;
  answers = {};
  submitted = false;
  saveProgress();
  $('viewConfig').classList.add('hidden');
  $('viewResult').classList.add('hidden');
  $('viewQuiz').classList.remove('hidden');
  renderQuestion();
}

async function resume() {
  const raw = localStorage.getItem(PROG_KEY);
  if (!raw) return toast('没有可继续的进度');
  let p;
  try { p = JSON.parse(raw); } catch (e) { return toast('进度文件损坏'); }
  if (!p.ids || !p.ids.length) return toast('没有可继续的进度');

  const map = new Map(all.map(q => [q.id, q]));
  const list = p.ids.map(id => map.get(id)).filter(Boolean);
  if (list.length !== p.ids.length) {
    if (!confirm('题库有变动，部分题目已失效，是否仍继续？')) return;
  }
  queue = list;
  idx = Math.min(p.idx || 0, Math.max(0, queue.length - 1));
  answers = p.answers || {};
  submitted = false;
  $('viewConfig').classList.add('hidden');
  $('viewResult').classList.add('hidden');
  $('viewQuiz').classList.remove('hidden');
  renderQuestion();
}

function saveProgress() {
  if (submitted || !queue.length) return;
  localStorage.setItem(PROG_KEY, JSON.stringify({
    ids: queue.map(q => q.id), idx, answers, ts: Date.now()
  }));
}

/* ---------------- 渲染题目 ---------------- */
const current = () => queue[idx];

function renderQuestion() {
  const q = current();
  if (!q) return finish();
  $('qtag').textContent = TYPE_NAME[q.type] || '单选题';
  $('qidx').textContent = `第 ${idx + 1} / ${queue.length} 题`;
  $('qsrc').textContent = q.section || '';
  $('prog').style.width = ((idx) / queue.length * 100).toFixed(1) + '%';
  $('stem').textContent = q.stem;

  /* 含图题：图片单独渲染，抓不到图片时至少留个提示 */
  const oldImgs = document.getElementById('qimgs');
  if (oldImgs) oldImgs.remove();
  if (q.hasImage) {
    const wrap = document.createElement('div');
    wrap.id = 'qimgs';
    wrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin:-8px 0 16px';
    (q.images || []).forEach(src => {
      const img = document.createElement('img');
      img.src = src;
      img.style.cssText = 'max-width:100%;max-height:220px;border:1px solid #e3e9f4;border-radius:8px;background:#fff';
      img.onerror = () => img.remove();
      wrap.appendChild(img);
    });
    if (!wrap.children.length) {
      wrap.innerHTML = '<div style="color:#b45309;font-size:13px">本题含图片，需回在线课程平台原页面查看</div>';
    }
    $('stem').insertAdjacentElement('afterend', wrap);
  }

  const box = $('opts');
  box.innerHTML = '';
  const mine = (answers[q.id] || '').split('').filter(Boolean);

  if (q.type === 'blank' || q.type === 'essay') {
    box.innerHTML = '<div style="color:#8b95a7;font-size:13px">主观题：本次不计分，可自行对照参考答案。</div>' +
      (q.answer ? `<div style="margin-top:10px;color:#12864a">参考答案：${escapeHtml(q.answer)}</div>` : '');
  } else {
    (q.options || []).forEach(o => {
      const el = document.createElement('div');
      el.className = 'opt' + (mine.includes(o.key) ? ' on' : '');
      el.innerHTML = `<div class="k">${escapeHtml(o.key)}</div><div class="t">${escapeHtml(o.text)}</div>`;
      el.onclick = () => pick(q, o.key);
      box.appendChild(el);
    });
    if (q.type === 'multi') {
      const tip = document.createElement('div');
      tip.style.cssText = 'color:#8b95a7;font-size:12.5px;margin-top:6px';
      tip.textContent = '多选题：可点多个选项';
      box.appendChild(tip);
    }
  }

  if (q.type !== 'blank' && q.type !== 'essay' && !answerOf(q)) {
    const tip = document.createElement('div');
    tip.style.cssText = 'color:#9a6b00;background:#fff8e1;border:1px solid #f0d98c;border-radius:6px;padding:6px 10px;font-size:12.5px;margin-top:10px';
    tip.textContent = '此题暂无标准答案，请自行核对';
    box.appendChild(tip);
  }

  $('prev').disabled = idx === 0;
  $('next').textContent = idx === queue.length - 1 ? '提交判分' : '下一题';
  const rm = $('rmWrong');
  if (rm) rm.style.display = wrongIds.has(q.id) ? '' : 'none';
  updateFavBtn();
  const ocr = $('ocrBtn');
  if (ocr) ocr.style.display = (q.hasImage && (q.images || []).length) ? '' : 'none';
  if (aiShownFor && aiShownFor !== q.id) hideAi();
  saveProgress();
}

/* 手动移出错题本 */
async function removeFromWrong(q) {
  if (!q) return;
  const store = await chrome.storage.local.get(WRONG_KEY);
  const book = (store[WRONG_KEY] || []).filter(x => x.id !== q.id);
  await chrome.storage.local.set({ [WRONG_KEY]: book });
  wrongIds.delete(q.id);
  const rm = $('rmWrong');
  if (rm) rm.style.display = 'none';
  const wrong = book.length;
  $('stat').innerHTML = `题库 <b>${all.length}</b> 题 · 错题本 <b>${wrong}</b> 题`;
  toast('已移出错题本');
}

/* 收藏 / 取消收藏：直接改题库里那条，练习页与工作台共用同一个 fav 字段 */
async function toggleFav(q) {
  if (!q) return;
  const store = await chrome.storage.local.get(BANK_KEY);
  const bank = store[BANK_KEY];
  if (!bank) return toast('题库为空');
  const arr = bank.courses?.[q.course]?.sections?.[q.section] || [];
  const target = arr.find(x => x.id === q.id) || arr.find(x => x.stem === q.stem);
  if (!target) return toast('题库里找不到这道题，可能已被删除');
  target.fav = !target.fav;
  q.fav = target.fav;
  bank.updated = Date.now();
  await chrome.storage.local.set({ [BANK_KEY]: bank });
  updateFavBtn();
  toast(target.fav ? '已收藏，可在组卷时只练收藏的题' : '已取消收藏');
}

function updateFavBtn() {
  const btn = $('favBtn');
  const q = current();
  if (!btn || !q) return;
  btn.textContent = q.fav ? '★ 已收藏' : '☆ 收藏';
  btn.style.color = q.fav ? '#b8860b' : '';
}

function pick(q, key) {  if (submitted) return;
  const cur = (answers[q.id] || '').split('').filter(Boolean);
  if (q.type === 'multi') {
    const i = cur.indexOf(key);
    if (i >= 0) cur.splice(i, 1); else cur.push(key);
    answers[q.id] = cur.sort().join('');
  } else {
    answers[q.id] = cur[0] === key ? '' : key;
  }
  renderQuestion();
}

/* ---------------- 判分 ---------------- */
const norm = s => String(s || '').replace(/[^A-Za-z]/g, '').toUpperCase().split('').sort().join('');
/* 判断题答案可能是「对/错」，统一映射成 A/B 再比对 */
const judgeKey = s => {
  const t = String(s || '').trim();
  if (/^(对|正确|√|T|true)$/i.test(t)) return 'A';
  if (/^(错|错误|×|F|false)$/i.test(t)) return 'B';
  return t;
};
const answerOf = q => (q.type === 'judge' ? judgeKey(q.answer) : q.answer);

/* ---------------- 做题统计 ---------------- */
const STATS_KEY = 'tk_stats';
const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function recordStats() {
  try {
    const s = (await chrome.storage.local.get(STATS_KEY))[STATS_KEY] || { days: {}, types: {} };
    s.days = s.days || {};
    s.types = s.types || {};
    const k = dayKey(new Date());
    const day = (s.days[k] ||= { t: 0, r: 0 });
    queue.forEach(q => {
      if (q.type === 'blank' || q.type === 'essay') return;
      if (!answerOf(q)) return;          // 题库没答案的题不计入正确率，否则永远是错的
      const ok = norm(answers[q.id] || '') === norm(answerOf(q));
      day.t++;
      if (ok) day.r++;
      const ty = (s.types[q.type] ||= { t: 0, r: 0 });
      ty.t++;
      if (ok) ty.r++;
    });
    /* 只留最近 60 天，别让统计无限长 */
    const keys = Object.keys(s.days).sort();
    while (keys.length > 60) delete s.days[keys.shift()];
    s.updated = Date.now();
    await chrome.storage.local.set({ [STATS_KEY]: s });
  } catch (e) {
    console.warn('统计写入失败（不影响判分）：', e && e.message);
  }
}

async function finish() {
  submitted = true;
  localStorage.removeItem(PROG_KEY);

  let gradable = 0, right = 0, noAns = 0;
  const details = [];

  queue.forEach(q => {
    const mine = answers[q.id] || '';
    if (q.type === 'blank' || q.type === 'essay') {
      details.push({ q, mine, ok: null, kind: 'subj' });
      return;
    }
    /* 未作答页抓来的题没有答案：不判错、不进错题本，单独提示自行核对 */
    if (!answerOf(q)) {
      noAns++;
      details.push({ q, mine, ok: null, kind: 'noans' });
      return;
    }
    gradable++;
    const ok = norm(mine) === norm(answerOf(q));
    if (ok) right++;
    else {
      details.push({ q, mine, ok: false, kind: 'wrong' });
    }
  });

  await recordStats();

  const store = await chrome.storage.local.get(WRONG_KEY);
  let book = store[WRONG_KEY] || [];
  /* 答错的进/加错题本；答对的累计连对次数，连对到 STREAK_OUT 次自动移出 */
  let cleared = 0;
  queue.forEach(q => {
    if (q.type === 'blank' || q.type === 'essay') return;
    if (!answerOf(q)) return;          // 没答案的题不进错题本，否则背了也永远是“错”
    const mine = answers[q.id] || '';
    const ok = answerOf(q) ? norm(mine) === norm(answerOf(q)) : false;
    const at = book.findIndex(x => x.id === q.id);
    if (!ok) {
      if (at >= 0) {
        book[at].wrongCount = (book[at].wrongCount || 1) + 1;
        book[at].lastWrong = Date.now();
        book[at].rightStreak = 0;
      } else {
        book.push({ ...q, wrongCount: 1, lastWrong: Date.now(), rightStreak: 0 });
      }
      return;
    }
    if (at < 0) return;
    book[at].rightStreak = (book[at].rightStreak || 0) + 1;
    if (book[at].rightStreak >= STREAK_OUT) {
      book.splice(at, 1);
      cleared++;
    }
  });
  await chrome.storage.local.set({ [WRONG_KEY]: book });
  wrongIds = new Set(book.map(x => x.id));
  if (cleared) toast(`连对 ${STREAK_OUT} 次，已从错题本移出 ${cleared} 题`);

  $('viewQuiz').classList.add('hidden');
  $('viewResult').classList.remove('hidden');
  const rate = gradable ? Math.round(right / gradable * 100) : 0;
  $('score').textContent = gradable ? `${rate} 分` : '—';

  let html = `<div style="color:#5b6779;font-size:13px;margin-bottom:14px">
      共 ${queue.length} 题，可判分 <b>${gradable}</b> 题，答对 <b style="color:#12864a">${right}</b> 题，
      答错 <b style="color:#f0655a">${gradable - right}</b> 题${
        gradable < queue.length
          ? `，未计分 <b>${queue.length - gradable}</b> 题（${[noAns ? `无答案 ${noAns} 题` : '', (queue.length - gradable - noAns) ? `主观题 ${queue.length - gradable - noAns} 题` : ''].filter(Boolean).join(' / ')}）`
          : ''}</div>`;

  if (!details.length) {
    html += '<div class="empty">全对，没什么可复盘的 🎉</div>';
  } else {
    details.forEach(({ q, mine, ok, kind }) => {
      const head = kind === 'noans'
        ? '<span style="color:#9a6b00">此题暂无标准答案，请自行核对</span>'
        : `正确答案：<span class="ans">${escapeHtml(q.answer || '（题库未记录）')}</span>`;
      const tail = kind === 'subj'
        ? '　<span style="color:#8b95a7">主观题</span>'
        : `　你的答案：<span class="mine">${escapeHtml(mine || '未作答')}</span>`;
      html += `<div class="wrong">
        <div style="margin-bottom:4px">${escapeHtml(q.stem)}</div>
        <div>${head}${tail}</div>
      </div>`;
    });
  }
  $('detail').innerHTML = html;
  await loadBank();
}

/* ---------------- 问 DeepSeek ---------------- */
async function askDeepSeek() {
  const q = current();
  if (!q) return;
  const lines = ['请帮我分析这道题：', `题型：${TYPE_NAME[q.type] || '单选题'}`, `题目：${q.stem}`];
  if (q.options && q.options.length) {
    lines.push('选项：');
    q.options.forEach(o => lines.push(`${o.key}. ${o.text}`));
  }
  lines.push('请给出正确答案，并说明其他选项为什么不对。');
  const text = lines.join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('题目已复制，粘贴到 DeepSeek 即可');
  } catch (e) {
    toast('复制失败，请手动复制题干');
  }
  window.open('https://chat.deepseek.com/', '_blank');
}

/* ---------------- 导出：JSON ---------------- */
function exportJson() {
  const list = scopeQuestions();
  if (!list.length) return toast('当前范围没有题目');
  download(`题库-${list[0].course}-${today()}.json`, JSON.stringify(list, null, 2), 'application/json');
  toast(`已导出 ${list.length} 题`);
}

/* ---------------- 导出：CSV（Excel/WPS 双击直开，无格式警告） ---------------- */
async function exportCsv() {
  const list = scopeQuestions();
  if (!list.length) return toast('当前范围没有题目');

  const store = await chrome.storage.local.get(WRONG_KEY);
  const wrongMap = new Map((store[WRONG_KEY] || []).map(x => [x.id, x.wrongCount || 1]));

  const head = ['序号', '课程', '章节', '题型', '题干', '选项A', '选项B', '选项C', '选项D', '选项E',
    '正确答案', '我的答案', '含图', '图片链接', '错误次数', '来源URL'];
  const lines = [head.map(csvCell).join(',')];
  list.forEach((q, i) => {
    const opt = k => cleanText((q.options || []).find(o => o.key === k)?.text || '');
    lines.push([String(i + 1), q.course || '', q.section || '', TYPE_NAME[q.type] || '',
      cleanText(q.stem), opt('A'), opt('B'), opt('C'), opt('D'), opt('E'),
      cleanText(q.answer), cleanText(q.myAnswer), q.hasImage ? '是' : '否',
      (q.images && q.images[0]) || '', String(wrongMap.get(q.id) || '0'), q.frame || ''
    ].map(csvCell).join(','));
  });
  /* CRLF + BOM：Excel 打开不乱码、不并成一列 */
  download(`题库-${list[0].course}-${today()}.csv`, lines.join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
  toast(`已导出 ${list.length} 题到 CSV`);
}

/* ---------------- 导出：Excel（SpreadsheetML，Excel/WPS 原生可开） ---------------- */
async function exportExcel() {
  const list = scopeQuestions();
  if (!list.length) return toast('当前范围没有题目');

  const store = await chrome.storage.local.get(WRONG_KEY);
  const wrongMap = new Map((store[WRONG_KEY] || []).map(x => [x.id, x.wrongCount || 1]));

  const cell = (v, style) =>
    `<Cell${style ? ` ss:StyleID="${style}"` : ''}><Data ss:Type="String">${escapeXml(v)}</Data></Cell>`;

  const head = ['序号', '课程', '章节', '题型', '题干', '选项A', '选项B', '选项C', '选项D', '选项E', '正确答案', '含图', '图片链接', '错误次数', '来源URL']
    .map(h => cell(h, 'hd')).join('');

  const rows = list.map((q, i) => {
    const opt = k => cleanText((q.options || []).find(o => o.key === k)?.text || '');
    const vals = [
      String(i + 1), q.course || '', q.section || '', TYPE_NAME[q.type] || '',
      cleanText(q.stem), opt('A'), opt('B'), opt('C'), opt('D'), opt('E'),
      cleanText(q.answer), q.hasImage ? '是' : '否', (q.images && q.images[0]) || '',
      wrongMap.get(q.id) || '0', q.frame || ''
    ];
    return `<Row>${vals.map(v => cell(v)).join('')}</Row>`;
  }).join('');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="hd"><Font ss:Bold="1"/><Interior ss:Color="#EEF3FF" ss:Pattern="Solid"/></Style>
 </Styles>
 <Worksheet ss:Name="题库">
  <Table>
   <Column ss:Width="44"/><Column ss:Width="120"/><Column ss:Width="140"/>
   <Column ss:Width="60"/><Column ss:Width="360"/><Column ss:Width="160"/>
   <Column ss:Width="160"/><Column ss:Width="160"/><Column ss:Width="160"/>
   <Column ss:Width="160"/><Column ss:Width="70"/><Column ss:Width="50"/><Column ss:Width="200"/>
   <Column ss:Width="60"/><Column ss:Width="200"/>
   <Row>${head}</Row>
   ${rows}
  </Table>
 </Worksheet>
</Workbook>`;

  download(`题库-${list[0].course}-${today()}.xls`, xml, 'application/vnd.ms-excel');
  toast(`已导出 ${list.length} 题到 Excel`);
}

/* ---------------- 导出：Word（HTML-Doc，Word/WPS 原生可开） ---------------- */
function exportWord() {
  const list = scopeQuestions();
  if (!list.length) return toast('当前范围没有题目');

  const bySection = {};
  list.forEach(q => {
    (bySection[q.section] ||= []).push(q);
  });

  let body = `<h1>${escapeHtml(list[0].course)} · 课程题库</h1>
    <p style="color:#666">导出时间：${new Date().toLocaleString('zh-CN')}　共 ${list.length} 题</p>`;

  Object.entries(bySection).forEach(([section, arr]) => {
    body += `<h2>${escapeHtml(section)}（${arr.length} 题）</h2>`;
    arr.forEach((q, i) => {
      body += `<div class="q"><p><b>${i + 1}. 【${TYPE_NAME[q.type] || '单选题'}】</b>${escapeHtml(cleanText(q.stem))}${q.hasImage ? '<span class="imgtip">（本题含图，见原页面）</span>' : ''}</p>`;
      (q.options || []).forEach(o => {
        body += `<p class="opt">${escapeHtml(o.key)}. ${escapeHtml(cleanText(o.text))}</p>`;
      });
      if (q.answer) body += `<p class="ans">答案：${escapeHtml(cleanText(q.answer))}</p>`;
      body += '</div>';
    });
  });

  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>课程题库</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom></w:WordDocument></xml><![endif]-->
<style>
 @page{size:A4;margin:2cm}
 body{font-family:"Microsoft YaHei","宋体",serif;font-size:11pt;line-height:1.7;color:#111}
 h1{font-size:18pt;margin:0 0 8pt}
 h2{font-size:13pt;margin:16pt 0 6pt;border-bottom:1px solid #dbe2ee;padding-bottom:3pt}
 .q{margin:8pt 0 12pt}
 .opt{margin:0 0 2pt 18pt;color:#333}
 .ans{color:#0a7a42;font-weight:bold;margin-top:2pt}
 .imgtip{color:#b45309;font-size:10pt}
</style></head><body>${body}</body></html>`;

  download(`题库-${list[0].course}-${today()}.doc`, html, 'application/msword');
  toast(`已导出 ${list.length} 题到 Word`);
}

/* ---------------- 演示题库（抓不到题目时先试用） ---------------- */
async function loadDemo() {
  if (!confirm('会往题库里加入 10 道演示题（课程名「演示课程」），方便先试功能。继续？')) return;
  const store = await chrome.storage.local.get(BANK_KEY);
  const bank = store[BANK_KEY] || { courses: {} };
  const demo = [
    { type: 'single', stem: '氯丙嗪过量引起血压下降时，应选用', options: [{ key: 'A', text: '肾上腺素' }, { key: 'B', text: '去甲肾上腺素' }, { key: 'C', text: '异丙肾上腺素' }, { key: 'D', text: '多巴胺' }, { key: 'E', text: '阿托品' }], answer: 'B' },
    { type: 'single', stem: '下列属于酸性药物的是', options: [{ key: 'A', text: '阿司匹林' }, { key: 'B', text: '氨茶碱' }, { key: 'C', text: '碳酸氢钠' }, { key: 'D', text: '氢氧化铝' }], answer: 'A' },
    { type: 'multi', stem: '下列属于 β-内酰胺类抗生素的有', options: [{ key: 'A', text: '青霉素G' }, { key: 'B', text: '头孢呋辛' }, { key: 'C', text: '红霉素' }, { key: 'D', text: '阿莫西林' }], answer: 'ABD' },
    { type: 'judge', stem: '吗啡可用于支气管哮喘患者镇咳。', options: [{ key: 'A', text: '对' }, { key: 'B', text: '错' }], answer: 'B' },
    { type: 'single', stem: '地西泮的主要作用部位是', options: [{ key: 'A', text: '边缘系统' }, { key: 'B', text: '脊髓' }, { key: 'C', text: '延髓' }, { key: 'D', text: '中脑' }], answer: 'A' }
  ];
  const arr = ((bank.courses['演示课程'] ||= { sections: {} }).sections['演示章节'] ||= []);
  demo.forEach(d => {
    const id = 'demo-' + Math.random().toString(36).slice(2, 9);
    arr.push({ ...d, id, course: '演示课程', section: '演示章节', frame: '', ts: Date.now() });
  });
  bank.updated = Date.now();
  await chrome.storage.local.set({ [BANK_KEY]: bank });
  location.reload();
}

/* ---------------- AI 解析（用自己填的 Key，静默请求） ---------------- */
const AI_KEY = 'tk_ai';
let aiBusy = false;
let aiShownFor = '';   // AI/OCR 结果当前属于哪道题，切题就收起

function showAi(html) {
  const box = $('aiBox');
  if (!box) return;
  const q = typeof current === 'function' ? current() : null;
  aiShownFor = q ? q.id : '';
  box.classList.remove('hidden');
  box.innerHTML = html;
}

function hideAi() {
  const box = $('aiBox');
  if (box) { box.classList.add('hidden'); box.innerHTML = ''; }
}

function aiPrompt(q) {
  const opts = (q.options || []).map(o => `${o.key}. ${o.text}`).join('\n');
  return [
    '你是严格按题目本身作答的考试助手，不要编造。',
    `题型：${TYPE_NAME[q.type] || '单选题'}`,
    `题干：${q.stem}`,
    opts ? `选项：\n${opts}` : '',
    '只输出一个 JSON 对象，不要 markdown 代码块：',
    '{"answer":"单选/多选写选项字母（多选按字母顺序，如 ABD；判断题写 A 或 B，A=对 B=错；填空/简答写文字答案）","explain":"不超过 120 字的解析"}'
  ].filter(Boolean).join('\n');
}

async function aiSolve() {
  const q = current();
  if (!q) return;
  if (aiBusy) return toast('上一题还在请求中，稍等');
  const cfg = (await chrome.storage.local.get(AI_KEY))[AI_KEY] || {};
  if (!cfg.apiKey) {
    showAi('还没配置 AI：点浏览器图标 →「打开工作台」→「设置」→ 填 Base URL、API Key、模型 → 保存，再回来点「AI 解析」。');
    return;
  }
  const base = (cfg.baseUrl || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
  const model = cfg.model || 'deepseek-chat';

  aiBusy = true;
  const btn = $('aiBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'AI 思考中…'; }
  showAi('AI 正在请求 ' + escapeHtml(model) + ' …');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 45000);
  try {
    const r = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify({ model, temperature: 0, max_tokens: 800, messages: [{ role: 'user', content: aiPrompt(q) }] }),
      signal: ctl.signal
    });
    const raw = await r.text();
    if (!r.ok) throw new Error(`HTTP ${r.status}：${raw.slice(0, 160)}`);
    let content = '';
    try { content = (JSON.parse(raw).choices || [])[0]?.message?.content || ''; } catch (e) { throw new Error('返回不是 JSON：' + raw.slice(0, 120)); }
    if (!content) throw new Error('返回里没有内容');
    const m = content.match(/\{[\s\S]*\}/);
    let obj = null;
    if (m) { try { obj = JSON.parse(m[0]); } catch (e) { obj = null; } }
    const explain = obj && obj.explain ? String(obj.explain) : '';
    let ans = obj && obj.answer != null ? String(obj.answer).trim() : '';
    if (ans) {
      if (q.type === 'judge') {
        ans = /^(对|正确|√|T|true|A)$/i.test(ans) ? 'A' : /^(错|错误|×|F|false|B)$/i.test(ans) ? 'B' : '';
      } else if (q.type === 'single' || q.type === 'multi') {
        const keys = new Set((q.options || []).map(o => String(o.key).toUpperCase()));
        ans = [...new Set(ans.toUpperCase().replace(/[^A-Z]/g, '').split(''))].filter(k => keys.has(k)).sort().join('');
      }
    }
    if (ans) {
      answers[q.id] = ans;
      renderQuestion();
      showAi(`<b style="color:#12864a">AI 答案：${escapeHtml(ans)}</b>（已自动带入答题框，不对就自己改）${explain ? `\n解析：${escapeHtml(explain)}` : ''}`);
    } else {
      showAi('AI 返回了内容，但没解析出可用答案：\n' + escapeHtml(content.slice(0, 500)));
    }
  } catch (e) {
    const msg = e.name === 'AbortError' ? '请求超时（45 秒）' : (e.message || String(e));
    showAi('AI 请求失败：' + escapeHtml(msg) + '\n检查：Base URL 是否以 /v1 结尾、Key 是否有效、模型名是否正确（工作台「设置」里可测试连接）。');
  } finally {
    clearTimeout(timer);
    aiBusy = false;
    if (btn) { btn.disabled = false; btn.textContent = 'AI 解析'; }
  }
}

/* ---------------- 图片 OCR（百度通用文字识别，按需调用） ---------------- */
async function imageToBase64(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('图片下载失败 HTTP ' + r.status);
  const blob = await r.blob();
  if (blob.size > 4 * 1024 * 1024) throw new Error('图片超过 4MB，百度接口不收');
  return await new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(',')[1] || '');
    fr.onerror = () => rej(new Error('图片读取失败'));
    fr.readAsDataURL(blob);
  });
}

async function ocrSolve() {
  const q = current();
  if (!q) return;
  const imgs = q.images || [];
  if (!imgs.length) {
    showAi('这题没有可用的图片地址（内联图或外链被过滤了），直接照原题看吧。');
    return;
  }
  const cfg = (await chrome.storage.local.get(AI_KEY))[AI_KEY] || {};
  if (!cfg.ocrKey || !cfg.ocrSecret) {
    try { await navigator.clipboard.writeText(imgs[0]); } catch (e) { /* 没权限就让用户手动复制 */ }
    showAi('还没配置百度 OCR（可选）。已把图片地址复制到剪贴板：\n' + escapeHtml(imgs[0]) +
      '\n\n兜底办法：右键图片「复制图片」→ 微信/QQ 提取文字，或在设置页填百度 OCR 的 Key 后重试。');
    return;
  }
  const btn = $('ocrBtn');
  if (btn) { btn.disabled = true; btn.textContent = '识别中…'; }
  showAi('正在识别图片文字…');
  try {
    const tr = await fetch('https://aip.baidubce.com/oauth/2.0/token?grant_type=client_credentials&client_id=' +
      encodeURIComponent(cfg.ocrKey) + '&client_secret=' + encodeURIComponent(cfg.ocrSecret), { method: 'POST' });
    const tj = await tr.json();
    if (!tj.access_token) throw new Error('拿不到 access_token：' + (tj.error_description || tj.error || 'Key/Secret 不对'));
    const b64 = await imageToBase64(imgs[0]);
    const or = await fetch('https://aip.baidubce.com/rest/2.0/ocr/v1/accurate_basic?access_token=' + encodeURIComponent(tj.access_token), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'image=' + encodeURIComponent(b64) + '&detect_language=CHN'
    });
    const oj = await or.json();
    if (oj.error_code) throw new Error(`百度返回 ${oj.error_code}：${oj.error_msg || ''}`);
    const text = (oj.words_result || []).map(w => w.words).join('\n').trim();
    showAi(text ? '<b>图片文字：</b>\n' + escapeHtml(text) : '识别成功，但图里没有文字（纯图形/公式可能识别不出来）。');
  } catch (e) {
    showAi('OCR 失败：' + escapeHtml(e.message || String(e)) + '\n可以改用微信/QQ 提取文字后手动补题。');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '提取图片文字'; }
  }
}

/* ---------------- 初始化 ---------------- */
async function init() {
  const bank = await loadBank();

  if (!all.length) {
    $('viewConfig').innerHTML =
      `<div class="card"><div class="empty">题库还是空的<br/><br/>
        去在线课程平台作业 / 章节测验页，点右下角「题库 → 抓取本页」<br/><br/>
        <button class="btn ghost" id="demo">先载入演示题库试用</button></div></div>`;
    $('demo').onclick = loadDemo;
    return;
  }

  renderCourses(bank);

  $('checkAll').onclick = () => document.querySelectorAll('#secs input').forEach(i => (i.checked = true));
  $('checkNone').onclick = () => document.querySelectorAll('#secs input').forEach(i => (i.checked = false));
  $('start').onclick = start;
  $('resume').onclick = resume;
  $('next').onclick = () => {
    if (idx === queue.length - 1) finish();
    else { idx++; renderQuestion(); }
  };
  $('prev').onclick = () => { if (idx > 0) { idx--; renderQuestion(); } };
  $('rmWrong').onclick = () => removeFromWrong(queue[idx]);
  $('favBtn').onclick = () => toggleFav(queue[idx]);
  $('aiBtn').onclick = aiSolve;
  $('ocrBtn').onclick = ocrSolve;
  $('back').onclick = () => {
    $('viewResult').classList.add('hidden');
    $('viewQuiz').classList.add('hidden');
    $('viewConfig').classList.remove('hidden');
  };
  $('again').onclick = start;
  $('ask').onclick = askDeepSeek;
  $('expWord').onclick = exportWord;
  $('expExcel').onclick = exportExcel;
  $('expCsv').onclick = exportCsv;
  $('expJson').onclick = exportJson;

  $('resume').style.display = localStorage.getItem(PROG_KEY) ? '' : 'none';

  /* 键盘操作：A–H 选/取消选项，Enter = 下一题（最后一题直接交卷） */
  document.addEventListener('keydown', e => {
    const quiz = $('viewQuiz');
    if (!quiz || quiz.classList.contains('hidden')) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const tag = (e.target && e.target.tagName) || '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (e.target && e.target.isContentEditable)) return;

    if (e.key === 'Enter') {
      e.preventDefault();
      $('next').click();
      return;
    }
    const k = String(e.key || '').toUpperCase();
    if (!/^[A-H]$/.test(k)) return;
    const q = current();
    if (!q || submitted) return;
    if (!(q.options || []).some(o => String(o.key).toUpperCase() === k)) return;
    e.preventDefault();
    pick(q, k);
  });
}

init();

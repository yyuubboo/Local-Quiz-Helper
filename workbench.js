'use strict';

const BANK_KEY = 'tk_bank';
const PREVIEW_REQ = 'tk_preview_req';
const $ = id => document.getElementById(id);
const TYPE_NAME = { single: '单选题', multi: '多选题', judge: '判断题', blank: '填空题', essay: '简答题' };

/* ---------- 题目可读性判定（纯前端，现算不落库） ----------
   完整可读：有答案，题干够长，选项齐全，答案字母都能对上选项
   部分可读：有答案但缺胳膊少腿（题干太短 / 选项不全 / 答案指向空选项）
   未验证：题库里没有答案，练习时只能自己判断 */
function qualityOf(q) {
  if (!q) return { level: 'part', why: '题目对象为空' };
  const stem = (q.stem || '').replace(/\[图片[^\]]*\]/g, '').replace(/\s+/g, '');
  if (!stem) return { level: 'part', why: '题干为空' };
  if (!q.answer) return { level: 'none', why: '题库没有答案（未作答页抓取，或原页面缺答案），交卷后重抓可补全，也可以点「编辑」手填' };
  if (stem.length < 5) return { level: 'part', why: '题干过短（不足 5 字），可能只抓到片段' };
  if (q.type === 'blank' || q.type === 'essay') return { level: 'ok', why: '' };

  const opts = (q.options || []).filter(o => o && String(o.text || '').trim());
  if (opts.length < 2) return { level: 'part', why: `选项只有 ${opts.length} 个，抓取不全` };
  if (q.type === 'judge') return { level: 'ok', why: '' };

  const keys = new Set(opts.map(o => String(o.key || '').toUpperCase()));
  const ans = String(q.answer).toUpperCase().replace(/[^A-Z]/g, '');
  if (/[对错]/.test(String(q.answer))) {
    /* 判断题答案写成「对/错」时不做字母校验 */
  } else if (!ans) {
    return { level: 'part', why: '答案不是选项字母，无法核对' };
  } else {
    const miss = [...ans].filter(k => !keys.has(k));
    if (miss.length) return { level: 'part', why: `答案里的 ${miss.join('')} 没有对应选项` };
    if (q.type === 'single' && ans.length > 1) return { level: 'part', why: `单选题却有多个答案 ${ans}` };
  }
  if ((q.options || []).length !== opts.length) return { level: 'part', why: '有选项缺文字' };
  return { level: 'ok', why: '' };
}

const LEVEL = {
  ok: { text: '完整可读', tag: 'g' },
  part: { text: '部分可读', tag: 'o' },
  none: { text: '无答案', tag: 'y' }
};

let previewList = [];
let previewInfo = null;
let curCourse = '';
let curSection = '';

/* ---------- 工具 ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const escXml = s => String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[m])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const today = () => new Date().toISOString().slice(0, 10);

function cleanText(s) {
  return String(s == null ? '' : s)
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[\u00a0\u3000]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* 题干归一化：去掉标点和空白，用来判断"是不是同一道题"（不依赖 id 规则） */
const normKey = s => cleanText(s).replace(/\[图片\]/g, '').replace(/[\s\u3000]+/g, '')
  .replace(/[，。、；：？！“”‘’（）()【】\[\]《》〈〉…—－\-·,.;:?!"'`~@#$%^&*+=|\\/<>]/g, '')
  .toLowerCase();

let tTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(tTimer);
  tTimer = setTimeout(() => t.classList.remove('on'), 2000);
}

function download(name, content, mime) {
  /* Excel/CSV 要 BOM 才不乱码；TXT 卡片和 JSON 不加，免得 Anki 把 BOM 当成第一个字段 */
  const bom = /csv|excel|spreadsheet/.test(String(mime)) ? '\ufeff' : '';
  const blob = new Blob([bom + content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function getBank() {
  const s = await chrome.storage.local.get(BANK_KEY);
  return s[BANK_KEY] || { courses: {}, updated: 0 };
}

function flatten(bank) {
  const out = [];
  Object.entries(bank.courses || {}).forEach(([course, c]) => {
    Object.entries(c.sections || {}).forEach(([section, arr]) => {
      arr.forEach(q => out.push({ ...q, course, section }));
    });
  });
  return out;
}

/* ---------- 标签切换 ---------- */
document.querySelectorAll('.nav button').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('.nav button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    ['scan', 'preview', 'bank', 'import', 'backup', 'stats', 'set'].forEach(t => {
      $('tab-' + t).classList.toggle('hide', t !== b.dataset.tab);
    });
    if (b.dataset.tab === 'bank') renderBank();
    if (b.dataset.tab === 'backup') { renderBackupStats(); renderBackupAge(); }
    if (b.dataset.tab === 'import') renderCount();
    if (b.dataset.tab === 'scan') renderDiag();
    if (b.dataset.tab === 'stats') renderDashboard();
    if (b.dataset.tab === 'set') loadSettings();
  };
});

/* ---------- 抓取诊断 ---------- */
async function renderDiag() {
  const box = $('diagBox');
  if (!box) return;
  const all = await chrome.storage.local.get(null);
  const rows = Object.entries(all)
    .filter(([k]) => k.startsWith('tk_diag_'))
    .map(([, v]) => v)
    .filter(v => v && v.ts)
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 8);

  renderFailBanner(rows[0]);

  if (!rows.length) {
    box.innerHTML = '<div class="empty">还没有诊断记录，去在线课程平台页面点一次「抓取本页」</div>';
    return;
  }
  box.innerHTML = rows.map(d => {
    const when = new Date(d.ts).toLocaleTimeString('zh-CN', { hour12: false });
    const bad = d.error || (!d.questionCount && '未找到题目容器');
    const tag = bad ? '<span class="tag r">异常</span>' : (d.questionCount ? '<span class="tag g">正常</span>' : '<span class="tag o">空</span>');
    return `<div class="qitem">
      <div class="t">${tag}<span class="tag b">${esc(d.top ? '顶层' : '子框架')}</span>${esc(d.strategy || '未匹配')} · 容器 ${d.containerCount || 0} · 题目 ${d.questionCount || 0}${d.mode ? ` · ${d.mode}` : ''}<span style="float:right;color:#98a2b3;font-weight:400;font-size:12px">${when}</span></div>
      <div class="o" style="font-size:12px;color:#8b95a7">${esc(d.url || '')}</div>
      ${d.error ? `<div class="a" style="color:#c0392b">${esc(d.error)}</div>` : ''}
      ${d.hint ? `<div class="o" style="color:#b45309;font-size:12.5px">建议：${esc(d.hint)}</div>` : ''}
    </div>`;
  }).join('');
}

$('btnDiagRefresh').onclick = () => { renderDiag(); toast('已刷新诊断'); };

/* 小白版失败横幅：只在最近一次确实没抓到题时出现，不甩代码，只给动作 */
function renderFailBanner(latest) {
  const card = $('failCard');
  if (!card) return;
  const bad = latest && (latest.error || !latest.questionCount);
  card.style.display = bad ? '' : 'none';
  if (bad) {
    $('failWhy').textContent = latest.error
      ? `未能识别页面题目，可能页面结构更新了。技术原因：${latest.error}。请导出诊断 JSON 联系管理员。`
      : '未能识别页面题目，可能页面结构更新了，也可能这页没有题目。请导出诊断 JSON 联系管理员。';
  }
}

/* 一键复制诊断：把诊断记录、题库规模、版本号打包成纯文本，方便直接微信发出去 */
async function buildDiagReport() {
  const all = await chrome.storage.local.get(null);
  const rows = Object.entries(all)
    .filter(([k]) => k.startsWith('tk_diag_'))
    .map(([, v]) => v)
    .filter(v => v && v.ts)
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 8);
  const bank = await getBank();
  let ver = '';
  try { const m = chrome.runtime.getManifest(); ver = m.version_name || m.version; } catch (e) { ver = '未知'; }
  const ua = navigator.userAgent.match(/(Edg|Chrome)\/[\d.]+/);
  return [
    '【Local Quiz Helper 抓取失败诊断】',
    `版本：${ver}　浏览器：${ua ? ua[0] : '未知'}`,
    `题库：${flatten(bank).length} 题`,
    `时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    '',
    '最近抓取记录：',
    ...rows.map(d => [
      `- ${new Date(d.ts).toLocaleString('zh-CN', { hour12: false })} ${d.top ? '顶层' : '子框架'}`,
      `  策略=${d.strategy || '未匹配'} 容器=${d.containerCount || 0} 题目=${d.questionCount || 0}`,
      d.url ? `  页面=${d.url}` : '',
      d.error ? `  错误=${d.error}` : '',
      d.hint ? `  建议=${d.hint}` : ''
    ].filter(Boolean).join('\n'))
  ].join('\n');
}

$('btnCopyDiag').onclick = async () => {
  const txt = await buildDiagReport();
  try {
    await navigator.clipboard.writeText(txt);
    $('copyState').textContent = '已复制，直接粘到微信发出去就行';
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = txt;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    ta.remove();
    $('copyState').textContent = ok ? '已复制' : '复制失败，请手动选中下方文字';
    if (!ok) {
      const pre = document.createElement('pre');
      pre.textContent = txt;
      pre.style.cssText = 'white-space:pre-wrap;font-size:12px;margin-top:10px;max-height:200px;overflow:auto';
      $('copyState').after(pre);
    }
  }
  setTimeout(() => { const s = $('copyState'); if (s) s.textContent = ''; }, 4000);
};

/* ---------- 页面识别 ---------- */
function classify(url, title) {
  const u = url || '';
  const t = title || '';
  if (/\/exam\/|exam-?test|examtopic/i.test(u) || /考试/.test(t)) return { type: '考试页', warn: '考试进行中不要抓，会干扰答题' };
  if (/doHomeWork|homework|work\/selectWork|work\/view|work\/doWork/i.test(u) || /作业/.test(t)) return { type: '作业页', warn: '' };
  if (/mooc2-ans\/mooc2\/work|mooc2\/work/i.test(u)) return { type: '章节测验', warn: '' };
  if (/mycourse|studentstudy|courselist|mooc2-ans\/mooc2\/stucoursemiddle/i.test(u)) return { type: '课程学习页', warn: '这里通常只有章节目录，题目要点进具体测验' };
  if (/chaoxing/i.test(u)) return { type: '在线课程平台其他页面', warn: '' };
  return { type: '非在线课程平台页面', warn: '内容脚本不会在这里运行' };
}

function guessCourse(title) {
  const t = cleanText(title || '');
  if (!t) return '—';
  const parts = t.split(/[-—_|]/).map(s => s.trim()).filter(Boolean);
  return parts.length >= 2 ? parts[0] : t;
}

$('btnIdentify').onclick = async () => {
  $('identifyBox').innerHTML = '<div class="empty">识别中…</div>';
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    $('identifyBox').innerHTML = '<div class="empty">拿不到当前标签页</div>';
    return;
  }
  const c = classify(tab.url, tab.title);
  $('identifyBox').innerHTML = `
    <div class="kv">
      <span>页面类型</span><b>${esc(c.type)}${c.warn ? ` <span class="tag o">${esc(c.warn)}</span>` : ''}</b>
      <span>标题</span><b>${esc(tab.title || '—')}</b>
      <span>推测课程</span><b>${esc(guessCourse(tab.title))}</b>
      <span>网址</span><b style="font-size:12px;color:#8b95a7">${esc(tab.url || '—')}</b>
    </div>`;
};

/* ---------- 题目预览 ---------- */
function stats(list) {
  const s = { single: 0, multi: 0, judge: 0, other: 0, answered: 0, img: 0, full: 0 };
  list.forEach(q => {
    if (q.type === 'single') s.single++;
    else if (q.type === 'multi') s.multi++;
    else if (q.type === 'judge') s.judge++;
    else s.other++;
    if (q.answer) s.answered++;
    if (q.hasImage) s.img++;
    if (q.answer && (q.options || []).length >= 2) s.full++;
  });
  return s;
}

async function readPreview() {
  $('previewBox').innerHTML = '<div class="empty">正在读取，请稍候…</div>';
  const rid = 'p' + Date.now().toString(36);

  /* 清掉上一次的预览残留 */
  const all0 = await chrome.storage.local.get(null);
  const stale = Object.keys(all0).filter(k => k.startsWith('tk_preview_'));
  if (stale.length) await chrome.storage.local.remove(stale);

  await chrome.storage.local.set({ [PREVIEW_REQ]: { id: rid, ts: Date.now() } });
  await sleep(1800);

  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter(k => k.startsWith('tk_preview_' + rid + '_'));
  let merged = [];
  const seen = new Set();
  keys.forEach(k => {
    (all[k].list || []).forEach(q => {
      if (seen.has(q.id)) return;
      seen.add(q.id);
      merged.push(q);
    });
  });
  const infoKeys = keys.map(k => all[k].info).filter(Boolean);
  previewInfo = infoKeys[0] || null;
  previewList = merged;
  if (keys.length) await chrome.storage.local.remove(keys);

  if (!merged.length) {
    $('previewBox').innerHTML =
      '<div class="empty">本页读到 0 题<br/><br/>· 确认打开的是「已完成」的作业或章节测验<br/>· 页面往下滚到底再读一次<br/>· 题目在 iframe 里也可以，会自动汇总</div>';
    $('btnSave').disabled = true;
    $('btnDrop').disabled = true;
    return;
  }

  const s = stats(merged);
  const head = `<div class="stats">
      <div class="stat"><u>总题数</u><b>${merged.length}</b></div>
      <div class="stat"><u>单选</u><b>${s.single}</b></div>
      <div class="stat"><u>多选</u><b>${s.multi}</b></div>
      <div class="stat"><u>判断</u><b>${s.judge}</b></div>
      <div class="stat"><u>有答案</u><b>${s.answered}</b></div>
      <div class="stat"><u>完全可读</u><b>${s.full}</b></div>
      <div class="stat"><u>含图</u><b>${s.img}</b></div>
    </div>
    ${previewInfo ? `<div class="kv" style="margin-bottom:12px"><span>课程</span><b>${esc(previewInfo.course)}</b><span>章节</span><b>${esc(previewInfo.section)}</b></div>` : ''}`;

  const items = merged.slice(0, 30).map((q, i) => {
    const tag = q.answer ? '<span class="tag g">有答案</span>' : '<span class="tag y">无答案</span>';
    const img = q.hasImage ? '<span class="tag o">含图</span>' : '';
    const opts = (q.options || []).map(o => `<div class="o">${esc(o.key)}. ${esc(cleanText(o.text))}</div>`).join('');
    return `<div class="qitem">
        <div class="t">${i + 1}. <span class="tag b">${TYPE_NAME[q.type] || '单选题'}</span>${tag}${img}${esc(cleanText(q.stem))}</div>
        ${opts}
        ${q.answer ? `<div class="a">答案：${esc(q.answer)}</div>` : ''}
      </div>`;
  }).join('');

  $('previewBox').innerHTML = head + items +
    (merged.length > 30 ? `<div class="empty">还有 ${merged.length - 30} 道未显示，保存后在题库里看</div>` : '');
  $('btnSave').disabled = false;
  $('btnDrop').disabled = false;
}

$('btnPreview').onclick = readPreview;

$('btnDrop').onclick = () => {
  previewList = [];
  $('previewBox').innerHTML = '<div class="empty">已丢弃本次读取结果</div>';
  $('btnSave').disabled = true;
  $('btnDrop').disabled = true;
};

$('btnSave').onclick = async () => {
  if (!previewList.length) return;
  const added = await mergeIntoBank(previewList);
  toast(`已保存，新增/补全 ${added} 题`);
  previewList = [];
  $('previewBox').innerHTML = `<div class="empty">已保存 ${added} 题，去「题库管理」查看</div>`;
  $('btnSave').disabled = true;
  $('btnDrop').disabled = true;
  renderCount();
};

/* 按题目 ID 合并进题库：同 ID 只补空字段，不覆盖已有内容 */
async function mergeIntoBank(list) {
  const bank = await getBank();
  let added = 0;
  list.forEach(q => {
    const course = q.course || '未分类';
    const section = q.section || '未分章';
    const c = (bank.courses[course] ||= { sections: {} });
    const arr = (c.sections[section] ||= []);
    const old = arr.find(x => x.id === q.id || normKey(x.stem) === normKey(q.stem));
    if (!old) {
      arr.push({ ...q, course, section });
      added++;
      return;
    }
    let up = false;
    if (!old.answer && q.answer) { old.answer = q.answer; up = true; }
    if (!old.myAnswer && q.myAnswer) { old.myAnswer = q.myAnswer; up = true; }
    if (!old.explain && q.explain) { old.explain = q.explain; up = true; }
    if (!old.score && q.score) { old.score = q.score; up = true; }
    if (!(old.images || []).length && (q.images || []).length) { old.images = q.images; old.hasImage = true; up = true; }
    if (up) added++;
  });
  if (added) {
    bank.updated = Date.now();
    await chrome.storage.local.set({ [BANK_KEY]: bank });
  }
  return added;
}

/* ---------- 题库管理 ---------- */
async function renderCount() {
  const bank = await getBank();
  const all = flatten(bank);
  const ans = all.filter(q => q.answer).length;
  $('cnt2').textContent = `${all.length} 题 / ${ans} 有答案`;
  return { bank, all };
}

async function renderBank() {
  const { bank, all } = await renderCount();
  window.__bankCache = bank;
  $('bankSub').textContent = `${Object.keys(bank.courses || {}).length} 门课程 · ${all.length} 道题 · ${all.filter(q => q.answer).length} 道有答案`;

  const kw = ($('search').value || '').trim();
  const hit = q => !kw || [q.stem, q.section, q.course, ...(q.options || []).map(o => o.text)]
    .join(' ').toLowerCase().includes(kw.toLowerCase());

  const q = all.length ? all.map(x => qualityOf(x)) : [];
  const cnt = { ok: 0, part: 0, none: 0 };
  q.forEach(x => cnt[x.level]++);
  $('bankStats').innerHTML = all.length ? `
    <div class="stat"><u>总题数</u><b>${all.length}</b></div>
    <div class="stat"><u>完整可读</u><b style="color:#12864a">${cnt.ok}</b></div>
    <div class="stat"><u>部分可读</u><b style="color:#b45309">${cnt.part}</b></div>
    <div class="stat"><u>无答案</u><b style="color:#9a6b00">${cnt.none}</b></div>
    <div class="stat"><u>含图</u><b>${all.filter(q2 => q2.hasImage).length}</b></div>` : '';

  const box = $('secList');
  if (!all.length) {
    box.innerHTML = '<div class="empty">题库为空，先去「题目预览」抓一页</div>';
    $('qList').innerHTML = '<div class="empty">—</div>';
    return;
  }
  box.innerHTML = '';
  Object.entries(bank.courses || {}).forEach(([course, c]) => {
    const head = document.createElement('div');
    head.style.cssText = 'font-weight:600;font-size:13px;padding:8px 6px 4px;color:#33405a';
    const sum = Object.values(c.sections || {}).reduce((a, b) => a + b.length, 0);
    head.textContent = `${course}（${sum}）`;
    box.appendChild(head);
    Object.entries(c.sections || {}).forEach(([section, arr]) => {
      const shown = arr.filter(hit).length;
      if (kw && !shown) return;
      const row = document.createElement('div');
      row.className = 'secrow';
      row.innerHTML = `<span>${esc(section)} <span class="n">· ${arr.length} 题${kw ? `（命中 ${shown}）` : ''}</span></span>`;
      const del = document.createElement('button');
      del.className = 'btn ghost sm';
      del.textContent = '删除章节';
      del.onclick = async () => {
        if (!confirm(`删除「${section}」整章共 ${arr.length} 题？`)) return;
        delete bank.courses[course].sections[section];
        if (!Object.keys(bank.courses[course].sections).length) delete bank.courses[course];
        bank.updated = Date.now();
        await chrome.storage.local.set({ [BANK_KEY]: bank });
        toast('已删除');
        renderBank();
      };
      row.appendChild(del);
      row.onclick = e => {
        if (e.target === del) return;
        if (favOnly) { favOnly = false; $('btnFavOnly').textContent = '只看收藏'; }
        curCourse = course;
        curSection = section;
        showQuestions(course, section, kw);
      };
      box.appendChild(row);
    });
  });
  if (curSection) showQuestions(curCourse, curSection, kw);
}

/* 分页：题库上万题也只渲染一页，避免打开工作台就卡死 */
const PAGE_SIZE = 100;
let qPage = 0;
let qPageKey = '';

function showQuestions(course, section, kw) {
  const bankNow = window.__bankCache;
  const qs = favOnly ? flatten(bankNow || { courses: {} })
    : ((bankNow?.courses?.[course]?.sections?.[section]) || []);
  const hit = q => !kw || [q.stem, ...(q.options || []).map(o => o.text)]
    .join(' ').toLowerCase().includes(kw.toLowerCase());
  let list = qs.filter(hit);
  if (favOnly) list = list.filter(q => q.fav);
  const key = `${favOnly}|${course}|${section}|${kw}|${list.length}`;
  if (key !== qPageKey) { qPageKey = key; qPage = 0; }

  if (!list.length) {
    $('qList').innerHTML = '<div class="empty">没有匹配的题目</div>';
    return;
  }
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  if (qPage >= pages) qPage = pages - 1;
  const start = qPage * PAGE_SIZE;
  const slice = list.slice(start, start + PAGE_SIZE);

  const items = slice.map((q, i) => {
    const lv = qualityOf(q);
    const tags = `<span class="tag ${LEVEL[lv.level].tag}" title="${esc(lv.why || '题干和选项都齐全，答案能对上选项')}">${LEVEL[lv.level].text}</span>${q.hasImage ? '<span class="tag o">含图</span>' : ''}`;
    const opts = (q.options || []).map(o => `<div class="o">${esc(o.key)}. ${esc(cleanText(o.text))}</div>`).join('');
    return `<div class="qitem">
      <div class="t"><button class="fav" data-id="${esc(q.id)}" style="border:0;background:none;padding:0 6px 0 0;font-size:16px;line-height:1;cursor:pointer;color:#b8860b" title="${q.fav ? '取消收藏' : '收藏这道题'}">${q.fav ? '★' : '☆'}</button>${start + i + 1}. <span class="tag b">${TYPE_NAME[q.type] || ''}</span>${tags}${esc(cleanText(q.stem))}</div>
      ${opts}
      ${q.answer ? `<div class="a">答案：${esc(q.answer)}${q.myAnswer ? `　我的答案：${esc(q.myAnswer)}` : ''}</div>`
        : '<div class="a" style="color:#9a6b00">答案：暂无（可点「编辑」补，或交卷后重抓自动补全）</div>'}
      ${q.explain ? `<div style="color:#8b95a7;font-size:12.5px;margin-top:4px">解析：${esc(cleanText(q.explain))}</div>` : ''}
      <div class="row" style="margin-top:8px"><button class="btn ghost sm edit" data-id="${esc(q.id)}">编辑</button></div>
    </div>`;
  }).join('');

  const pager = pages > 1 ? `<div class="row" style="justify-content:center;gap:10px;padding:12px 0">
      <button class="btn ghost sm" id="pgPrev" ${qPage === 0 ? 'disabled' : ''}>上一页</button>
      <span class="sub" style="margin:0">第 ${qPage + 1} / ${pages} 页 · 共 ${list.length} 题</span>
      <button class="btn ghost sm" id="pgNext" ${qPage >= pages - 1 ? 'disabled' : ''}>下一页</button>
    </div>` : `<div class="sub" style="padding:10px 0">共 ${list.length} 题</div>`;

  $('qList').innerHTML = items + pager;

  $('qList').querySelectorAll('button.fav').forEach(b => {
    b.onclick = ev => {
      ev.stopPropagation();
      const q = list.find(x => x.id === b.dataset.id);
      if (q) toggleFav(q);
    };
  });
  $('qList').querySelectorAll('button.edit').forEach(b => {
    b.onclick = ev => {
      ev.stopPropagation();
      const q = list.find(x => x.id === b.dataset.id);
      if (q) openEdit(q);
    };
  });

  const prev = $('pgPrev');
  const next = $('pgNext');
  const goPage = n => {
    qPage = n;
    showQuestions(course, section, kw);
    const el = $('qList');
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start' });
  };
  if (prev) prev.onclick = () => { if (qPage > 0) goPage(qPage - 1); };
  if (next) next.onclick = () => { if (qPage < pages - 1) goPage(qPage + 1); };
}

$('search').oninput = () => renderBank();
$('btnOpenPractice').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('practice.html') });

/* ---------- 收藏 ---------- */
async function toggleFav(q) {
  const bank = await getBank();
  const arr = bank.courses?.[q.course]?.sections?.[q.section] || [];
  const target = arr.find(x => x.id === q.id);
  if (!target) return toast('题目已被删除，刷新看看');
  target.fav = !target.fav;
  bank.updated = Date.now();
  await chrome.storage.local.set({ [BANK_KEY]: bank });
  window.__bankCache = bank;
  toast(target.fav ? '已收藏' : '已取消收藏');
  renderBank();
}

let favOnly = false;
$('btnFavOnly').onclick = () => {
  favOnly = !favOnly;
  $('btnFavOnly').textContent = favOnly ? '显示全部' : '只看收藏';
  if (!favOnly) return renderBank();
  const all = flatten(window.__bankCache || { courses: {} });
  if (!all.some(q => q.fav)) toast('还没有收藏的题，点题目左边的 ☆ 收藏');
  showQuestions('', '', ($('search').value || '').trim());
};

/* ---------- 编辑题目 ---------- */
function openEdit(q) {
  const old = $('editMask');
  if (old) old.remove();
  const mask = document.createElement('div');
  mask.id = 'editMask';
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(16,24,40,.45);z-index:99;display:flex;align-items:center;justify-content:center;padding:20px';
  const optsText = (q.options || []).map(o => `${o.key}. ${cleanText(o.text)}`).join('\n');
  mask.innerHTML = `<div style="background:#fff;border-radius:14px;max-width:640px;width:100%;max-height:88vh;overflow:auto;padding:20px 22px;box-shadow:0 18px 50px rgba(16,24,40,.25)">
    <div style="font-weight:600;font-size:16px;margin-bottom:4px">编辑题目</div>
    <div style="color:#8b95a7;font-size:12.5px;margin-bottom:14px">${esc(q.course || '')} · ${esc(q.section || '')}</div>
    <div style="font-size:13px;color:#5a6a85;margin-bottom:6px">题干</div>
    <textarea id="edStem" style="width:100%;min-height:74px;border:1px solid #dbe3f0;border-radius:8px;padding:9px 10px;font:inherit;resize:vertical"></textarea>
    <div style="font-size:13px;color:#5a6a85;margin:12px 0 6px">选项（一行一个，A. / B. 开头；判断题写两行）</div>
    <textarea id="edOpts" style="width:100%;min-height:110px;border:1px solid #dbe3f0;border-radius:8px;padding:9px 10px;font:inherit;resize:vertical"></textarea>
    <div style="display:flex;gap:12px;margin-top:12px">
      <div style="flex:0 0 150px"><div style="font-size:13px;color:#5a6a85;margin-bottom:6px">正确答案</div>
        <input id="edAns" style="width:100%;border:1px solid #dbe3f0;border-radius:8px;padding:9px 10px;font:inherit" placeholder="如 B 或 ABD" /></div>
      <div style="flex:1"><div style="font-size:13px;color:#5a6a85;margin-bottom:6px">解析（可空）</div>
        <input id="edExp" style="width:100%;border:1px solid #dbe3f0;border-radius:8px;padding:9px 10px;font:inherit" /></div>
    </div>
    <div class="row" style="justify-content:flex-end;margin-top:18px">
      <button class="btn ghost" id="edCancel">取消</button>
      <button class="btn" id="edSave">保存</button>
    </div>
  </div>`;
  document.body.appendChild(mask);
  $('edStem').value = q.stem || '';
  $('edOpts').value = optsText;
  $('edAns').value = q.answer || '';
  $('edExp').value = q.explain || '';

  /* 关窗前比对一次，改过又没保存就拦一下 */
  const snapshot = () => [$('edStem').value, $('edOpts').value, $('edAns').value, $('edExp').value].join('\n');
  const initial = snapshot();
  const close = () => {
    if (snapshot() !== initial && !confirm('修改尚未保存，确定退出吗？')) return;
    document.removeEventListener('keydown', onEsc);
    mask.remove();
  };
  const onEsc = e => { if (e.key === 'Escape') close(); };

  $('edCancel').onclick = close;
  mask.onclick = e => { if (e.target === mask) close(); };
  document.addEventListener('keydown', onEsc);
  $('edStem').focus();

  $('edSave').onclick = async () => {
    const stem = $('edStem').value.trim();
    if (stem.length < 2) return toast('题干太短了');
    const options = [];
    $('edOpts').value.split(/\r?\n/).map(x => x.trim()).filter(Boolean).forEach(line => {
      const m = line.match(/^([A-Ha-h])\s*[.、．)）:：]?\s*(.*)$/);
      if (m && m[2]) options.push({ key: m[1].toUpperCase(), text: m[2].trim() });
      else if (options.length < 8) options.push({ key: String.fromCharCode(65 + options.length), text: line });
    });
    const answer = $('edAns').value.trim().toUpperCase().replace(/[^A-Z]/g, '');
    const explain = $('edExp').value.trim();

    const bank = await getBank();
    const arr = bank.courses?.[q.course]?.sections?.[q.section] || [];
    const target = arr.find(x => x.id === q.id);
    if (!target) { toast('题目已被删除'); mask.remove(); return; }
    target.stem = stem;
    target.options = options;
    target.answer = answer;
    target.explain = explain;
    target.edited = Date.now();
    bank.updated = Date.now();
    await chrome.storage.local.set({ [BANK_KEY]: bank });
    window.__bankCache = bank;
    document.removeEventListener('keydown', onEsc);
    mask.remove();
    toast('已保存');
    renderBank();
  };
}

/* ---------- 题库体检 ---------- */
/* 只报能明确判定的毛病：没答案、选项不够、答案字母对不上选项。
   题干太短也算，多半是抓到了半截。 */
function inspect(q) {
  const issues = [];
  const stem = cleanText(q.stem || '');
  const opts = (q.options || []).filter(o => o && String(o.text || '').trim());
  if (!stem) issues.push('题干为空');
  else if (stem.length < 5) issues.push('题干过短');
  if (!q.answer) issues.push('没有答案');
  if (q.type === 'single' || q.type === 'multi') {
    if (opts.length < 4) issues.push(`选项只有 ${opts.length} 个`);
  } else if (q.type === 'judge') {
    if (opts.length < 2) issues.push('判断选项缺失');
  } else if (!opts.length) {
    issues.push('没有选项');
  }
  const ans = String(q.answer || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (ans && !/[对错]/.test(String(q.answer))) {
    const keys = new Set(opts.map(o => String(o.key || '').toUpperCase()));
    const miss = [...ans].filter(k => !keys.has(k));
    if (miss.length) issues.push(`答案 ${miss.join('')} 没有对应选项`);
    if (q.type === 'single' && ans.length > 1) issues.push('单选题有多个答案');
  }
  return issues;
}

$('btnCheckup').onclick = async () => {
  const bank = await getBank();
  const list = flatten(bank);
  const box = $('checkupBox');
  if (!list.length) { box.innerHTML = '<div class="empty">题库是空的</div>'; return toast('题库为空'); }

  const bad = list.map(q => ({ q, issues: inspect(q) })).filter(x => x.issues.length);
  const tally = {};
  bad.forEach(x => x.issues.forEach(i => { tally[i] = (tally[i] || 0) + 1; }));
  const cnt = k => tally[k] || 0;

  if (!bad.length) {
    box.innerHTML = `<div class="qitem"><div class="t" style="font-weight:400">体检完成：${list.length} 道题全部有答案、选项齐全。</div></div>`;
    return toast('体检通过，没有发现残缺题');
  }

  const head = `<div class="stats" style="margin-bottom:12px">
    <div class="stat"><u>总题数</u><b>${list.length}</b></div>
    <div class="stat"><u>有问题</u><b style="color:#c0392b">${bad.length}</b></div>
    <div class="stat"><u>没有答案</u><b>${cnt('没有答案')}</b></div>
    <div class="stat"><u>选项不全</u><b>${bad.filter(x => x.issues.some(i => /选项/.test(i))).length}</b></div>
    <div class="stat"><u>答案对不上</u><b>${bad.filter(x => x.issues.some(i => /答案.*对应选项|多个答案/.test(i))).length}</b></div>
  </div>
  <div class="row" style="margin-bottom:10px"><button class="btn ghost sm" id="btnCopyCheck">复制问题清单</button><span class="sub" style="margin:0">按顺序列出，最多显示 200 条</span></div>`;

  const items = bad.slice(0, 200).map((x, i) => `<div class="qitem">
    <div class="t" style="font-weight:400">${i + 1}. <span class="tag r">${x.issues.join(' / ')}</span>${esc(cleanText(x.q.stem).slice(0, 80))}</div>
    <div class="o">${esc(x.q.course)} · ${esc(x.q.section)} · 答案 ${esc(x.q.answer || '空')}</div>
    <div class="row" style="margin-top:6px"><button class="btn ghost sm go" data-course="${esc(x.q.course)}" data-section="${esc(x.q.section)}">定位到这一章</button></div>
  </div>`).join('');

  box.innerHTML = head + items + (bad.length > 200 ? `<div class="sub">还有 ${bad.length - 200} 条未显示，先修上面的</div>` : '');

  $('btnCopyCheck').onclick = async () => {
    const txt = bad.map((x, i) => `${i + 1}. [${x.issues.join('/')}] ${x.q.course} / ${x.q.section}：${cleanText(x.q.stem).slice(0, 60)}`).join('\n');
    try { await navigator.clipboard.writeText(txt); toast('已复制 ' + bad.length + ' 条'); } catch (e) { toast('复制失败，手动选一下吧'); }
  };
  box.querySelectorAll('button.go').forEach(b => {
    b.onclick = () => {
      favOnly = false;
      $('btnFavOnly').textContent = '只看收藏';
      curCourse = b.dataset.course;
      curSection = b.dataset.section;
      renderBank();
      const el = $('qList');
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' });
    };
  });
};

/* ---------- 单文件 HTML：题图 base64 内嵌，发微信里点开就能背 ---------- */
function buildMobileHtml(list) {
  const data = list.map(q => ({
    t: TYPE_NAME[q.type] || '题目',
    s: cleanText(q.stem),
    o: (q.options || []).map(o => ({ k: String(o.key || '').toUpperCase(), t: cleanText(o.text) })),
    a: String(q.answer || '').trim(),
    e: cleanText(q.explain || ''),
    m: (q.images || []).map(u => imgCache.get(u)).filter(Boolean)
  }));
  /* </script> 出现在题干里会提前截断页面，必须转义 */
  const json = JSON.stringify(data).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#2b6cf6">
<title>题库 · 手机背题</title>
<style>
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;background:#f4f6fa;color:#1d2433;font:16px/1.7 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;padding-bottom:86px}
header{position:sticky;top:0;z-index:5;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;background:#fff;border-bottom:1px solid #e6ebf4}
header b{font-size:16px}
#prog{color:#8b95a7;font-size:13px}
main{padding:14px 14px 0;max-width:720px;margin:0 auto}
.card{background:#fff;border-radius:14px;padding:16px 16px 18px;box-shadow:0 2px 12px rgba(28,45,80,.06)}
#meta{display:inline-block;background:#eef3ff;color:#2b6cf6;border-radius:6px;padding:2px 8px;font-size:12px;margin-bottom:10px}
#stem{font-size:17px;line-height:1.75;white-space:pre-wrap;font-weight:600;margin-bottom:12px}
#imgs img{max-width:100%;border-radius:10px;border:1px solid #e3e9f4;margin:6px 0;display:block}
.opt{display:flex;gap:10px;width:100%;text-align:left;border:1px solid #e3e9f4;background:#fbfcfe;border-radius:10px;padding:12px 14px;margin:8px 0;font:inherit;color:inherit;cursor:pointer}
.opt b{flex:0 0 24px;height:24px;border-radius:50%;background:#e7ecf6;color:#5b6779;font-size:13px;line-height:24px;text-align:center}
.opt.on{border-color:#2b6cf6;background:#eef3ff}
.opt.on b{background:#2b6cf6;color:#fff}
.opt.right{border-color:#12a05c;background:#eaf9f0}
.opt.right b{background:#12a05c;color:#fff}
.opt.wrong{border-color:#f0655a;background:#fff1ef}
.opt.wrong b{background:#f0655a;color:#fff}
.ans,.exp{border-radius:10px;padding:10px 12px;font-size:14.5px;margin-top:12px;display:none}
.ans{background:#eaf9f0;color:#0b6b3a;font-weight:600}
.exp{background:#f5f7fb;color:#5b6779;font-weight:400;white-space:pre-wrap}
.show{display:block!important}
footer{position:fixed;left:0;right:0;bottom:0;display:flex;gap:10px;padding:10px 14px calc(10px + env(safe-area-inset-bottom));background:#fff;border-top:1px solid #e6ebf4}
footer button{flex:1;border:0;border-radius:10px;padding:12px 0;font:inherit;font-weight:600;background:#eef1f7;color:#33405a}
footer button.main{background:#2b6cf6;color:#fff;flex:1.4}
@media (prefers-color-scheme:dark){
  body{background:#12161f;color:#dbe2ee}
  header,footer{background:#1a2030;border-color:#283247}
  .card{background:#1a2030;box-shadow:none;border:1px solid #283247}
  #meta{background:#22304c;color:#8ab4ff}
  .opt{background:#1f2736;border-color:#33405a}
  .opt b{background:#2b3549;color:#aab6cc}
  .opt.on{background:#22304c;border-color:#4b86ff}
  .exp{background:#232c3f;color:#aab6cc}
  footer button{background:#232c3f;color:#dbe2ee}
  footer button.main{background:#2b6cf6;color:#fff}
}
</style></head>
<body>
<header><b>题库背题</b><span id="prog">1 / 1</span></header>
<main><div class="card">
  <div id="meta"></div>
  <div id="stem"></div>
  <div id="imgs"></div>
  <div id="opts"></div>
  <div class="ans" id="ans"></div>
  <div class="exp" id="exp"></div>
</div></main>
<footer>
  <button id="prev">上一题</button>
  <button id="show">看答案</button>
  <button class="main" id="next">下一题</button>
</footer>
<script>
var DATA = ${json};
var i = 0, picked = {}, revealed = false;
function norm(s){ return String(s == null ? '' : s).replace(/[^A-Za-z]/g, '').toUpperCase().split('').sort().join(''); }
function judgeKey(s){
  var t = String(s == null ? '' : s).trim();
  if (/^(对|正确|√|T|true)$/i.test(t)) return 'A';
  if (/^(错|错误|×|F|false)$/i.test(t)) return 'B';
  return t;
}
function answerOf(q){ return q.t === '判断题' ? judgeKey(q.a) : q.a; }
function render(){
  var q = DATA[i];
  document.getElementById('prog').textContent = (i + 1) + ' / ' + DATA.length;
  document.getElementById('meta').textContent = q.t;
  document.getElementById('stem').textContent = q.s;
  var imgs = document.getElementById('imgs');
  imgs.innerHTML = '';
  (q.m || []).forEach(function(src){
    var g = document.createElement('img');
    g.src = src;
    imgs.appendChild(g);
  });
  picked = {}; revealed = false;
  var box = document.getElementById('opts');
  box.innerHTML = '';
  (q.o || []).forEach(function(o){
    var b = document.createElement('button');
    b.className = 'opt';
    b.setAttribute('data-k', o.k);
    var k = document.createElement('b'); k.textContent = o.k;
    var t = document.createElement('span'); t.textContent = o.t;
    b.appendChild(k); b.appendChild(t);
    b.onclick = function(){ choose(o.k); };
    box.appendChild(b);
  });
  document.getElementById('ans').className = 'ans';
  document.getElementById('exp').className = 'exp';
  document.getElementById('show').style.display = q.o && q.o.length ? 'none' : '';
  window.scrollTo(0, 0);
}
function choose(k){
  if (revealed) return;
  var q = DATA[i];
  picked[k] = !picked[k];
  Array.prototype.forEach.call(document.querySelectorAll('.opt'), function(b){
    b.classList.toggle('on', !!picked[b.getAttribute('data-k')]);
  });
  if (q.t !== '多选题') reveal();
}
function reveal(){
  var q = DATA[i];
  revealed = true;
  var right = norm(answerOf(q));
  Array.prototype.forEach.call(document.querySelectorAll('.opt'), function(b){
    var k = b.getAttribute('data-k');
    b.classList.remove('on');
    if (right.indexOf(k) >= 0) b.classList.add('right');
    else if (picked[k]) b.classList.add('wrong');
    b.onclick = null;
  });
  var ans = document.getElementById('ans');
  ans.textContent = q.a ? ('正确答案：' + (q.t === '判断题' ? (judgeKey(q.a) === 'A' ? '对' : '错') + '（' + q.a + '）' : q.a)) : '题库里没有这道题的答案';
  ans.className = 'ans show';
  if (q.e){ var e = document.getElementById('exp'); e.textContent = '解析：' + q.e; e.className = 'exp show'; }
  document.getElementById('show').style.display = 'none';
}
document.getElementById('show').onclick = reveal;
document.getElementById('next').onclick = function(){
  if (i < DATA.length - 1){ i++; render(); } else { alert('已经是最后一题了'); }
};
document.getElementById('prev').onclick = function(){ if (i > 0){ i--; render(); } };
document.addEventListener('keydown', function(e){
  if (e.key === 'ArrowRight') document.getElementById('next').click();
  if (e.key === 'ArrowLeft') document.getElementById('prev').click();
});
render();
</script>
</body></html>`;
}

$('btnExportHtml').onclick = async () => {
  const bank = await getBank();
  const list = flatten(bank);
  if (!list.length) return toast('题库为空');

  const urls = [...new Set(list.flatMap(q => q.images || []))];
  const btn = $('btnExportHtml');
  const old = btn.textContent;
  btn.disabled = true;
  try {
    let done = 0;
    await mapLimit(urls, 4, async u => {
      await fetchImgData(u);
      done++;
      if (done % 3 === 0 || done === urls.length) btn.textContent = `图片 ${done}/${urls.length}`;
    });
    download(`题库-手机背题-${today()}.html`, buildMobileHtml(list), 'text/html;charset=utf-8');
    const okImgs = urls.filter(u => imgCache.get(u)).length;
    toast(urls.length
      ? `已导出 ${list.length} 题、${okImgs}/${urls.length} 张图，发微信点开就能背`
      : `已导出 ${list.length} 题，单文件 HTML`);
  } catch (e) {
    toast('导出失败：' + (e.message || e));
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
};

/* ---------- 备份 ---------- */
async function renderBackupStats() {
  const { all } = await renderCount();
  $('bankSub').textContent = `备份 · 当前 ${all.length} 题`;
}

const BACKUP_AT_KEY = 'tk_backup_at';

function csvCell(v) {
  const s = String(v == null ? '' : v).replace(/\r?\n/g, ' ');
  return /[",]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/* CSV 用 CRLF + UTF-8 BOM：Excel 双击直接分列不乱码，WPS 也认 */
function buildCsv(list, withWrong) {
  const head = ['序号', '课程', '章节', '题型', '题干', '选项A', '选项B', '选项C', '选项D', '选项E',
    '正确答案', '我的答案', '含图', '图片链接', '来源URL'];
  const lines = [head.map(csvCell).join(',')];
  list.forEach((q, i) => {
    const opt = k => cleanText((q.options || []).find(o => o.key === k)?.text || '');
    lines.push([String(i + 1), q.course, q.section, TYPE_NAME[q.type] || '', cleanText(q.stem),
      opt('A'), opt('B'), opt('C'), opt('D'), opt('E'), q.answer || '', q.myAnswer || '',
      q.hasImage ? '是' : '否', (q.images || [])[0] || '', q.frame || ''].map(csvCell).join(','));
  });
  return lines.join('\r\n') + '\r\n';
}

async function renderBackupAge() {
  const el = $('backupAge');
  if (!el) return;
  const s = await chrome.storage.local.get(BACKUP_AT_KEY);
  const at = s[BACKUP_AT_KEY];
  if (!at) {
    el.textContent = '还没备份过。第一次用就先点一下「导出 JSON（可恢复）」，存到网盘或 E 盘。';
    el.style.color = '#c0392b';
    return;
  }
  const days = Math.floor((Date.now() - at) / 86400000);
  const d = new Date(at);
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  el.textContent = `上次备份：${ymd}（${days === 0 ? '今天' : days + ' 天前'}）`;
  el.style.color = days >= 7 ? '#c0392b' : '#5a6a85';
}

$('btnExportJson').onclick = async () => {
  const bank = await getBank();
  download(`题库备份-${today()}.json`, JSON.stringify(bank, null, 2), 'application/json');
  await chrome.storage.local.set({ [BACKUP_AT_KEY]: Date.now() });
  renderBackupAge();
  toast(`已导出 JSON · 共 ${flatten(bank).length} 题`);
};

$('btnExportCsv').onclick = async () => {
  const bank = await getBank();
  const list = flatten(bank);
  if (!list.length) return toast('题库为空');
  download(`题库-全部-${today()}.csv`, buildCsv(list), 'text/csv;charset=utf-8');
  toast(`已导出 ${list.length} 题到 CSV`);
};

/* 卡片文本：一行一题、TAB 分列，Anki / 手机背题 App 直接认 */
const cardCell = v => String(v == null ? '' : v).replace(/\t/g, ' ').replace(/\r?\n/g, ' ').trim();

function buildCardText(list) {
  return list.map(q => {
    const opt = k => cardCell((q.options || []).find(o => String(o.key).toUpperCase() === k)?.text || '');
    return [cardCell(cleanText(q.stem)), opt('A'), opt('B'), opt('C'), opt('D'),
      cardCell(q.answer), cardCell(cleanText(q.explain))].join('\t');
  }).join('\r\n') + '\r\n';
}

$('btnExportCard').onclick = async () => {
  const bank = await getBank();
  const list = flatten(bank);
  if (!list.length) return toast('题库为空');
  download(`题库-卡片-${today()}.txt`, buildCardText(list), 'text/plain;charset=utf-8');
  toast(`已导出 ${list.length} 题，TAB 分隔的 7 列`);
};

/* ---------- Word（图片内嵌）：题图 fetch 成 base64 塞进 HTML，换电脑也不会裂 ---------- */
const imgCache = new Map();

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

async function fetchImgData(url) {
  if (imgCache.has(url)) return imgCache.get(url);
  let out = null;
  try {
    /* 在线课程平台的图要带登录 Cookie 才给，credentials 必须 include */
    const r = await fetch(url, { credentials: 'include', cache: 'force-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const b = await r.blob();
    if (!/^image\//.test(b.type) || b.size > 4 * 1024 * 1024) throw new Error('不是图片或太大');
    out = await blobToDataUrl(b);
  } catch (e) {
    out = null;
  }
  imgCache.set(url, out);
  return out;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

$('btnExportWordImg').onclick = async () => {
  const bank = await getBank();
  const list = flatten(bank);
  if (!list.length) return toast('题库为空');

  const urls = [...new Set(list.flatMap(q => q.images || []))];
  const btn = $('btnExportWordImg');
  const old = btn.textContent;
  let done = 0;
  btn.disabled = true;
  try {
    await mapLimit(urls, 4, async u => {
      await fetchImgData(u);
      done++;
      if (done % 3 === 0 || done === urls.length) btn.textContent = `图片 ${done}/${urls.length}`;
    });

    const html = list.map((q, i) => {
      const opts = (q.options || []).map(o =>
        `<p class="o">${esc(o.key)}. ${esc(cleanText(o.text))}</p>`).join('');
      const imgs = (q.images || []).map(u => {
        const d = imgCache.get(u);
        return d ? `<p><img src="${d}" /></p>` : `<p class="o">［图片抓取失败，原链接：${esc(u)}］</p>`;
      }).join('');
      return `<div class="q"><p class="s">${i + 1}. 【${TYPE_NAME[q.type] || '题目'}】${esc(cleanText(q.stem))}</p>
        ${imgs}${opts}
        <p class="a">答案：${esc(q.answer || '（题库没有答案）')}</p>
        ${q.explain ? `<p class="e">解析：${esc(cleanText(q.explain))}</p>` : ''}</div>`;
    }).join('');

    const doc = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>题库</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View></w:WordDocument></xml><![endif]-->
<style>
body{font-family:"微软雅黑","宋体";font-size:11pt;line-height:1.7;color:#222}
h1{font-size:16pt;text-align:center;margin:0 0 6pt}
.sub{text-align:center;color:#777;font-size:9pt;margin-bottom:16pt}
.q{margin:0 0 14pt;padding-bottom:8pt;border-bottom:1px solid #ddd}
.s{font-weight:600;margin:0 0 4pt}
.o{margin:0 0 2pt 16pt}
.a{color:#0b6b3a;margin:4pt 0 0}
.e{color:#666;margin:2pt 0 0}
img{max-width:520pt;height:auto}
</style></head><body>
<h1>课程题库</h1>
<div class="sub">共 ${list.length} 题 · 导出于 ${today()} · 图片已内嵌</div>
${html}
</body></html>`;

    download(`题库-含图-${today()}.doc`, doc, 'application/msword');
    const okImgs = urls.filter(u => imgCache.get(u)).length;
    toast(urls.length
      ? `已导出 ${list.length} 题，${okImgs}/${urls.length} 张图内嵌成功`
      : `已导出 ${list.length} 题（题库里没有图片）`);
  } catch (e) {
    toast('导出失败：' + (e.message || e));
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
};

$('btnExportExcel').onclick = async () => {
  const bank = await getBank();
  const list = flatten(bank);
  if (!list.length) return toast('题库为空');
  const cell = (v, st) => `<Cell${st ? ` ss:StyleID="${st}"` : ''}><Data ss:Type="String">${escXml(v)}</Data></Cell>`;
  const head = ['序号', '课程', '章节', '题型', '题干', '选项A', '选项B', '选项C', '选项D', '选项E', '正确答案', '我的答案', '含图', '图片链接', '来源URL']
    .map(h => cell(h, 'hd')).join('');
  const rows = list.map((q, i) => {
    const opt = k => cleanText((q.options || []).find(o => o.key === k)?.text || '');
    return `<Row>${[String(i + 1), q.course, q.section, TYPE_NAME[q.type] || '', cleanText(q.stem),
      opt('A'), opt('B'), opt('C'), opt('D'), opt('E'), q.answer || '', q.myAnswer || '',
      q.hasImage ? '是' : '否', (q.images || [])[0] || '', q.frame || ''].map(v => cell(v)).join('')}</Row>`;
  }).join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Styles><Style ss:ID="hd"><Font ss:Bold="1"/></Style></Styles>
<Worksheet ss:Name="题库"><Table><Row>${head}</Row>${rows}</Table></Worksheet></Workbook>`;
  download(`题库-全部-${today()}.xls`, xml, 'application/vnd.ms-excel');
  toast(`已导出 ${list.length} 题`);
};

/* 合并导入：只增不改。新题追加，老题（同 id 或同题干）跳过，绝不覆盖本地已有内容和答案 */
$('fileImport').onchange = e => {
  const f = e.target.files[0];
  if (!f) return;
  const fr = new FileReader();
  fr.onload = async () => {
    let data;
    try { data = JSON.parse(fr.result); } catch (err) { toast('文件不是合法 JSON'); e.target.value = ''; return; }
    if (!data.courses) { toast('不像是本题库导出的文件'); e.target.value = ''; return; }

    const bank = await getBank();
    let added = 0, skipped = 0, bad = 0;
    const incoming = [];
    Object.entries(data.courses).forEach(([course, c]) => {
      Object.entries(c.sections || {}).forEach(([section, arr]) => {
        (Array.isArray(arr) ? arr : []).forEach(q => {
          if (!q || !q.stem) { bad++; return; }
          incoming.push({ q, course, section: q.section || section });
        });
      });
    });

    /* 全库索引一次，避免每道题都完整遍历：按 id 和归一化题干各建一张表 */
    const byId = new Map();
    const byStem = new Map();
    Object.entries(bank.courses || {}).forEach(([course, c]) => {
      Object.entries(c.sections || {}).forEach(([section, arr]) => {
        (arr || []).forEach(x => {
          byId.set(x.id, x);
          const k = normKey(x.stem);
          if (k) byStem.set(k, x);
        });
      });
    });

    incoming.forEach(({ q, course, section }) => {
      const nk = normKey(q.stem);
      if ((q.id && byId.has(q.id)) || (nk && byStem.has(nk))) { skipped++; return; }
      const c = (bank.courses[course] ||= { sections: {} });
      const dst = (c.sections[section] ||= []);
      /* 生成一个不冲突的 id：同学的 id 可能和自己的撞车 */
      let id = q.id || ('imp-' + Date.now().toString(36) + '-' + added);
      if (byId.has(id)) id = 'imp-' + id + '-' + added;
      const item = { ...q, id, course, section };
      dst.push(item);
      byId.set(id, item);
      if (nk) byStem.set(nk, item);
      added++;
    });

    bank.updated = Date.now();
    await chrome.storage.local.set({ [BANK_KEY]: bank });
    window.__bankCache = bank;

    const msg = `合并完成：新增 <b>${added}</b> 题，跳过已有 <b>${skipped}</b> 题${bad ? `，忽略无效 <b>${bad}</b> 条` : ''}。现有题库共 <b>${flatten(bank).length}</b> 题，原有内容未被修改。`;
    const box = $('impResult2');
    if (box) box.innerHTML = `<div class="qitem"><div class="t" style="font-weight:400;line-height:1.7">${msg}</div></div>`;
    toast(`导入完成，新增 ${added} 题，跳过 ${skipped} 题`);
    renderCount();
    if (!$('tab-bank').classList.contains('hide')) renderBank();
    e.target.value = '';
  };
  fr.readAsText(f, 'utf-8');
};

/* 清空：按钮 → 手输「确认清空」 → 系统确认框，三道关都过才删 */
$('btnClear').onclick = () => {
  $('clearConfirm').classList.remove('hide');
  $('clearWord').value = '';
  $('btnClearGo').disabled = true;
  $('clearWord').focus();
};
$('clearWord').oninput = e => {
  $('btnClearGo').disabled = e.target.value.trim() !== '确认清空';
};
$('btnClearCancel').onclick = () => {
  $('clearConfirm').classList.add('hide');
  $('clearWord').value = '';
  $('btnClearGo').disabled = true;
};
$('btnClearGo').onclick = async () => {
  if ($('clearWord').value.trim() !== '确认清空') return;
  if (!confirm('最后确认：题库里的题目、收藏、我的答案都会被删掉，且无法恢复。确定？')) return;
  await chrome.storage.local.remove(BANK_KEY);
  window.__bankCache = { courses: {}, updated: 0 };
  $('clearConfirm').classList.add('hide');
  toast('已清空');
  renderBank();
};

/* ---------- 数据看板 ---------- */
const STATS_KEY = 'tk_stats';
const dayStr = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function renderDashboard() {
  const s = (await chrome.storage.local.get(STATS_KEY))[STATS_KEY] || { days: {}, types: {} };
  const days = s.days || {};
  const types = s.types || {};
  const sum = o => Object.values(o).reduce((a, b) => ({ t: a.t + (b.t || 0), r: a.r + (b.r || 0) }), { t: 0, r: 0 });
  const total = sum(days);
  const rate = total.t ? Math.round(total.r / total.t * 100) : 0;

  $('stOverview').innerHTML = `
    <div class="stat"><u>总做题量</u><b>${total.t}</b></div>
    <div class="stat"><u>答对</u><b style="color:#12864a">${total.r}</b></div>
    <div class="stat"><u>总正确率</u><b>${total.t ? rate + '%' : '—'}</b></div>
    <div class="stat"><u>有记录天数</u><b>${Object.keys(days).filter(k => days[k] && days[k].t).length}</b></div>`;

  /* 最近 7 天柱状图：柱高按区间最大值等比，绿色部分为答对 */
  const list = [];
  const now = new Date();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const k = dayStr(d);
    list.push({ k, label: `${d.getMonth() + 1}/${d.getDate()}`, ...(days[k] || { t: 0, r: 0 }) });
  }
  const max = Math.max(1, ...list.map(x => x.t));
  const bars = $('stBars');
  if (!list.some(x => x.t)) {
    bars.innerHTML = '<div class="empty">最近 7 天还没有做题记录</div>';
  } else {
    bars.innerHTML = `<div style="display:flex;align-items:flex-end;gap:10px;height:170px;padding:8px 4px 0">${
      list.map(x => {
        const h = Math.round(x.t / max * 130);
        const rh = x.t ? Math.round(x.r / x.t * h) : 0;
        return `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:6px" title="${x.k}：${x.t} 题，答对 ${x.r} 题">
          <div style="font-size:12px;color:#5b6779">${x.t || ''}</div>
          <div style="width:100%;max-width:54px;height:${Math.max(3, h)}px;background:#ffe2c2;border-radius:6px 6px 0 0;display:flex;align-items:flex-end">
            <div style="width:100%;height:${rh}px;background:#59b98a;border-radius:6px 6px 0 0"></div>
          </div>
          <div style="font-size:12px;color:#8b95a7">${x.label}</div>
        </div>`;
      }).join('')}</div>`;
  }

  /* 各题型正确率排行 */
  const rows = Object.entries(types)
    .filter(([, v]) => v && v.t)
    .map(([k, v]) => ({ k, t: v.t, r: v.r, rate: Math.round(v.r / v.t * 100) }))
    .sort((a, b) => b.rate - a.rate || b.t - a.t);
  $('stTypes').innerHTML = rows.length ? rows.map((x, i) => `
    <div class="qitem" style="padding:10px 12px">
      <div class="t" style="font-weight:400">
        <span class="tag b">${i + 1}</span>${esc(TYPE_NAME[x.k] || x.k)}
        <b style="float:right;color:${x.rate >= 80 ? '#12864a' : x.rate >= 60 ? '#b45309' : '#c0392b'}">${x.rate}%</b>
      </div>
      <div class="o">共 ${x.t} 题，答对 ${x.r} 题
        <span style="display:inline-block;margin-left:10px;width:120px;height:6px;background:#eef1f6;border-radius:3px;vertical-align:middle">
          <span style="display:block;height:6px;width:${x.rate}%;background:#59b98a;border-radius:3px"></span>
        </span>
      </div>
    </div>`).join('') : '<div class="empty">还没有做题记录</div>';
}

$('btnResetStats').onclick = async () => {
  if (!confirm('清空做题统计？题库和错题本不受影响。')) return;
  await chrome.storage.local.remove(STATS_KEY);
  renderDashboard();
  toast('统计已清空');
};

/* ---------- 设置 ---------- */
const AI_KEY = 'tk_ai';

async function loadSettings() {
  const s = (await chrome.storage.local.get(AI_KEY))[AI_KEY] || {};
  $('setBase').value = s.baseUrl || 'https://api.deepseek.com/v1';
  $('setKey').value = s.apiKey || '';
  $('setModel').value = s.model || 'deepseek-chat';
  $('setOcrKey').value = s.ocrKey || '';
  $('setOcrSecret').value = s.ocrSecret || '';
  $('aiSetState').innerHTML = s.apiKey
    ? `已保存 Key（${esc(s.apiKey.slice(0, 6))}…${esc(s.apiKey.slice(-4))}），模型 ${esc(s.model || 'deepseek-chat')}`
    : '还没配置 AI——练习页的「AI 解析」会提示你先来填 Key。';
  $('ocrSetState').textContent = s.ocrKey ? '已保存百度 OCR Key。' : '未配置 OCR（可选）。';
}

$('btnSaveAi').onclick = async () => {
  const baseUrl = $('setBase').value.trim().replace(/\/+$/, '');
  const apiKey = $('setKey').value.trim();
  const model = $('setModel').value.trim() || 'deepseek-chat';
  if (baseUrl && !/^https:\/\/.+/i.test(baseUrl)) return toast('Base URL 要以 https:// 开头');
  const s = (await chrome.storage.local.get(AI_KEY))[AI_KEY] || {};
  await chrome.storage.local.set({ [AI_KEY]: { ...s, baseUrl, apiKey, model } });
  await loadSettings();
  toast('已保存');
};

$('btnClearAi').onclick = async () => {
  const s = (await chrome.storage.local.get(AI_KEY))[AI_KEY] || {};
  await chrome.storage.local.set({ [AI_KEY]: { ...s, baseUrl: '', apiKey: '', model: '' } });
  await loadSettings();
  toast('已清除 AI 配置');
};

$('btnTestAi').onclick = async () => {
  const baseUrl = ($('setBase').value.trim() || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
  const apiKey = $('setKey').value.trim();
  if (!apiKey) return toast('先填 API Key');
  $('aiSetState').textContent = '测试中…';
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15000);
    const r = await fetch(baseUrl + '/models', { headers: { Authorization: 'Bearer ' + apiKey }, signal: ctl.signal });
    clearTimeout(timer);
    if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 120)}`);
    const j = await r.json().catch(() => ({}));
    const names = (j.data || []).map(m => m.id).filter(Boolean).slice(0, 6);
    $('aiSetState').textContent = '连接成功' + (names.length ? `，可用模型：${names.join(' / ')}` : '');
  } catch (e) {
    $('aiSetState').textContent = '连接失败：' + (e.name === 'AbortError' ? '超时（15 秒）' : (e.message || e));
  }
};

$('btnSaveOcr').onclick = async () => {
  const ocrKey = $('setOcrKey').value.trim();
  const ocrSecret = $('setOcrSecret').value.trim();
  const s = (await chrome.storage.local.get(AI_KEY))[AI_KEY] || {};
  await chrome.storage.local.set({ [AI_KEY]: { ...s, ocrKey, ocrSecret } });
  await loadSettings();
  toast(ocrKey && ocrSecret ? 'OCR 已保存' : '要两个都填才能用');
};

$('btnClearOcr').onclick = async () => {
  const s = (await chrome.storage.local.get(AI_KEY))[AI_KEY] || {};
  await chrome.storage.local.set({ [AI_KEY]: { ...s, ocrKey: '', ocrSecret: '' } });
  await loadSettings();
  toast('已清除 OCR 配置');
};

/* ---------- 启动 ---------- */
window.TK = {
  toast, stats, getBank, flatten, cleanText, mergeIntoBank, renderCount, download,
  esc, escXml, today, TYPE_NAME, qualityOf, LEVEL
};

(async () => {
  try {
    const m = chrome.runtime.getManifest();
    $('ver').textContent = 'v' + (m.version_name || m.version);
  } catch (e) { /* 拿不到版本号不影响使用 */ }
  const bank = await getBank();
  window.__bankCache = bank;
  renderDiag();
  renderCount();
})();

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch[BANK_KEY]) {
    window.__bankCache = ch[BANK_KEY].newValue;
    renderCount();
    if (!$('tab-bank').classList.contains('hide')) renderBank();
  }
});



const KEY = 'tk_bank';

try {
  const m = chrome.runtime.getManifest();
  document.getElementById('ver').textContent = 'v' + (m.version_name || m.version);
} catch (e) { /* 拿不到版本不影响用 */ }

const tip = t => { document.getElementById('tip').textContent = t; };

/* 有些在线课程平台页面在装扩展/重载扩展之前就打开了，内容脚本不会补跑；
   这里手动注入一次，省得让用户自己刷新 */
document.getElementById('inject').onclick = async () => {
  let tab = null;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (e) { /* 读不到就按失败处理 */ }
  if (!tab || !/^https?:/i.test(tab.url || '')) {
    tip('请先切到要抓题的网页（http/https），再点这个按钮。');
    return;
  }
  try {
    /* 平时只有像题目页才自动出按钮，手动点这里就强制把这页当题目页 */
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => { window.__tkForcePanel = true; } });
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['extractor.js'] });
    tip('已注入。页面右下角会出现「题库」按钮；被别的窗口挡住的话，按住按钮可以拖开。');
  } catch (e) {
    tip('注入失败：' + (e && e.message ? e.message : e) + '。刷新一下在线课程平台页面再试。');
  }
};

function countAll(bank) {
  let n = 0;
  Object.values(bank?.courses || {}).forEach(c =>
    Object.values(c.sections || {}).forEach(a => (n += a.length))
  );
  return n;
}

function countAnswered(bank) {
  let n = 0;
  Object.values(bank?.courses || {}).forEach(c =>
    Object.values(c.sections || {}).forEach(a => a.forEach(q => { if (q.answer) n++; }))
  );
  return n;
}

async function render() {
  const { [KEY]: bank } = await chrome.storage.local.get(KEY);
  const total = countAll(bank);
  const answered = countAnswered(bank);
  document.getElementById('total').textContent = total;
  document.getElementById('answered').textContent = answered;

  const list = document.getElementById('list');
  if (!bank || !total) {
    list.innerHTML = '<div class="empty">还没有题目<br/>去在线课程平台作业页抓一次</div>';
    return;
  }
  const frag = document.createDocumentFragment();
  Object.entries(bank.courses || {}).forEach(([course, c]) => {
    const secs = Object.entries(c.sections || {});
    if (!secs.length) return;
    const block = document.createElement('div');
    block.className = 'course';
    const sum = secs.reduce((a, [, arr]) => a + arr.length, 0);
    block.innerHTML = `<div class="cname">${escapeHtml(course)} <span style="color:#2b6cf6">(${sum})</span></div>`;
    secs.forEach(([sec, arr]) => {
      const d = document.createElement('div');
      d.className = 'sec';
      d.innerHTML = `<span>${escapeHtml(sec)}</span><span>${arr.length}</span>`;
      block.appendChild(d);
    });
    frag.appendChild(block);
  });
  list.innerHTML = '';
  list.appendChild(frag);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

document.getElementById('workbench').onclick = () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('workbench.html') });
};

document.getElementById('open').onclick = () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('practice.html') });
};

document.getElementById('export').onclick = async () => {
  const { [KEY]: bank } = await chrome.storage.local.get(KEY);
  const blob = new Blob([JSON.stringify(bank || {}, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '题库备份-' + new Date().toISOString().slice(0, 10) + '.json';
  a.click();
};

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch[KEY]) render();
});

render();

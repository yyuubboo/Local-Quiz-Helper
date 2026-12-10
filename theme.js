/* 日间 / 夜间切换：工作台和练习页共用一份 localStorage，换页面也保持 */
(() => {
  const KEY = 'tk_dark';
  const root = document.documentElement;
  let on = false;
  try { on = localStorage.getItem(KEY) === '1'; } catch (e) { /* 隐私模式读不到就用默认浅色 */ }

  const paint = () => root.setAttribute('data-theme', on ? 'dark' : 'light');
  let btn = null;

  const render = () => {
    if (!btn) return;
    btn.textContent = on ? '☀ 日间' : '☾ 夜间';
    btn.title = on ? '切回浅色' : '切到深色，晚上不刺眼';
  };

  const mount = () => {
    if (document.querySelector('.themeBtn')) return;
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'themeBtn';
    btn.onclick = () => {
      on = !on;
      paint();
      render();
      try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) { /* 存不进去也不影响本次 */ }
    };
    render();
    document.body.appendChild(btn);
  };

  paint();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();

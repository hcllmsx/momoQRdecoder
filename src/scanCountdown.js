// 在当前页面中央显示延迟扫描或区域截图倒计时，不拦截页面操作。
(function () {
  const STATE_KEY = '__momoqrdecoder_scan_countdown';
  let state = window[STATE_KEY];
  if (state && state.timer) clearInterval(state.timer);
  if (state && state.element && state.element.parentNode) state.element.remove();

  if (!state || !state.listener) {
    state = {element: null, timer: null, listener: null};
    state.lastPointer = null;
    state.rememberPointer = (event) => {
      state.lastPointer = {x: event.clientX, y: event.clientY};
    };
    window.addEventListener('pointermove', state.rememberPointer, {passive: true});
    window.addEventListener('pointerdown', state.rememberPointer, {passive: true});
    state.listener = (msg, sender, sendResponse) => {
      const mode = msg && msg.__momoqrdecoder_start_countdown;
      if (mode !== 'scan' && mode !== 'region') return;

      if (state.timer) clearInterval(state.timer);
      if (state.element && state.element.parentNode) state.element.remove();

      const banner = document.createElement('div');
      banner.style.cssText = [
        'position:fixed',
        'top:50%',
        'left:50%',
        'transform:translate(-50%,-50%)',
        'z-index:2147483647',
        'padding:36px 72px',
        'border-radius:36px',
        'background:rgba(24,28,36,0.5)',
        'box-shadow:0 12px 54px rgba(0,0,0,0.28)',
        'color:rgba(255,255,255,0.9)',
        'font:700 84px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif',
        'letter-spacing:0.06em',
        'white-space:nowrap',
        'pointer-events:none',
        'user-select:none'
      ].join(';');
      banner.setAttribute('role', 'status');
      banner.setAttribute('aria-live', 'assertive');
      document.documentElement.appendChild(banner);
      state.element = banner;

      let seconds = 3;
      const updateText = () => {
        const key = mode === 'region' ? 'regionCountdown' : 'delayCountdown';
        const fallback = mode === 'region'
          ? seconds + ' 秒后开始框选二维码区域'
          : seconds + ' 秒后开始扫描二维码';
        banner.textContent = chrome.i18n.getMessage(key, [String(seconds)]) || fallback;
      };
      updateText();

      state.timer = setInterval(() => {
        seconds--;
        if (seconds > 0) {
          updateText();
          return;
        }

        clearInterval(state.timer);
        state.timer = null;
        banner.remove();
        state.element = null;
        // 等浏览器完成一次页面重绘，避免截图把刚移除的倒计时残影拍进去。
        requestAnimationFrame(() => requestAnimationFrame(() => {
          try {
            const anchor = state.lastPointer || {x: innerWidth / 2, y: innerHeight / 2};
            chrome.runtime.sendMessage({action: 'pageCountdownFinished', mode: mode, anchor: anchor});
          } catch (e) {
            // 扩展被重载时，忽略失效的后台连接。
          }
        }));
      }, 1000);

      // 告诉后台消息已收到，避免其将正常关闭的消息端口误判为注入失败。
      if (sendResponse) sendResponse({ok: true});
    };
    window[STATE_KEY] = state;
    chrome.runtime.onMessage.addListener(state.listener);
  }
})();

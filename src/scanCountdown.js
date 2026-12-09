// 在当前页面中央显示延迟扫描或区域截图倒计时，不拦截页面操作。
// 两种驱动方式，界面表现完全一致：
//   1) 页面自驱（Chromium）：到点后由本页面向后台发送 pageCountdownFinished；
//   2) 后台驱动（Firefox）：后台自己计时，到点后下发 __momoqrdecoder_end_countdown，
//      本脚本只负责显示/收起横幅，并应答 __momoqrdecoder_take_anchor（结果面板锚点）。
(function () {
  const STATE_KEY = '__momoqrdecoder_scan_countdown';
  const SCRIPT_VERSION = 3;
  let state = window[STATE_KEY];
  if (state && state.version !== SCRIPT_VERSION) {
    if (state.timer) clearInterval(state.timer);
    if (state.element && state.element.parentNode) state.element.remove();
    if (state.listener && chrome.runtime.onMessage) {
      try { chrome.runtime.onMessage.removeListener(state.listener); } catch (e) {}
    }
    if (state.rememberPointer) {
      window.removeEventListener('pointermove', state.rememberPointer);
      window.removeEventListener('pointerdown', state.rememberPointer);
    }
    state = null;
  }
  if (state && state.timer) clearInterval(state.timer);
  if (state && state.element && state.element.parentNode) state.element.remove();
  if (state) state.element = null;

  if (!state || !state.listener) {
    state = {version: SCRIPT_VERSION, element: null, timer: null, listener: null};
    state.lastPointer = null;
    state.showFailure = (message) => {
      const notice = document.createElement('div');
      notice.style.cssText = [
        'position:fixed', 'top:50%', 'left:50%', 'transform:translate(-50%,-50%)',
        'z-index:2147483647', 'max-width:calc(100vw - 40px)', 'padding:16px 24px',
        'border-radius:12px', 'background:rgba(150,35,35,0.94)', 'color:#fff',
        'box-shadow:0 8px 32px rgba(0,0,0,0.25)',
        'font:500 18px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif',
        'text-align:center', 'pointer-events:none'
      ].join(';');
      notice.textContent = message;
      document.documentElement.appendChild(notice);
      setTimeout(() => notice.remove(), 5000);
    };
    // 收起横幅并停止计时（后台驱动模式下由后台到点触发）
    state.removeBanner = () => {
      if (state.timer) { clearInterval(state.timer); state.timer = null; }
      if (state.element && state.element.parentNode) state.element.remove();
      state.element = null;
    };
    state.rememberPointer = (event) => {
      state.lastPointer = {x: event.clientX, y: event.clientY};
    };
    window.addEventListener('pointermove', state.rememberPointer, {passive: true});
    window.addEventListener('pointerdown', state.rememberPointer, {passive: true});
    state.listener = (msg, sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return;

      // 后台驱动：倒计时结束，收起横幅（后台随后自行执行任务）
      if (msg.__momoqrdecoder_end_countdown) {
        state.removeBanner();
        if (sendResponse) sendResponse({ok: true});
        return;
      }

      // 后台驱动：交出倒计时期间记录的鼠标位置，作为结果面板锚点
      if (msg.__momoqrdecoder_take_anchor) {
        const anchor = state.lastPointer || {x: innerWidth / 2, y: innerHeight / 2};
        if (sendResponse) sendResponse({anchor: anchor});
        return;
      }

      const mode = msg.__momoqrdecoder_start_countdown;
      if (mode !== 'scan' && mode !== 'region') return;

      const backgroundDriven = !!msg.backgroundDriven;
      let seconds = (typeof msg.seconds === 'number' && msg.seconds > 0)
        ? Math.round(msg.seconds)
        : 3;

      state.removeBanner();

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

        state.removeBanner();
        // 后台驱动：后台会在同一时刻接管，这里不再回传消息。
        if (backgroundDriven) return;

        console.info('[momoQR]', 'countdown.finished', mode);
        // 等浏览器完成一次页面重绘，避免截图把刚移除的倒计时残影拍进去。
        requestAnimationFrame(() => requestAnimationFrame(() => {
          try {
            const anchor = state.lastPointer || {x: innerWidth / 2, y: innerHeight / 2};
            // 微信备用引擎首次初始化可能较慢；超时给出提示，避免静默无反馈。
            const handoffTimer = setTimeout(() => {
              state.showFailure(chrome.i18n.getMessage('backendNoResponse') || 'Extension task did not start');
            }, 65000);
            chrome.runtime.sendMessage({action: 'pageCountdownFinished', mode: mode, anchor: anchor}, (response) => {
              clearTimeout(handoffTimer);
              if (chrome.runtime.lastError) {
                const message = chrome.runtime.lastError.message;
                console.error('[momoQR]', 'countdown.handoff.error', message);
                state.showFailure(chrome.i18n.getMessage('backendNoResponse') || message);
              } else if (response && response.error) {
                console.error('[momoQR]', 'countdown.handoff.error', response.error);
                state.showFailure(response.error);
              }
            });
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

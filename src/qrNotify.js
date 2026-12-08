// 页面二维码识别进度与结果浮层（由 background.js 按需注入）
// 注意：所有动态内容一律使用 textContent 渲染，禁止拼进 innerHTML（防 XSS）
(function () {
  const NOTIFY_VERSION = 2;
  if (window.__momoqrdecoder_notify_installed === NOTIFY_VERSION) return;
  window.__momoqrdecoder_notify_installed = NOTIFY_VERSION;

  // 本地化辅助（content script 可直接使用 chrome.i18n）
  function t(key, subs) { return chrome.i18n.getMessage(key, subs) || key; }

  const BTN_STYLE = 'background:#2196f3;color:#fff;border:none;padding:5px 14px;border-radius:4px;cursor:pointer;font-size:14px;';

  // 复制文本：优先 Clipboard API，失败时回退 execCommand（content script 中常见）
  function copyText(text, onDone, onFail) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onDone).catch(function () {
        fallbackCopy(text, onDone, onFail);
      });
    } else {
      fallbackCopy(text, onDone, onFail);
    }
  }

  function fallbackCopy(text, onDone, onFail) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (ok) { onDone(); } else { onFail(); }
    } catch (e) {
      onFail();
    }
  }

  function flashBtn(btn, okText) {
    btn.textContent = okText;
    setTimeout(function () { btn.textContent = t('copyContent'); }, 1200);
  }

  function removeExistingBox() {
    if (window.__momoqrdecoder_notify) window.__momoqrdecoder_notify.remove();
  }

  function createBox() {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;top:20px;right:24px;z-index:2147483647;font-size:15px;background:#fff;box-shadow:0 2px 16px rgba(0,0,0,0.2);border-radius:8px;padding:16px 18px 14px;min-width:260px;max-width:min(420px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;color:#222;line-height:1.7;opacity:0;transform:scale(0.97);transition:opacity 0.16s ease,transform 0.16s ease;';
    box.id = '__momoqrdecoder_notify';
    return box;
  }

  // 将提示放在锚点旁可用空间较大的一侧，并限制在可视区域内。
  function positionBox(box, anchor) {
    if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) {
      box.style.top = '20px';
      box.style.right = '24px';
      box.style.left = 'auto';
      return;
    }

    box.style.right = 'auto';
    box.style.left = '0px';
    box.style.top = '0px';
    const rect = box.getBoundingClientRect();
    const margin = 16;
    const gap = 18;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const x = Math.max(margin, Math.min(anchor.x, width - margin));
    const y = Math.max(margin, Math.min(anchor.y, height - margin));
    const roomRight = width - margin - (x + gap);
    const roomLeft = x - gap - margin;
    let left = roomRight >= rect.width || roomRight >= roomLeft
      ? x + gap
      : x - gap - rect.width;
    const roomBelow = height - margin - (y + gap);
    const roomAbove = y - gap - margin;
    let top = roomBelow >= rect.height || roomBelow >= roomAbove
      ? y + gap
      : y - gap - rect.height;
    left = Math.max(margin, Math.min(left, width - rect.width - margin));
    top = Math.max(margin, Math.min(top, height - rect.height - margin));
    box.style.left = left + 'px';
    box.style.top = top + 'px';
  }

  function mountBox(box, anchor) {
    document.body.appendChild(box);
    window.__momoqrdecoder_notify = box;
    positionBox(box, anchor);
    requestAnimationFrame(function () {
      box.style.opacity = '1';
      box.style.transform = 'scale(1)';
    });
  }

  function showQRLoading(payload) {
    removeExistingBox();
    const box = createBox();
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:12px;min-height:30px;';

    const spinner = document.createElement('span');
    spinner.style.cssText = 'display:inline-block;flex:0 0 22px;width:22px;height:22px;border:3px solid #dce8f5;border-top-color:#2196f3;border-radius:50%;box-sizing:border-box;';
    if (typeof spinner.animate === 'function') {
      spinner.animate([{transform: 'rotate(0deg)'}, {transform: 'rotate(360deg)'}], {
        duration: 800,
        iterations: Infinity
      });
    }

    const label = document.createElement('span');
    label.textContent = t('scanning');
    row.appendChild(spinner);
    row.appendChild(label);
    box.appendChild(row);

    const btnClose = document.createElement('span');
    btnClose.textContent = '×';
    btnClose.style.cssText = 'position:absolute;top:7px;right:12px;font-size:21px;color:#888;cursor:pointer;';
    btnClose.onclick = function () { box.remove(); };
    box.appendChild(btnClose);
    mountBox(box, payload && payload.anchor);
  }

  function showQRNotify(payload) {
    removeExistingBox();
    const box = createBox();

    // 标题
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:bold;font-size:16px;margin-bottom:6px;';
    if (payload.error) {
      title.textContent = t('qrScanFailed');
      title.style.color = '#e53935';
      const body = document.createElement('div');
      body.textContent = payload.error;
      box.appendChild(title);
      box.appendChild(body);
    } else if (payload.multi) {
      title.textContent = t('multiDetected');
      title.style.color = '#2196f3';
      box.appendChild(title);
      payload.multi.forEach(function (text, idx) {
        const row = document.createElement('div');
        row.style.cssText = 'margin-bottom:7px;';
        const label = document.createElement('span');
        label.style.cssText = 'color:#666;font-size:13px;';
        label.textContent = t('qrN', [idx + 1]);
        const content = document.createElement('span');
        content.style.color = '#222';
        content.textContent = text;
        row.appendChild(label);
        row.appendChild(content);
        box.appendChild(row);
      });
    } else {
      title.textContent = t('qrContent');
      title.style.color = '#4caf50';
      const body = document.createElement('div');
      body.style.cssText = 'word-break:break-all;';
      body.textContent = payload.data || '';
      box.appendChild(title);
      box.appendChild(body);
    }

    // 操作按钮
    const btns = document.createElement('div');
    btns.style.cssText = 'margin-top:10px;text-align:right;';

    const btnCopy = document.createElement('button');
    btnCopy.textContent = t('copyContent');
    btnCopy.style.cssText = 'margin-right:10px;' + BTN_STYLE;
    btnCopy.onclick = function () {
      const txt = payload.multi ? payload.multi.join('\n') : (payload.data || payload.error || '');
      copyText(txt, function () { flashBtn(btnCopy, t('copied')); }, function () { flashBtn(btnCopy, t('copyFailed')); });
    };
    btns.appendChild(btnCopy);

    // 新标签页打开（仅单个结果且为 http(s) 网址）
    const url = payload.data;
    if (url && /^https?:\/\//i.test(url)) {
      const btnOpen = document.createElement('button');
      btnOpen.textContent = t('openNewTab');
      btnOpen.style.cssText = 'background:#4caf50;color:#fff;border:none;padding:5px 14px;border-radius:4px;cursor:pointer;font-size:14px;';
      btnOpen.onclick = function () { window.open(url, '_blank'); };
      btns.appendChild(btnOpen);
    }
    box.appendChild(btns);

    // 关闭按钮
    const btnClose = document.createElement('span');
    btnClose.textContent = '×';
    btnClose.style.cssText = 'position:absolute;top:7px;right:12px;font-size:21px;color:#888;cursor:pointer;';
    btnClose.onclick = function () { box.remove(); };
    box.appendChild(btnClose);

    mountBox(box, payload.anchor);
    // 自动淡出消失
    setTimeout(function () {
      if (window.__momoqrdecoder_notify === box) {
        box.style.opacity = '0';
        setTimeout(function () { box.remove(); }, 300);
      }
    }, 12000);
  }

  // 接收 background.js 的消息
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg && msg.__momoqrdecoder_loading) {
      showQRLoading(msg.__momoqrdecoder_loading);
      if (sendResponse) sendResponse({ok: true});
      return;
    }
    if (msg && msg.__momoqrdecoder_notify) {
      showQRNotify(msg.__momoqrdecoder_notify);
      if (sendResponse) sendResponse({ok: true});
    }
  });
})();

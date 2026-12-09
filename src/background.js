// background.js —— 截图、消息分发与结果通知
// Chromium：作为 service worker 运行，用 importScripts 加载同目录依赖
// （相对路径以本文件所在 src/ 为基准，勿加 src/ 前缀）。
// Firefox：作为后台事件页运行，依赖由 manifest 的 background.scripts
// 按顺序预加载；事件页里没有 importScripts，跳过即可。
// offscreenChrome.js 只在 Chromium 包中存在（Firefox 打包时被移除），
// 其中定义 self.__momoCreateChromeOffscreen 供 ensureOffscreen 特性检测。
if (typeof importScripts === 'function') {
  importScripts('jsQR.js', 'cropAndDecodeQRCode.js', 'offscreenChrome.js');
}

// ---------- 本地化辅助 ----------
// service worker 中可直接使用 chrome.i18n；取不到翻译时回退 key
function t(key, subs) { return chrome.i18n.getMessage(key, subs) || key; }

// Firefox 的 event page 异步链路诊断。只输出阶段、tabId 与图片长度，不输出图片内容。
const FIREFOX_EVENT_PAGE = typeof browser !== 'undefined' &&
  !chrome.runtime.getManifest().background.service_worker;
function traceFirefox(stage, detail) {
  if (FIREFOX_EVENT_PAGE) console.info('[momoQR Firefox]', stage, detail || '');
}

// 页面倒计时秒数（与 scanCountdown.js 的默认保持一致）。
const COUNTDOWN_SECONDS = 3;

// 解码总时限：无论引擎卡在哪一步，最终都必须给页面一个可展示的结果，
// 避免出现「倒计时结束后什么都没有」的静默失败。
const DECODE_DEADLINE_MS = 75000;

// 给 Promise 套上时限与异常兜底：超时返回 onTimeout()，异常返回可展示的错误。
function withDeadline(promise, ms, onTimeout) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(onTimeout());
    }, ms);
    Promise.resolve(promise).then((value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }).catch((err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({error: t('qrScanFailed') + ': ' + (err && err.message || err)});
    });
  });
}

// 沙箱(sandbox.js)内没有 chrome.* API，无法本地化，因此它只返回
// 纯英文错误码；这些码在这里统一翻译成当前语言。offscreen 已本地化
// 的文本不含冒号前缀，会原样透传。
const ERR_MAP = {
  'ENGINE_NO_RESPONSE': 'engineNoResponse',
  'NO_QR_DETECTED': 'noQrDetected',
  'IMAGE_LOAD_FAILED': 'imageLoadFailed',
  'WECHAT_DECODE_FAILED': 'wechatDecodeFailed',
  'WECHAT_ENGINE_UNREACHABLE': 'wechatEngineUnavailable'
};

function localizeError(err) {
  if (typeof err !== 'string') return err;
  const m = err.match(/^(WECHAT_DECODE_FAILED|WECHAT_ENGINE_UNREACHABLE): ([\s\S]*)$/);
  if (m) {
    const detail = ERR_MAP[m[2]] ? t(ERR_MAP[m[2]]) : m[2];
    return t(ERR_MAP[m[1]], [detail]);
  }
  return ERR_MAP[err] ? t(ERR_MAP[err]) : err;
}

// 判断微信引擎是否"不可用/无响应"（含浏览器语言下的本地化文本，兼容判断）
function isWechatUnreachable(err) {
  if (typeof err !== 'string') return false;
  return err === 'ENGINE_NO_RESPONSE'
    || err.indexOf('WECHAT_ENGINE_UNREACHABLE') === 0
    || /无响应|不可用|Receiving end|unavailable|not responding/i.test(err);
}

// captureVisibleTab 包装：Firefox 对可选参数校验更严格，
// windowId 为空时不传该参数（Chrome 同样支持省略）。
function captureVisibleTab(windowId, callback) {
  const options = {format: 'png'};
  if (typeof windowId === 'number') {
    chrome.tabs.captureVisibleTab(windowId, options, callback);
  } else {
    chrome.tabs.captureVisibleTab(options, callback);
  }
}

// 将扩展名作为右键菜单父项，并提供与弹窗一致的四个操作。
const CONTEXT_MENU_ROOT_ID = 'momoqrdecoder-menu-root';
const CONTEXT_MENU_ACTIONS = {
  scan: 'momoqrdecoder-menu-scan',
  delay: 'momoqrdecoder-menu-delay',
  region: 'momoqrdecoder-menu-region',
  upload: 'momoqrdecoder-menu-upload'
};

// Firefox 优先用 browser.menus：OnClickData.targetElementId 与 getTargetElement
// 只在 menus 命名空间提供（contextMenus 权限只解锁 browser.contextMenus）。
// 两者在 Firefox 下都可用，取 menus 才能拿到 targetElementId。
// Chromium 只有 chrome.contextMenus。
const contextMenusApi =
  (typeof browser !== 'undefined' && browser.menus) ||
  chrome.contextMenus ||
  (typeof browser !== 'undefined' && browser.contextMenus) || null;

function createContextMenuItems() {
  // Firefox 的 browser.menus.create 返回 Promise，拒绝时需捕获；
  // Chromium 的 chrome.contextMenus.create 用回调。
  const create = (props) => {
    try {
      const result = contextMenusApi.create(props);
      if (result && typeof result.catch === 'function') result.catch(console.error);
    } catch (e) {
      console.error(e);
    }
  };
  create({
    id: CONTEXT_MENU_ROOT_ID,
    title: t('contextMenuRootTitle'),
    contexts: ['page']
  });
  [
    {id: CONTEXT_MENU_ACTIONS.scan, title: t('scanNow')},
    {id: CONTEXT_MENU_ACTIONS.delay, title: t('delayScan')},
    {id: CONTEXT_MENU_ACTIONS.region, title: t('regionShot')},
    {id: CONTEXT_MENU_ACTIONS.upload, title: t('uploadImage')}
  ].forEach((item) => {
    create({
      id: item.id,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: item.title,
      contexts: ['page']
    });
  });
}

function isMobileExtensionRuntime() {
  return typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
}

function registerContextMenus() {
  if (!contextMenusApi) {
    console.warn('Context menu API unavailable; reload the extension with the contextMenus permission.');
    return;
  }
  // 清理与创建必须走同一个命名空间（Firefox 用 browser.menus 才能带 targetElementId）。
  // Firefox 的 browser.* 返回 Promise；Chromium 的 chrome.* 用回调。
  const proceed = () => {
    if (!isMobileExtensionRuntime()) createContextMenuItems();
  };
  if (typeof browser !== 'undefined' && browser.menus && contextMenusApi === browser.menus) {
    browser.menus.removeAll().then(proceed).catch(console.error);
  } else {
    chrome.contextMenus.removeAll(proceed);
  }
}

chrome.runtime.onInstalled.addListener(registerContextMenus);

// 独立上传窗口尺寸。与 popup.js 的同名常量保持一致（两处都要用，改动需同步）。
const UPLOAD_WINDOW_WIDTH = 460;
const UPLOAD_WINDOW_HEIGHT = 620;

// 计算独立上传窗口的左上角：给定锚点（屏幕坐标）就以它为中心，
// 否则在当前屏幕可用区域内居中；结果一律夹在可用区域内，
// 避免窗口被挤出屏幕或压到任务栏（Firefox 会拒绝把窗口底部放进任务栏区域）。
function computeUploadWindowPosition(anchor) {
  const hasScreen = typeof screen !== 'undefined' && screen;
  const availLeft = hasScreen && typeof screen.availLeft === 'number' ? screen.availLeft : 0;
  const availTop = hasScreen && typeof screen.availTop === 'number' ? screen.availTop : 0;
  const availWidth = (hasScreen && (screen.availWidth || screen.width)) || 0;
  const availHeight = (hasScreen && (screen.availHeight || screen.height)) || 0;
  if (!availWidth || !availHeight) return null;
  const maxLeft = availLeft + Math.max(0, availWidth - UPLOAD_WINDOW_WIDTH);
  const maxTop = availTop + Math.max(0, availHeight - UPLOAD_WINDOW_HEIGHT);
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const centerX = anchor && typeof anchor.x === 'number' ? anchor.x : availLeft + availWidth / 2;
  const centerY = anchor && typeof anchor.y === 'number' ? anchor.y : availTop + availHeight / 2;
  return {
    left: Math.round(clamp(centerX - UPLOAD_WINDOW_WIDTH / 2, availLeft, maxLeft)),
    top: Math.round(clamp(centerY - UPLOAD_WINDOW_HEIGHT / 2, availTop, maxTop))
  };
}

// 打开独立上传窗口。窗口创建失败时退回新标签页。
// Firefox 109 起 windows.create 会尊重 popup 类型的 left/top（Bugzilla 1271047），
// 高分屏 200% 缩放下的定位偏差也已在 153/154 修复（Bugzilla 1982177）。
// hostWindowId：Chromium 的 service worker 里没有 screen 对象，
// 拿不到锚点时改用宿主窗口的矩形居中。
function openUploadWindow(anchor, hostWindowId) {
  const createProps = {
    url: chrome.runtime.getURL('src/upload.html'),
    type: 'popup',
    width: UPLOAD_WINDOW_WIDTH,
    height: UPLOAD_WINDOW_HEIGHT
  };
  const create = () => {
    chrome.windows.create(createProps, () => {
      if (chrome.runtime.lastError) {
        traceFirefox('upload.window.error', chrome.runtime.lastError.message);
        chrome.tabs.create({url: chrome.runtime.getURL('src/upload.html')});
      }
    });
  };
  const position = computeUploadWindowPosition(anchor);
  if (position) {
    createProps.left = position.left;
    createProps.top = position.top;
    create();
    return;
  }
  if (typeof hostWindowId !== 'number') {
    create();
    return;
  }
  try {
    chrome.windows.get(hostWindowId, (win) => {
      if (!chrome.runtime.lastError && win && typeof win.left === 'number') {
        createProps.left = Math.round(win.left + Math.max(0, (win.width - UPLOAD_WINDOW_WIDTH) / 2));
        createProps.top = Math.round(win.top + Math.max(0, (win.height - UPLOAD_WINDOW_HEIGHT) / 2));
      }
      create();
    });
  } catch (e) {
    create();
  }
}

// ---------- 跨浏览器 API 调用 ----------
// Firefox 的 chrome.* 命名空间不支持回调形式，scripting/tabs/windows 等 API
// 只返回 Promise；Chromium 两者都支持。这里统一用 Promise 形式调用，
// 两版行为一致，不会出现「回调永不触发 → 超时降级」的静默失败。
// 注意：调用方必须 await / .then()，并自行 catch。

// 注入脚本（files 或 func）。失败时返回 null，不抛异常。
// quiet：失败时不写追踪日志（用于「本来就可能没权限」的尽力而为注入）。
function runScript(details, quiet) {
  try {
    const result = chrome.scripting.executeScript(details);
    if (result && typeof result.then === 'function') {
      return result.catch((err) => {
        if (!quiet) traceFirefox('script.exec.error', err && err.message || String(err));
        return null;
      });
    }
    // 极旧版本只支持回调：包一层 Promise 兜底。
    return new Promise((resolve) => {
      chrome.scripting.executeScript(details, (results) => {
        void chrome.runtime.lastError;
        resolve(results || null);
      });
    });
  } catch (e) {
    return Promise.resolve(null);
  }
}

// 向标签页发消息。成功送达即 resolve（页面未回响应时为 undefined），
// 失败（无监听器、受限页面）时 resolve null —— 调用方据此决定是否注入重发。
function sendTabMessage(tabId, message) {
  try {
    const result = chrome.tabs.sendMessage(tabId, message);
    if (result && typeof result.then === 'function') {
      return result.then((resp) => (resp === undefined ? undefined : resp))
        .catch(() => null);
    }
    return new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, message, (resp) => {
        // lastError 有值即送达失败；否则 resp 为 undefined 也算送达成功。
        if (chrome.runtime.lastError) { resolve(null); return; }
        resolve(resp);
      });
    });
  } catch (e) {
    return Promise.resolve(null);
  }
}

// 读取首个注入结果的值。
function firstResult(results) {
  return results && results[0] ? results[0].result : null;
}

// 右键菜单：取被右键点击元素的位置作为「手动上传」独立窗口的锚点。
// menus.getTargetElement 只能在页面上下文里调用，因此用 executeScript 取回 rect；
// 返回屏幕坐标（独立窗口定位用）与视口坐标（备用）。
// Chromium 的 OnClickData 没有 targetElementId，会立即返回 null，不产生任何延迟。
function takeContextMenuAnchor(tab, info, done) {
  let finished = false;
  const finish = (anchor) => {
    if (finished) return;
    finished = true;
    done(anchor || null);
  };
  setTimeout(() => finish(null), 800); // 绝不因页面无响应而卡住后续动作
  const hasTargetId = typeof info.targetElementId === 'number';
  traceFirefox('contextmenu.info', {
    hasTargetElementId: hasTargetId,
    frameId: info.frameId
  });
  if (!tab || typeof tab.id !== 'number' || !hasTargetId) {
    finish(null);
    return;
  }
  runScript({
    target: typeof info.frameId === 'number'
      ? {tabId: tab.id, frameIds: [info.frameId]}
      : {tabId: tab.id},
    func: (targetElementId) => {
      try {
        const menusApi = (typeof browser !== 'undefined' && browser.menus) || null;
        if (!menusApi || typeof menusApi.getTargetElement !== 'function') return null;
        const el = menusApi.getTargetElement(targetElementId);
        if (!el || typeof el.getBoundingClientRect !== 'function') return null;
        const rect = el.getBoundingClientRect();
        const viewportX = rect.left + rect.width / 2;
        const viewportY = rect.top + rect.height / 2;
        // 视口左上角的屏幕坐标：Firefox 提供 mozInnerScreenX/Y，其余用 screenX/Y。
        const baseX = typeof window.mozInnerScreenX === 'number' ? window.mozInnerScreenX : window.screenX;
        const baseY = typeof window.mozInnerScreenY === 'number' ? window.mozInnerScreenY : window.screenY;
        return {
          viewport: {x: viewportX, y: viewportY},
          screen: {x: baseX + viewportX, y: baseY + viewportY}
        };
      } catch (e) {
        return null;
      }
    },
    args: [info.targetElementId]
  }).then((results) => {
    const first = firstResult(results);
    const ok = first && first.viewport && first.screen &&
      typeof first.viewport.x === 'number' && typeof first.screen.x === 'number';
    traceFirefox('contextmenu.anchor', ok ? {found: true} : {found: false});
    finish(ok ? first : null);
  });
}

// 右键「立即扫描」的锚点采集。
// 延迟扫描/区域截图靠 scanCountdown.js 常驻的指针监听拿到鼠标位置；
// 立即扫描没有这个窗口。原先的「临时装监听 → 等 150ms → 拆掉」在页面刚刷新时
// 取不到位置：首次 executeScript 要初始化隔离执行环境，等监听器装好，
// 浏览器在右键菜单关闭后补发的指针事件早已过去。
// 因此改为常驻探针：装一次就不再拆，后续扫描直接读已知位置，无需等待；
// 只有页面里确实没有任何记录时才等一小会儿。
const IMMEDIATE_ANCHOR_WAIT_MS = 150;

// contextmenu 也监听：探针常驻后，下一次右键的落点会被精确记录。
const POINTER_EVENT_TYPES = ['pointermove', 'pointerdown', 'mousemove', 'mousedown', 'contextmenu'];

// 在页面里幂等安装常驻指针探针（已存在则复用，绝不重复挂监听）。
// 装一次就不再拆：后续扫描直接读已知位置，无需等待。
function installPointerProbe(tabId, quiet) {
  return runScript({
    target: {tabId: tabId},
    func: (eventTypes) => {
      const KEY = '__momoqrdecoder_pointer_probe';
      let probe = window[KEY];
      if (!probe || typeof probe.handler !== 'function') {
        probe = {pos: null, handler: null};
        probe.handler = (event) => {
          if (typeof event.clientX === 'number' && typeof event.clientY === 'number') {
            probe.pos = {x: event.clientX, y: event.clientY};
          }
        };
        eventTypes.forEach((type) => {
          window.addEventListener(type, probe.handler, {capture: true, passive: true});
        });
        window[KEY] = probe;
      }
      return true;
    },
    args: [POINTER_EVENT_TYPES]
  }, quiet);
}

function takePointerAnchor(tabId, done) {
  let finished = false;
  const finish = (anchor) => {
    if (finished) return;
    finished = true;
    done(anchor || null);
  };
  const guard = setTimeout(() => finish(null), IMMEDIATE_ANCHOR_WAIT_MS + 1200);

  // 读取页面里已有的指针记录（探针优先，其次复用延迟扫描脚本的记录）。
  const read = () => runScript({
    target: {tabId: tabId},
    func: () => {
      const probe = window.__momoqrdecoder_pointer_probe;
      if (probe && probe.pos && typeof probe.pos.x === 'number') return probe.pos;
      const countdown = window.__momoqrdecoder_scan_countdown;
      if (countdown && countdown.lastPointer && typeof countdown.lastPointer.x === 'number') {
        return countdown.lastPointer;
      }
      return null;
    }
  }).then((results) => {
    const first = firstResult(results);
    return first && typeof first.x === 'number' ? first : null;
  });

  installPointerProbe(tabId).then((results) => {
    if (!results) { clearTimeout(guard); finish(null); return; }
    // 已有记录（页面此前装过探针，或用过延迟扫描）→ 立即返回，不拖慢扫描。
    return read().then((known) => {
      if (known) { clearTimeout(guard); finish(known); return; }
      // 页面刚刷新、首次扫描：等一小会儿捕捉菜单关闭后补发的指针事件。
      setTimeout(() => {
        read().then((late) => {
          traceFirefox('pointer.anchor', late ? {found: true, late: true} : {found: false});
          clearTimeout(guard);
          finish(late);
        });
      }, IMMEDIATE_ANCHOR_WAIT_MS);
    });
  });
}

// Firefox 独有：菜单显示时就在页面里装好指针探针。
// 注意：onShown 不会授予 activeTab（MDN 明确写由「点击菜单项」授予），
// 所以页面刚刷新后的第一次右键必然注入失败 —— 这是预期内的，静默忽略。
// 同一文档已有权限时（此前点过菜单项），它能让探针早于 onClicked 就位。
if (typeof browser !== 'undefined' && browser.menus && browser.menus.onShown) {
  browser.menus.onShown.addListener((info, tab) => {
    const tabId = tab && tab.id;
    if (typeof tabId !== 'number') return; // 工具菜单等无 tab 的场景
    installPointerProbe(tabId, true).catch(() => {});
  });
}

// 右键「手动上传」（Chromium 桌面端）：直接唤出扩展面板并自动展开上传区，
// 不再多开一个独立窗口 —— 面板里既能选文件也能读剪贴板，和点工具栏图标完全一致。
// action.openPopup() 需要 Chrome / Edge 127+ 且必须在用户手势回调内调用（右键菜单点击算手势）；
// 清单的 minimum_chrome_version 是 109，所以老版本、以及窗口未聚焦等失败情况都退回独立窗口。
// Firefox 不用这条路：它弹出文件选择器时会关闭扩展弹窗（Bugzilla 1292701）。
let pendingAutoUpload = null;

function openPanelUpload(tab) {
  const fallback = () => openUploadWindow(null, tab && tab.windowId);
  if (!chrome.action || typeof chrome.action.openPopup !== 'function') {
    fallback();
    return;
  }
  pendingAutoUpload = {at: Date.now()};
  let result;
  try {
    result = chrome.action.openPopup({windowId: tab && tab.windowId});
  } catch (e) {
    pendingAutoUpload = null;
    fallback();
    return;
  }
  if (result && typeof result.then === 'function') {
    result.catch(() => {
      pendingAutoUpload = null;
      fallback();
    });
  }
}

if (contextMenusApi && contextMenusApi.onClicked) {
  contextMenusApi.onClicked.addListener((info, tab) => {
    if (!tab || typeof tab.id !== 'number') return;
    if (info.menuItemId === CONTEXT_MENU_ACTIONS.scan) {
      // 右键「立即扫描」：结果面板以鼠标为锚点，而不是固定在右上角。
      // 取不到真实鼠标位置时（Firefox 页面刚刷新后的首次右键：onShown 阶段无 activeTab
      // 注入不了探针，而 Firefox 关闭菜单后不补发指针事件）直接居中显示。
      // 不再退化为「被点击元素的中心」——那既不是鼠标点也不居中，反而更容易误判。
      // 面板内点击「立即扫描」走 popup 自己的 decodeScreenshot，结果仍在面板里。
      takePointerAnchor(tab.id, (pointer) => scanTab(tab, pointer || {center: true}));
    } else if (info.menuItemId === CONTEXT_MENU_ACTIONS.delay) {
      startPageCountdown(tab, 'scan');
    } else if (info.menuItemId === CONTEXT_MENU_ACTIONS.region) {
      startPageCountdown(tab, 'region');
    } else if (info.menuItemId === CONTEXT_MENU_ACTIONS.upload) {
      // Chromium 桌面端：唤出扩展面板并自动展开上传区（面板内可选文件、可读剪贴板）。
      // Firefox：独立小窗口（弹出文件选择器会关掉扩展弹窗），锚点取被点击元素的位置。
      if (FIREFOX_EVENT_PAGE) {
        takeContextMenuAnchor(tab, info, (anchor) => {
          openUploadWindow(anchor && anchor.screen, tab.windowId);
        });
      } else {
        openPanelUpload(tab);
      }
    }
  });
}

function scanTab(tab, anchor, onComplete) {
  traceFirefox('scan.capture.start', {tabId: tab.id, windowId: tab.windowId});
  captureVisibleTab(tab.windowId, (dataUrl) => {
    if (!dataUrl || chrome.runtime.lastError) {
      const error = t('screenshotFailedPage');
      traceFirefox('scan.capture.error', chrome.runtime.lastError && chrome.runtime.lastError.message);
      notifyTab(tab.id, {error: error}, anchor);
      if (onComplete) onComplete({error: error});
      return;
    }
    traceFirefox('scan.capture.ok', {tabId: tab.id, dataUrlLength: dataUrl.length});
    // 先完成截图再显示面板，避免面板盖住鼠标附近的二维码并进入截图。
    showQRLoading(tab.id, anchor);
    // 回退到微信引擎时更新提示：首次使用要加载约 5MB 引擎与模型，
    // 不提示的话看起来就像卡死。
    const slowHint = setTimeout(() => {
      sendTabUiMessage(tab.id, {
        __momoqrdecoder_loading: {anchor: anchor, slow: true},
        __momoqrdecoder_seq: nextUiSeq()
      });
    }, 4000);
    withDeadline(decodeWithFallback(dataUrl), DECODE_DEADLINE_MS, () => {
      traceFirefox('scan.decode.timeout');
      return {error: t('qrScanFailed')};
    }).then((result) => {
      clearTimeout(slowHint);
      traceFirefox('scan.decode.done', result.error ? {error: result.error} : {found: !!(result.data || result.multi)});
      notifyTab(tab.id, result, anchor);
      if (onComplete) onComplete({ok: true});
    });
  });
}

// 倒计时入口。Chromium 由页面脚本到点回传消息；Firefox 的事件页在
// 「内容脚本 → 后台 → 异步 sendResponse」这条接力上不可靠，改由后台自己计时，
// 页面脚本只负责显示/收起横幅，两条链路在界面表现上完全一致。
function startPageCountdown(tab, mode, callback) {
  if (FIREFOX_EVENT_PAGE) {
    startFirefoxCountdown(tab, mode, callback);
    return;
  }
  traceFirefox('countdown.inject.start', {tabId: tab.id, mode: mode});
  chrome.scripting.executeScript({
    target: {tabId: tab.id},
    files: ['src/qrNotify.js', 'src/scanCountdown.js']
  }, () => {
    if (chrome.runtime.lastError) {
      const error = t('injectFail', [chrome.runtime.lastError.message]);
      traceFirefox('countdown.inject.error', chrome.runtime.lastError.message);
      if (callback) callback({error: error});
      else notifyTab(tab.id, {error: error});
      return;
    }
    traceFirefox('countdown.inject.ok', {tabId: tab.id, mode: mode});
    chrome.tabs.sendMessage(tab.id, {__momoqrdecoder_start_countdown: mode}, () => {
      if (chrome.runtime.lastError) {
        const error = t('countdownStartFail', [chrome.runtime.lastError.message]);
        traceFirefox('countdown.message.error', chrome.runtime.lastError.message);
        if (callback) callback({error: error});
        else notifyTab(tab.id, {error: error});
        return;
      }
      traceFirefox('countdown.message.ok', {tabId: tab.id, mode: mode});
      if (callback) callback({ok: true});
    });
  });
}

// Firefox：注入页面脚本显示倒计时，同时在后台挂定时器。
// 定时器先于消息发送挂上：即便横幅没显示出来，任务也会照常执行。
function startFirefoxCountdown(tab, mode, callback) {
  const tabId = tab && tab.id;
  if (typeof tabId !== 'number') {
    if (callback) callback({error: t('noActiveTab')});
    return;
  }
  chrome.scripting.executeScript({
    target: {tabId: tabId},
    files: ['src/qrNotify.js', 'src/scanCountdown.js']
  }, () => {
    if (chrome.runtime.lastError) {
      const error = t('injectFail', [chrome.runtime.lastError.message]);
      traceFirefox('countdown.inject.error', chrome.runtime.lastError.message);
      if (callback) callback({error: error});
      else notifyTab(tabId, {error: error});
      return;
    }
    setTimeout(() => runFirefoxCountdownTask(tabId, mode), COUNTDOWN_SECONDS * 1000);
    chrome.tabs.sendMessage(tabId, {
      __momoqrdecoder_start_countdown: mode,
      backgroundDriven: true,
      seconds: COUNTDOWN_SECONDS
    }, () => {
      if (chrome.runtime.lastError) {
        traceFirefox('countdown.message.error', chrome.runtime.lastError.message);
      }
      // 横幅未送达也不阻断：倒计时结束后照常执行任务，结果仍会显示在页面上。
      if (callback) callback({ok: true});
    });
  });
}

// Firefox：倒计时结束后的实际动作，全程由后台驱动，不依赖页面回传消息。
function runFirefoxCountdownTask(tabId, mode) {
  traceFirefox('countdown.task.start', {tabId: tabId, mode: mode});
  chrome.tabs.sendMessage(tabId, {__momoqrdecoder_end_countdown: true}, () => {
    void chrome.runtime.lastError; // 脚本自身也会到点收起横幅，这里只是兜底
  });
  takeAnchor(tabId, (anchor) => {
    if (mode === 'region') {
      injectRegionOverlay(tabId, (response) => {
        if (response && response.error) notifyTab(tabId, {error: response.error}, anchor);
      });
      return;
    }
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError || !tab) {
        notifyTab(tabId, {error: t('noActiveTab')}, anchor);
        return;
      }
      // 等页面完成一次重绘，避免把倒计时残影拍进截图。
      setTimeout(() => scanTab(tab, anchor), 150);
    });
  });
}

// 向页面索取倒计时期间记录的鼠标位置（结果面板锚点）。
// 取不到就返回 null（面板退回右上角），绝不阻断主流程。
function takeAnchor(tabId, done) {
  let finished = false;
  const finish = (anchor) => {
    if (finished) return;
    finished = true;
    done(anchor || null);
  };
  setTimeout(() => finish(null), 500);
  try {
    chrome.tabs.sendMessage(tabId, {__momoqrdecoder_take_anchor: true}, (resp) => {
      if (chrome.runtime.lastError) { finish(null); return; }
      finish(resp && resp.anchor ? resp.anchor : null);
    });
  } catch (e) {
    finish(null);
  }
}

function injectRegionOverlay(tabId, callback) {
  chrome.scripting.executeScript({
    target: {tabId: tabId},
    // 顺带注入通知脚本：结果面板无需再走「先发失败、再注入重发」的路径。
    files: ['src/qrNotify.js', 'src/regionOverlay.js']
  }, () => {
    if (chrome.runtime.lastError) {
      const error = t('regionShotFail', [chrome.runtime.lastError.message]);
      if (callback) callback({error: error});
      else notifyTab(tabId, {error: error});
      return;
    }
    if (callback) callback({ok: true});
  });
}

// 区域解码：裁剪失败时回退整图识别；超时与异常都会落到可展示的错误结果。
function decodeRegion(dataUrl, x, y, w, h) {
  return withDeadline(
    cropAndDecodeQRCode(dataUrl, x, y, w, h)
      .then(result => result.error ? decodeWithFallback(dataUrl) : result),
    DECODE_DEADLINE_MS,
    () => ({error: t('qrScanFailed')})
  );
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && (msg.action || msg.type)) {
    traceFirefox('message.received', {
      action: msg.action || msg.type,
      mode: msg.mode,
      tabId: sender.tab && sender.tab.id,
      dataUrlLength: typeof msg.dataUrl === 'string' ? msg.dataUrl.length : undefined
    });
  }
  // 扩展面板询问：自己是否由右键「手动上传」唤出（是则自动展开上传区）。
  // 标记只消费一次，且 3 秒内有效 —— 用户正常点图标打开面板时不会被误展开。
  if (msg.action === 'takeAutoUpload') {
    const pending = pendingAutoUpload;
    pendingAutoUpload = null;
    sendResponse({autoUpload: !!pending && Date.now() - pending.at < 3000});
    return;
  }

  // Firefox 的区域截图沿用 v26.10.19 弹窗倒计时后直接注入流程。
  if (msg.action === 'injectRegionScript') {
    if (typeof msg.tabId !== 'number') {
      sendResponse({error: t('noActiveTab')});
      return;
    }
    injectRegionOverlay(msg.tabId, sendResponse);
    return true;
  }

  // 弹窗与右键菜单共用页面倒计时，弹窗关闭后任务仍继续。
  if (msg.action === 'startPageCountdown') {
    if (typeof msg.tabId !== 'number') {
      sendResponse({error: t('noActiveTab')});
      return;
    }
    if (msg.mode !== 'scan' && msg.mode !== 'region') {
      sendResponse({error: t('unknownError')});
      return;
    }
    startPageCountdown({id: msg.tabId}, msg.mode, sendResponse);
    return true;
  }

  // 页面倒计时结束后，继续执行扫描或区域框选（仅 Chromium：Firefox 由后台定时器驱动）。
  if (msg.action === 'pageCountdownFinished') {
    if (FIREFOX_EVENT_PAGE) return;
    traceFirefox('countdown.finished', {mode: msg.mode, tabId: sender.tab && sender.tab.id});
    if (!sender.tab || typeof sender.tab.id !== 'number') {
      sendResponse({error: t('noActiveTab')});
      return;
    }
    if (msg.mode === 'scan') {
      scanTab(sender.tab, msg.anchor, sendResponse);
      return true;
    } else if (msg.mode === 'region') {
      injectRegionOverlay(sender.tab.id, (response) => {
        if (response.error) {
          traceFirefox('region.inject.error', response.error);
          notifyTab(sender.tab.id, response, msg.anchor);
        } else {
          traceFirefox('region.inject.ok', {tabId: sender.tab.id});
        }
        sendResponse(response);
      });
      return true;
    }
    sendResponse({error: t('unknownError')});
    return;
  }

  // 区域截图：regionOverlay 请求"冻结"当前视口截图。
  // 冻结后 overlay 在静态画面上框选，保证"悬停才显示二维码"这类
  // 页面在框选期间画面不因鼠标移动而消失。
  // 这里刻意不回复（fire-and-forget）：Firefox 的事件页在
  // 「内容脚本 → 后台 → 异步 sendResponse」接力上不可靠，
  // 结果一律通过下面的 tabs.sendMessage 下发。
  if (msg.action === 'qr_capture_for_select') {
    const tabId = sender.tab && sender.tab.id;
    traceFirefox('region.capture.start', {tabId: tabId, windowId: sender.tab && sender.tab.windowId});
    if (typeof tabId !== 'number') return;
    captureVisibleTab(sender.tab.windowId, (dataUrl) => {
      if (!dataUrl || chrome.runtime.lastError) {
        const error = t('screenshotFailedPage');
        traceFirefox('region.capture.error', chrome.runtime.lastError && chrome.runtime.lastError.message);
        chrome.tabs.sendMessage(tabId, {
          __momoqrdecoder_select_screenshot: null,
          __momoqrdecoder_select_screenshot_error: error
        }, () => { void chrome.runtime.lastError; });
        return;
      }
      traceFirefox('region.capture.ok', {tabId: tabId, dataUrlLength: dataUrl.length});
      chrome.tabs.sendMessage(tabId, {__momoqrdecoder_select_screenshot: dataUrl}, () => {
        void chrome.runtime.lastError;
      });
    });
    return;
  }

  // 区域截图识别（regionOverlay 发起）。同样 fire-and-forget：
  // 结果经 notifyTab 直接显示在页面上，不依赖消息回复通道。
  if (msg.action === 'qr_region_selected') {
    const tabId = sender.tab && sender.tab.id;
    if (typeof tabId !== 'number') return;
    const {x, y, w, h} = msg.region;
    const anchor = msg.anchor;
    traceFirefox('region.selected', {tabId: tabId, dataUrlLength: msg.dataUrl && msg.dataUrl.length, region: msg.region});
    const done = (result) => {
      traceFirefox('region.decode.done', result.error ? {error: result.error} : {found: !!(result.data || result.multi)});
      notifyTab(tabId, result, anchor);
    };
    // 冻结画面模式：overlay 会把截图 dataUrl 一并带过来，
    // 直接用它裁剪，避免二次截屏与冻结画面不一致。
    if (msg.dataUrl) {
      showQRLoading(tabId, anchor);
      decodeRegion(msg.dataUrl, x, y, w, h).then(done);
      return;
    }
    // 兼容旧协议（未携带 dataUrl）：重新截屏后裁剪
    captureVisibleTab(sender.tab.windowId, (dataUrl) => {
      if (!dataUrl || chrome.runtime.lastError) {
        traceFirefox('region.recapture.error', chrome.runtime.lastError && chrome.runtime.lastError.message);
        done({error: t('screenshotFailedPage')});
        return;
      }
      showQRLoading(tabId, anchor);
      decodeRegion(dataUrl, x, y, w, h).then(done);
    });
    return;
  }

  // 全页截图解码（popup 立即/延迟扫描）
  if (msg.action === 'decodeScreenshot') {
    traceFirefox('popup.scan.start');
    captureVisibleTab(null, (dataUrl) => {
      if (!dataUrl || chrome.runtime.lastError) {
        traceFirefox('popup.scan.capture.error', chrome.runtime.lastError && chrome.runtime.lastError.message);
        sendResponse({error: t('screenshotFail', [chrome.runtime.lastError ? chrome.runtime.lastError.message : t('unknownError')])});
        return;
      }
      traceFirefox('popup.scan.capture.ok', {dataUrlLength: dataUrl.length});
      withDeadline(decodeWithFallback(dataUrl), DECODE_DEADLINE_MS, () => ({error: t('qrScanFailed')}))
        .then((result) => {
          traceFirefox('popup.scan.done', result.error ? {error: result.error} : {found: !!(result.data || result.multi)});
          sendResponse(result);
        });
    });
    return true;
  }

  // 图片解码（popup 上传文件/剪贴板）
  if (msg.action === 'decodeImageDataUrl') {
    traceFirefox('upload.decode.start', {dataUrlLength: msg.dataUrl && msg.dataUrl.length});
    if (!msg.dataUrl || typeof msg.dataUrl !== 'string') {
      sendResponse({error: t('noImageData')});
      return;
    }
    withDeadline(decodeWithFallback(msg.dataUrl), DECODE_DEADLINE_MS, () => ({error: t('qrScanFailed')}))
      .then((result) => {
        traceFirefox('upload.decode.done', result.error ? {error: result.error} : {found: !!(result.data || result.multi)});
        sendResponse(result);
      });
    return true;
  }
});

// 页面 UI 消息序号。loading 与 result 是两条独立的异步链（各自可能走
// 「发送失败 → 注入 → 重发」），到达顺序不保证：jsQR 很快时 result 的重发
// 会先完成，loading 的重发后到并覆盖结果面板，表现为永久转圈。
// 每条消息带递增序号，由 qrNotify 丢弃过期消息。
let uiMessageSeq = 0;
function nextUiSeq() {
  uiMessageSeq += 1;
  return uiMessageSeq;
}

// 按需确保页面通知脚本已注入，再发送加载状态或识别结果。
// 首次发送失败时注入脚本并重发，最多重试两次，避免结果静默丢失。
// 全程用 Promise 形式：Firefox 的 chrome.tabs.sendMessage / scripting.executeScript
// 不支持回调，回调写法在 Firefox 下永不触发，会导致只有加载框、没有结果。
function sendTabUiMessage(tabId, message, attempt) {
  const tries = typeof attempt === 'number' ? attempt : 0;
  const kind = message.__momoqrdecoder_loading ? 'loading' : 'result';
  return sendTabMessage(tabId, message).then((resp) => {
    if (resp !== null) {
      traceFirefox('ui.message.ok', {tabId: tabId, type: kind});
      return;
    }
    traceFirefox('ui.message.inject', {tabId: tabId, tries: tries});
    if (tries >= 2) return;
    return runScript({
      target: {tabId: tabId},
      files: ['src/qrNotify.js']
    }).then((results) => {
      if (!results) {
        traceFirefox('ui.inject.error', {tabId: tabId});
        return; // 受限页面，无法显示通知
      }
      traceFirefox('ui.inject.ok', {tabId: tabId});
      return sendTabUiMessage(tabId, message, tries + 1);
    });
  });
}

function showQRLoading(tabId, anchor) {
  sendTabUiMessage(tabId, {
    __momoqrdecoder_loading: {anchor: anchor},
    __momoqrdecoder_seq: nextUiSeq()
  });
}

function notifyTab(tabId, result, anchor) {
  const payload = anchor ? Object.assign({}, result, {anchor: anchor}) : result;
  sendTabUiMessage(tabId, {
    __momoqrdecoder_notify: payload,
    __momoqrdecoder_seq: nextUiSeq()
  });
}

// ================= 解码回退链 =================
// jsQR 是轻量标准解码器，速度快但无法识别"艺术化/美化"二维码
// （如小红书/微信的圆点、心形模块二维码）。当 jsQR 失败时，
// 回退到微信 WeChatQRCode 引擎（OpenCV WASM，运行于 offscreen
// document，识别率高但体积大、首启慢）。

let offscreenReady = null; // offscreen 页面的初始化 Promise
const OFFSCREEN_FRAME_ID = 'momoqrdecoder-offscreen-frame';

// 确保承载 offscreen 页面的上下文已就绪。
// Chromium：src/offscreenChrome.js 定义了 self.__momoCreateChromeOffscreen
//   （chrome.offscreen API），该文件只存在于 Chromium 包中；
// Firefox：没有该 API（后台是事件页，本身拥有 DOM），改为在后台页里
//   嵌入一个隐藏 iframe，消息协议保持一致。
function ensureOffscreen() {
  if (offscreenReady) return offscreenReady;
  offscreenReady = (async () => {
    if (typeof self.__momoCreateChromeOffscreen === 'function') {
      await self.__momoCreateChromeOffscreen(t('offscreenJustification'));
    } else {
      await createFirefoxOffscreenFrame();
    }
  })().catch((e) => {
    offscreenReady = null; // 允许下次重试
    throw e;
  });
  return offscreenReady;
}

// Firefox：在后台事件页内嵌入隐藏 iframe 承载 offscreen.html。
// iframe 里的 offscreen.js 注册 runtime.onMessage 监听，
// background 仍用 runtime.sendMessage 与它通信（不同 frame，可正常送达）。
function createFirefoxOffscreenFrame() {
  return new Promise((resolve, reject) => {
    const existing = document.getElementById(OFFSCREEN_FRAME_ID);
    const frame = existing || document.createElement('iframe');
    let timer = null;

    const cleanup = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      frame.removeEventListener('load', onLoad);
      frame.removeEventListener('error', onError);
    };
    const onLoad = () => {
      cleanup();
      frame.dataset.momoqrReady = '1';
      traceFirefox('wechat.frame.ready');
      resolve();
    };
    const onError = () => {
      cleanup();
      traceFirefox('wechat.frame.error');
      reject(new Error(t('offscreenUnsupported')));
    };

    // 已加载完成的 iframe 直接复用（重试时不会再次触发 load）
    if (existing && (existing.dataset.momoqrReady === '1' ||
        (existing.contentDocument && existing.contentDocument.readyState === 'complete'))) {
      existing.dataset.momoqrReady = '1';
      resolve();
      return;
    }

    frame.addEventListener('load', onLoad, {once: true});
    frame.addEventListener('error', onError, {once: true});
    timer = setTimeout(onError, 10000);

    if (!existing) {
      frame.id = OFFSCREEN_FRAME_ID;
      frame.style.display = 'none';
      frame.src = chrome.runtime.getURL('src/offscreen.html');
      traceFirefox('wechat.frame.create', frame.src);
      (document.body || document.documentElement).appendChild(frame);
    }
  });
}

// 向 offscreen 发送解码请求并等待响应。
// 首次调用时 offscreen 需要下载/解析约 5MB 引擎脚本并加载模型，
// 消息可能在监听器注册前被丢弃，因此做若干次重试。
function sendWechatDecode(dataUrl, retries) {
  return new Promise((resolve) => {
    const attempt = (left) => {
      traceFirefox('wechat.request', {retriesLeft: left, dataUrlLength: dataUrl && dataUrl.length});
      chrome.runtime.sendMessage({type: 'wechatDecode', dataUrl: dataUrl}, (resp) => {
        if (chrome.runtime.lastError) {
          traceFirefox('wechat.message.error', chrome.runtime.lastError.message);
          if (left > 0) {
            setTimeout(() => attempt(left - 1), 1500);
            return;
          }
          // offscreen 可能被回收/不可达：用错误码，最后由 localizeError 统一翻译
          resolve({error: 'WECHAT_ENGINE_UNREACHABLE: ' + chrome.runtime.lastError.message});
          return;
        }
        traceFirefox('wechat.message.response', resp && (resp.error ? {error: resp.error} : {found: !!resp.data, multi: !!resp.multi}));
        if (!resp) { resolve({error: 'ENGINE_NO_RESPONSE'}); return; }
        if (resp.error) { resolve({error: resp.error}); return; }
        if (resp.data) { resolve({data: resp.data}); return; }
        if (resp.multi) { resolve({multi: resp.multi}); return; }
        resolve({error: 'NO_QR_DETECTED'});
      });
    };
    attempt(retries);
  });
}

// 调用 offscreen 中的微信引擎解码
function decodeWithWechatEngine(dataUrl) {
  return (async () => {
    await ensureOffscreen();
    let resp = await sendWechatDecode(dataUrl, 3);
    // offscreen 文档可能已被 Chrome 闲置回收（Receiving end does not exist），
    // 重建文档后重试一次。
    if (resp.error && isWechatUnreachable(resp.error)) {
      offscreenReady = null;
      await ensureOffscreen();
      resp = await sendWechatDecode(dataUrl, 2);
    }
    return resp;
  })().catch((e) => ({error: t('wechatEngineStartFailed', [e && e.message || e])}));
}

// 统一解码入口：jsQR 失败时自动回退微信引擎
async function decodeWithFallback(dataUrl) {
  const result = await decodeImageDataUrl(dataUrl);
  traceFirefox('jsqr.result', result.error ? {error: result.error} : {found: !!(result.data || result.multi)});
  if (!result.error) return result;
  traceFirefox('wechat.fallback.start');
  const wechatResult = await decodeWithWechatEngine(dataUrl);
  traceFirefox('wechat.fallback.done', wechatResult.error ? {error: wechatResult.error} : {found: !!(wechatResult.data || wechatResult.multi)});
  if (!wechatResult.error) return wechatResult;
  // 微信引擎明确报"未检测到二维码"时保留 jsQR 的提示；
  // 若微信引擎本身启动失败/不可用，则透传其真实原因（含错误码翻译），便于定位。
  if (wechatResult.error === 'NO_QR_DETECTED' || /未检测到二维码/.test(wechatResult.error)) return result;
  return {error: localizeError(wechatResult.error)};
}

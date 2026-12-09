// popup.js —— 弹窗逻辑：下发扫描指令、展示识别结果
// 所有解码均由 background 统一完成，popup 只负责指令与展示

// 本地化辅助：取翻译文本，缺失时回退 key（键存在才替换，避免误清空元素）
function t(key, subs) { return chrome.i18n.getMessage(key, subs) || key; }

// 渲染 HTML 中带 data-i18n 的元素文本（按钮、提示等）
document.querySelectorAll('[data-i18n]').forEach(el => {
  const msg = chrome.i18n.getMessage(el.dataset.i18n);
  if (msg) el.textContent = msg;
});

// 文档标题跟随界面语言（html 里写死的是英文名，这里按浏览器语言覆盖）。
// chrome.i18n 在 Chromium(Chrome/Edge) 与 Firefox 上行为一致，两个构建共用本文件。
document.title = chrome.i18n.getMessage('extName') || 'momoQRdecoder';

const scanBtn = document.getElementById('scanBtn');
const delayBtn = document.getElementById('delayBtn');
const regionBtn = document.getElementById('regionBtn');
const uploadBtn = document.getElementById('uploadBtn');
const countdown = document.getElementById('countdown');
const loading = document.getElementById('loading');
const resultDiv = document.getElementById('result');
const errorDiv = document.getElementById('error');
const fileInput = document.getElementById('qr-file-input');

// 网址判定：支持省略协议、端口、路径/查询/锚点、Unicode 域名
const URL_PATTERN = /^(https?:\/\/)?([\p{L}\p{N}-]+\.)+\p{L}{2,}(:\d+)?(\/[^\s]*)?$/iu;

function showLoading(show) {
  loading.style.display = show ? 'block' : 'none';
}

function showError(msg) {
  errorDiv.innerHTML = '';
  // textContent 渲染，防注入
  const textEl = document.createElement('div');
  textEl.textContent = msg;
  errorDiv.appendChild(textEl);

  // 复制按钮（与区域截图悬浮通知保持一致）
  const btnGroup = document.createElement('div');
  btnGroup.style.cssText = 'text-align:center;margin-top:8px;';
  const btnCopy = document.createElement('button');
  btnCopy.textContent = t('copyContent');
  btnCopy.className = 'btn blue';
  btnCopy.onclick = () => {
    navigator.clipboard.writeText(msg).then(() => {
      btnCopy.textContent = t('copied');
      setTimeout(() => { btnCopy.textContent = t('copyContent'); }, 1200);
    }).catch(() => {
      btnCopy.textContent = t('copyFailed');
      setTimeout(() => { btnCopy.textContent = t('copyContent'); }, 1200);
    });
  };
  btnGroup.appendChild(btnCopy);
  errorDiv.appendChild(btnGroup);
  errorDiv.style.display = 'block';
}

function hideError() {
  errorDiv.style.display = 'none';
}

function hideResult() {
  resultDiv.style.display = 'none';
  resultDiv.innerHTML = '';
}

// 在目标容器内渲染单条识别结果（内容 + 操作按钮）
function appendResult(target, text) {
  const contentDiv = document.createElement('div');
  contentDiv.textContent = text; // textContent 防注入
  target.appendChild(contentDiv);

  const btnGroup = document.createElement('div');
  btnGroup.style.cssText = 'text-align:center;margin-top:10px;';

  const btnCopy = document.createElement('button');
  btnCopy.textContent = t('copyAll');
  btnCopy.className = 'btn blue';
  btnCopy.onclick = () => {
    navigator.clipboard.writeText(text).then(() => {
      btnCopy.textContent = t('copied');
      setTimeout(() => { btnCopy.textContent = t('copyAll'); }, 1200);
    }).catch(() => {
      btnCopy.textContent = t('copyFailed');
      setTimeout(() => { btnCopy.textContent = t('copyAll'); }, 1200);
    });
  };
  btnGroup.appendChild(btnCopy);

  if (URL_PATTERN.test(text)) {
    const btnOpen = document.createElement('button');
    btnOpen.textContent = t('openNewTab');
    btnOpen.className = 'btn blue';
    btnOpen.onclick = () => {
      let url = text;
      if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
      // 使用回调形式：部分浏览器(如夸克)的 tabs.create 在返回 Promise
      // 时可能因内部读取 undefined 报错，回调形式可避免未处理的
      // Promise rejection 污染插件错误日志。
      chrome.tabs.create({url: url}, () => {
        if (chrome.runtime.lastError) {
          showError(t('openNewTabFailed', [chrome.runtime.lastError.message]));
        }
      });
    };
    btnGroup.appendChild(btnOpen);
  }
  target.appendChild(btnGroup);
}

// 主结果区展示单条结果，可带灰色提示前缀
function showResult(text, notice) {
  resultDiv.innerHTML = '';
  if (notice) {
    const head = document.createElement('div');
    head.style.cssText = 'color:#888;font-size:13px;margin-bottom:8px;';
    head.textContent = notice;
    resultDiv.appendChild(head);
  }
  appendResult(resultDiv, text);
  resultDiv.style.display = 'block';
}

// 多二维码结果展示（每个结果独立成块，各带操作按钮）
function showMultiResult(arr) {
  const uniq = Array.from(new Set(arr));
  if (uniq.length === 1) {
    showResult(uniq[0], arr.length > 1 ? t('multiSame') : null);
    return;
  }
  resultDiv.innerHTML = '';
  const head = document.createElement('div');
  head.style.cssText = 'color:#888;font-size:13px;margin-bottom:8px;';
  head.textContent = t('multiList');
  resultDiv.appendChild(head);
  uniq.forEach((text, idx) => {
    const box = document.createElement('div');
    box.style.cssText = 'margin-bottom:10px;padding:7px 8px;background:#f8f8fa;border-radius:4px;';
    const label = document.createElement('div');
    label.style.cssText = 'font-size:13px;color:#333;margin-bottom:4px;';
    label.textContent = t('qrN', [idx + 1]);
    box.appendChild(label);
    appendResult(box, text);
    resultDiv.appendChild(box);
  });
  resultDiv.style.display = 'block';
}

// 统一处理后台返回的识别结果
function handleDecodeResult(result) {
  showLoading(false);
  if (!result) { showError(t('backendNoResponse')); return; }
  if (result.error) { showError(result.error); }
  else if (result.multi) { showMultiResult(result.multi); }
  else { showResult(result.data); }
}

// ---------- 立即/延迟扫描 ----------
function doScan(delay) {
  hideResult();
  hideError();
  showLoading(false);
  if (delay > 0) {
    requestPageCountdown('scan');
    return;
  }
  realScan();
}

function requestPageCountdown(mode) {
  hideResult();
  hideError();
  showLoading(false);
  chrome.tabs.query({active: true, currentWindow: true}, tabs => {
    const tab = tabs && tabs[0];
    if (!tab || typeof tab.id !== 'number') {
      showError(t('noActiveTab'));
      return;
    }
    chrome.runtime.sendMessage({action: 'startPageCountdown', mode: mode, tabId: tab.id}, resp => {
      if (chrome.runtime.lastError || !resp) {
        showError(t('backendNoResponse'));
      } else if (resp.error) {
        showError(resp.error);
      } else {
        // 页面倒计时与后续操作不依赖弹窗存活。
        window.close();
      }
    });
  });
}

function realScan() {
  showLoading(true);
  chrome.runtime.sendMessage({action: 'decodeScreenshot'}, handleDecodeResult);
}

// ---------- 手动上传 ----------
// 图片（上传文件/剪贴板）交给后台统一解码
function decodeImage(dataUrl) {
  showLoading(true);
  chrome.runtime.sendMessage({action: 'decodeImageDataUrl', dataUrl: dataUrl}, handleDecodeResult);
}

// 是否移动环境：移动版浏览器(Android Edge 等)的扩展 popup 常常无法唤起
// 系统文件选择器，需要改用独立上传页
function isMobileEnv() {
  // 两个信号取"或"：桌面 DevTools 的设备模拟下 UA 与 userAgentData 可能不一致
  const uaMobile = /Android|iPhone|iPad|iPod|IEMobile|Opera Mini|Mobile/i.test(navigator.userAgent || '');
  try {
    if (navigator.userAgentData && typeof navigator.userAgentData.mobile === 'boolean') {
      return navigator.userAgentData.mobile || uaMobile;
    }
  } catch (e) { /* 忽略：部分浏览器无 userAgentData */ }
  return uaMobile;
}

function isFirefoxRuntime() {
  return /Firefox\//i.test(navigator.userAgent || '');
}

// 兜底：在新标签页打开扩展内上传页（普通标签页中 file input 可正常工作）
function openUploadPage() {
  chrome.tabs.create({url: chrome.runtime.getURL('src/upload.html')}, () => {
    if (chrome.runtime.lastError) {
      showError(t('openNewTabFailed', [chrome.runtime.lastError.message]));
    }
  });
}

// ---------- 文件选择器 ----------
// 选择器成功弹出时 popup 必定失焦或隐藏；据此判断"点了没反应"的场景
let pickerWatchTimer = null;

function onVisibilityCheck() { if (document.hidden) markPickerOpened(); }

function markPickerOpened() {
  if (pickerWatchTimer) { clearTimeout(pickerWatchTimer); pickerWatchTimer = null; }
  window.removeEventListener('blur', markPickerOpened);
  document.removeEventListener('visibilitychange', onVisibilityCheck);
}

// 唤起文件选择器：优先 showPicker()，失败回退 click()
function pickFile() {
  if (!fileInput) { openUploadPage(); return; }
  fileInput.value = ''; // 清空以便重复选择同一文件
  markPickerOpened();
  window.addEventListener('blur', markPickerOpened, {once: true});
  document.addEventListener('visibilitychange', onVisibilityCheck, {once: true});
  try {
    if (typeof fileInput.showPicker === 'function') fileInput.showPicker();
    else fileInput.click();
  } catch (e) {
    try { fileInput.click(); } catch (e2) { markPickerOpened(); openUploadPage(); return; }
  }
  // 1.5s 内既没选中文件、popup 也没失焦 => 选择器未弹出，移动端自动改用上传页
  pickerWatchTimer = setTimeout(() => {
    pickerWatchTimer = null;
    window.removeEventListener('blur', markPickerOpened);
    document.removeEventListener('visibilitychange', onVisibilityCheck);
    if (fileInput.files && fileInput.files.length) return;
    if (isMobileEnv()) openUploadPage();
  }, 1500);
}

// change 只注册一次：文件选中后读取并解码
if (fileInput) {
  fileInput.addEventListener('change', () => {
    markPickerOpened();
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = e => decodeImage(e.target.result);
    reader.onerror = () => showError(t('fileReadFail'));
    reader.readAsDataURL(file);
  });
}

function showUploadBtns() {
  hideResult();
  hideError();
  hideUploadBtns();
  const uploadGroup = document.createElement('div');
  uploadGroup.id = 'qr-upload-group';
  uploadGroup.style.textAlign = 'center';

  // 读取剪贴板图片：按 API 可用性判断（Edge / Chrome / Firefox 桌面端均支持
  // navigator.clipboard.read），不支持的环境不显示该按钮，只保留上传文件入口。
  if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
    const btnClipboard = document.createElement('button');
    btnClipboard.textContent = t('readClipboard');
    btnClipboard.className = 'btn blue';
    btnClipboard.style.marginRight = '12px';
    btnClipboard.onclick = async () => {
      btnClipboard.disabled = true;
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          for (const type of item.types) {
            if (type.startsWith('image/')) {
              const blob = await item.getType(type);
              const reader = new FileReader();
              reader.onload = e => decodeImage(e.target.result);
              reader.onerror = () => showError(t('clipboardReadFail'));
              reader.readAsDataURL(blob);
              return;
            }
          }
        }
        showError(t('clipboardNoImage'));
      } catch (e) {
        showError(t('clipboardFail', [e.message]));
      } finally {
        btnClipboard.disabled = false;
      }
    };
    uploadGroup.appendChild(btnClipboard);
  }

  // 上传入口按环境分流：
  // 移动端 popup 无法唤起系统文件选择器（真机验证），直接给"在新页面上传"，
  // 省掉一次无效点击和 1.5s 等待；桌面端 popup 选择器可用，直接用"上传文件"。
  if (isMobileEnv()) {
    const btnNewTab = document.createElement('button');
    btnNewTab.textContent = t('uploadInNewTab');
    btnNewTab.className = 'btn blue';
    btnNewTab.onclick = openUploadPage;
    uploadGroup.appendChild(btnNewTab);
  } else {
    const btnFile = document.createElement('button');
    btnFile.textContent = t('uploadFile');
    btnFile.className = 'btn blue';
    btnFile.onclick = pickFile;
    uploadGroup.appendChild(btnFile);
  }

  countdown.innerHTML = '';
  countdown.appendChild(uploadGroup);
  countdown.style.display = 'block';
}

// Firefox：打开一个独立的小窗口承载同一套上传界面。
// 原因：Firefox 在文件选择器弹出时会关闭扩展弹窗（Bugzilla 1292701），
// 弹窗内的 input[type=file] 流程必然中断；独立窗口不会因此被销毁。
//
// 窗口尺寸与 background.js 的同名常量保持一致（两处都要用，改动需同步）。
const UPLOAD_WINDOW_WIDTH = 460;
const UPLOAD_WINDOW_HEIGHT = 620;

// 记录最近一次鼠标的屏幕坐标，作为上传窗口的锚点。
// click 事件自带 screenX/screenY，这里再兜一层 mousemove，
// 避免个别环境下点击事件拿不到坐标。
let lastMouseScreen = null;
['mousemove', 'mousedown', 'click'].forEach((type) => {
  document.addEventListener(type, (e) => {
    if (typeof e.screenX === 'number' && typeof e.screenY === 'number') {
      lastMouseScreen = {x: e.screenX, y: e.screenY};
    }
  }, true);
});

// 以锚点为中心算出窗口左上角，并夹在当前屏幕的可用区域内，
// 避免窗口被挤出屏幕或压到任务栏（Firefox 会拒绝把窗口底部放进任务栏区域）。
// 拿不到屏幕信息时返回空对象，交由浏览器按默认方式摆放。
function computeWindowPosition(anchor) {
  if (!anchor || typeof anchor.x !== 'number' || typeof anchor.y !== 'number') return {};
  const availLeft = typeof screen.availLeft === 'number' ? screen.availLeft : 0;
  const availTop = typeof screen.availTop === 'number' ? screen.availTop : 0;
  const availWidth = screen.availWidth || screen.width || 0;
  const availHeight = screen.availHeight || screen.height || 0;
  if (!availWidth || !availHeight) return {};
  const maxLeft = availLeft + Math.max(0, availWidth - UPLOAD_WINDOW_WIDTH);
  const maxTop = availTop + Math.max(0, availHeight - UPLOAD_WINDOW_HEIGHT);
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  return {
    left: Math.round(clamp(anchor.x - UPLOAD_WINDOW_WIDTH / 2, availLeft, maxLeft)),
    top: Math.round(clamp(anchor.y - UPLOAD_WINDOW_HEIGHT / 2, availTop, maxTop))
  };
}

function openUploadWindow(anchor) {
  const position = computeWindowPosition(anchor || lastMouseScreen);
  const createProps = {
    url: chrome.runtime.getURL('src/upload.html'),
    type: 'popup',
    width: UPLOAD_WINDOW_WIDTH,
    height: UPLOAD_WINDOW_HEIGHT
  };
  // Firefox 109 起 windows.create 会尊重 popup 类型的 left/top（Bugzilla 1271047），
  // 高分屏 200% 缩放下的定位偏差也已在 153/154 修复（Bugzilla 1982177）。
  if (typeof position.left === 'number' && typeof position.top === 'number') {
    createProps.left = position.left;
    createProps.top = position.top;
  }
  chrome.windows.create(createProps, () => {
    if (chrome.runtime.lastError) {
      openUploadPage();
      return;
    }
    window.close();
  });
}

function hideUploadBtns() {
  const uploadGroup = document.getElementById('qr-upload-group');
  if (uploadGroup && uploadGroup.parentNode) uploadGroup.parentNode.removeChild(uploadGroup);
  if (!countdown.textContent.trim()) countdown.style.display = 'none';
}

// ---------- 事件绑定 ----------
// 延迟扫描与区域截图统一走页面倒计时（弹窗关闭后任务仍继续），与 Edge 完全一致。
scanBtn.onclick = () => doScan(0);
delayBtn.onclick = () => doScan(3);
regionBtn.onclick = () => requestPageCountdown('region');
// 移动端 popup 无法唤起系统文件选择器；Firefox 的 popup 会被文件选择器顶掉。
// 移动端沿用独立上传页，Firefox 桌面端改用独立小窗口（体验更接近 Edge 的弹窗内上传），
// 桌面 Chromium 保持弹窗内直接选择文件。
// 点击事件自带鼠标屏幕坐标，作为独立窗口的锚点。
uploadBtn.onclick = (event) => {
  if (isMobileEnv()) {
    openUploadPage();
    return;
  }
  if (isFirefoxRuntime()) {
    const anchor = event && typeof event.screenX === 'number'
      ? {x: event.screenX, y: event.screenY}
      : null;
    openUploadWindow(anchor);
    return;
  }
  showUploadBtns();
};

// ---------- 移动端精简布局 ----------
// 延迟扫描需要 popup 在倒计时期间保持打开，区域截图依赖鼠标拖拽框选，
// 两者在手机（Edge Android 等）上均不可用；直接移除，只保留“立即扫描”和“上传图片”。
// 桌面端保持四个入口不变。
function applyMobileLayout() {
  if (!isMobileEnv()) return;
  // 弹层高度由浏览器给定，内容垂直居中消除下方大片空白（样式见 popup.html 的 body.mobile）
  document.body.classList.add('mobile');
  if (delayBtn) delayBtn.remove();
  if (regionBtn) regionBtn.remove();
  const mainRow = document.getElementById('mainRow');
  const subRow = document.getElementById('subRow');
  if (mainRow && subRow) {
    mainRow.appendChild(uploadBtn); // 上传并入第一行，两个按钮并排居中
    subRow.remove();
  }
}

applyMobileLayout();

// ---------- 右键「手动上传」唤出时自动展开上传区 ----------
// background 在调用 action.openPopup() 前打一个一次性标记，面板加载后取回。
// 仅桌面 Chromium 走这条路：Firefox 弹出文件选择器会关掉面板（见 background.js）。
if (!isMobileEnv() && !isFirefoxRuntime()) {
  try {
    chrome.runtime.sendMessage({action: 'takeAutoUpload'}, (resp) => {
      if (chrome.runtime.lastError) return;
      if (resp && resp.autoUpload) showUploadBtns();
    });
  } catch (e) {
    // 面板上下文异常时保持默认界面
  }
}

// ---------- 扩展名与版本号（从 manifest 动态读取） ----------
const manifest = chrome.runtime.getManifest();
// 左上角标题：getManifest 返回的 name 已是按浏览器语言本地化后的值
const extNameEl = document.getElementById('extName');
if (extNameEl) extNameEl.textContent = manifest.name || 'momoQRdecoder';
// 右上角版本号标签（英文名已移至底部页脚）
document.getElementById('version').textContent = 'v' + (manifest.version || '');

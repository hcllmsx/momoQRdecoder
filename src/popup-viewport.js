// 移动端（Edge / Chrome Android）必须声明 viewport，否则页面按 980px 排版后整体缩小到
// 屏幕宽度，按钮与文字会缩到约 0.4 倍，body.mobile 里的 48px 按钮实际只剩 19px。
// 只在移动端注入：桌面扩展弹窗的尺寸由内容决定，加 viewport 反而可能影响宽度。
//
// 本文件必须以同步方式在 <head> 中引入（不要加 async / defer），
// 保证在首次排版前就生效。
//
// 为什么不是内联 <script>：manifest 的 extension_pages CSP 为
// script-src 'self' 'wasm-unsafe-eval'，未放开 'unsafe-inline'，
// 内联脚本会被浏览器直接拦掉，一行都不执行。
(function () {
  var mobile = /Android|iPhone|iPad|iPod|IEMobile|Opera Mini|Mobile/i.test(navigator.userAgent || '');
  try {
    if (navigator.userAgentData && navigator.userAgentData.mobile === true) mobile = true;
  } catch (e) { /* 忽略：部分浏览器无 userAgentData */ }
  if (!mobile) return;
  var meta = document.createElement('meta');
  meta.name = 'viewport';
  meta.content = 'width=device-width, initial-scale=1.0';
  document.head.appendChild(meta);
})();

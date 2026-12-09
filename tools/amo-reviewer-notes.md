## 第三方库披露

本扩展包含以下第三方开源库，均为各项目官方发布的发行文件（npm registry / 官方 GitHub 仓库），
未自行编译。其中两个 JS 文件做了极小的运行时补丁，原因见下。

### 1. jsQR 1.4.0 — Apache-2.0
- 发行文件：https://github.com/cozmo/jsQR/blob/v1.4.0/dist/jsQR.js
- npm：https://www.npmjs.com/package/jsqr/v/1.4.0
- 包内：`src/jsQR.js`（即 dist/jsQR.js，未压缩 webpack UMD）
- 用途：标准二维码解码

修改（2 处，Firefox 兼容性）：官方 `computeDimension()` 在 `moduleSize < 1` 时
`throw new Error("Invalid module size")`；本项目改为 `return null`，并在调用点
`findAlignmentPattern()` 增加判空。原因：本扩展对任意网页截图做全图+滑窗扫描，
误判定位图案很常见，官方实现会抛异常，而 Firefox 调试器会在捕获异常时暂停
background task。改为返回 null（视为未匹配）后行为等价。其余算法逻辑未改动。

### 2. opencv-qr 0.7.1 — MIT
- 仓库：https://github.com/leidenglai/opencv-js-qrcode
- npm：https://www.npmjs.com/package/opencv-qr/v/0.7.1
- 包内：`src/OpencvQr.js`（即 dist/OpencvQr.js）
- 上游：OpenCV.js + opencv_contrib wechat_qrcode（均 Apache-2.0）
- 用途：美化/艺术二维码识别

该包是上游作者用 Emscripten 预编译后发布到 npm 的发行包，本项目直接使用其官方
发行文件，未自行编译。

修改（1 处，规避 unsafe-eval）：上游生成带名字的函数包装器时使用 `new Function`
（等价 eval）。本项目替换为等价的普通闭包 + `Object.defineProperty(F,"name",...)`。
原因：引擎运行在 content_security_policy.sandbox 声明的沙箱 iframe 中，上游的
`new Function` 会触发 AMO 静态扫描的 unsafe-eval 告警。替换后行为完全等价。
其余逻辑未改动。

### 3. WeChatQRCode CNN 模型 — 官方原始文件，未修改
来自 https://github.com/WeChatCV/opencv_3rdparty/tree/wechat_qrcode（wechat_qrcode 分支）
- src/models/detect.caffemodel SHA256 cc49b8c9babaf45f3037610fe499df38c8819ebda29e90ca9f2e33270f6ef809
- src/models/sr.caffemodel SHA256 e5d36889d8e6ef2f1c1f515f807cec03979320ac81792cd8fb927c31fd658ae3

两个文件与上游逐字节一致。detect.prototxt / sr.prototxt（网络结构定义）以文本形式
内嵌在 src/OpencvQr.js 中，同样来自上游。

## 沙箱 iframe 与 unsafe-eval

OpenCV.js 的 Embind 绑定层运行期需要 `new Function` 动态生成胶水代码，而 MV3 扩展页面
的 CSP 禁止 unsafe-eval 且无法在 extension_pages 中放开，故引擎放在
content_security_policy.sandbox 声明的沙箱 iframe（src/sandbox.html）中运行。
沙箱页面没有 chrome.* API、也无法跨源 fetch 扩展资源，因此两个 caffemodel 由
src/offscreen.js（非沙箱、同源）预取后转成 data: URL 通过 postMessage 注入。
postMessage 的 targetOrigin 均为 '*'，因沙箱 origin 为 opaque 无法指定具体 origin；
沙箱内只做纯图像解码（输入图片像素、输出二维码文本），不含用户数据处理逻辑。

## 构建说明

本项目没有构建步骤：src/ 下的 JS/HTML/模型文件即最终产物，未使用 webpack/rollup/terser
等打包或压缩工具。发布时仅由 tools/prepare-release.js 做文本与文件层面处理：
去除 _locales 中扩展名的 dev 后缀、移除 src/upload.html 的环境诊断区、从 Firefox 包
移除 Chromium 专属的 src/offscreenChrome.js（chrome.offscreen 为 Chromium 专有 API）。
不涉及代码编译或压缩，故无需提交源码包。

## 提交方式

由 GitHub Actions 自动构建并通过 AMO API 提交。
仓库：https://github.com/hcllmsx/momoQRdecoder

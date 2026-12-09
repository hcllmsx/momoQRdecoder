# Notes for Reviewers（提交给 Mozilla 审核员的说明）

本文件由 `.github/workflows/release.yml` 在自动提交 AMO 时作为 `approval_notes` 传入，
也可在本地手动提交时使用：

```bash
python3 tools/amo-submit.py --zip <包> --notes-file tools/amo-reviewer-notes.md
```

**维护提示**：修改了 `src/` 下第三方库文件、或更换了库版本后，必须同步更新本文件。
内容要求：链接必须指向**固定 tag / release 的原始文件**，不要用 `master` / `main` 分支或 CDN 链接。

---

## 第三方库披露

本扩展包含以下第三方开源库。均为各项目**官方发布的发行文件**（npm registry 或官方 GitHub 仓库），
未做重新编译；其中两个 JS 文件在官方发行文件基础上做了**极小的运行时补丁**，补丁内容与原因见下。

### 1. jsQR 1.4.0 — Apache-2.0

- 官方仓库：https://github.com/cozmo/jsQR
- 发行文件（tag `v1.4.0`）：https://github.com/cozmo/jsQR/blob/v1.4.0/dist/jsQR.js
- npm：https://www.npmjs.com/package/jsqr/v/1.4.0
- 包内文件：`src/jsQR.js`（来自 `dist/jsQR.js`，未压缩 webpack UMD bundle）
- 用途：标准二维码解码（`jsQR(imageData, width, height)`）

**本项目所做的修改（2 处，均为 Firefox 兼容性修复）**

`computeDimension()` 中，官方实现在模块尺寸无效时抛异常：

```js
if (moduleSize < 1) {
    throw new Error("Invalid module size");
}
```

本项目改为返回 `null`，并在调用点 `findAlignmentPattern()` 增加判空：

```js
// computeDimension
if (!Number.isFinite(moduleSize) || moduleSize < 1) {
    return null;
}
// findAlignmentPattern
_a = computeDimension(topLeft, topRight, bottomLeft, matrix);
if (!_a) {
    return null;
}
```

**原因**：本扩展会对任意网页截图做全图 + 滑窗扫描，误判定位图案（false finder-pattern candidate）
非常常见。官方实现在这种情况下抛异常，而 Firefox 调试器会在**捕获异常**时暂停扩展的
background task，导致扫码功能在调试场景下中断。改为返回 `null`（视为「未匹配」）后行为等价，
但不再产生异常。除此之外未改动任何算法逻辑。

### 2. opencv-qr 0.7.1 — MIT

- 官方仓库：https://github.com/leidenglai/opencv-js-qrcode
- npm：https://www.npmjs.com/package/opencv-qr/v/0.7.1
- 包内文件：`src/OpencvQr.js`（来自 `dist/OpencvQr.js`）
- 上游依赖：OpenCV.js（Apache-2.0）+ opencv_contrib `wechat_qrcode` 模块（Apache-2.0）
- 用途：美化 / 艺术二维码识别（微信 WeChatQRCode 引擎）

`opencv-qr` 本身是 OpenCV.js + wechat_qrcode 的**预编译发行包**（由上游作者用 Emscripten 编译并发布到 npm），
本项目**直接使用其官方发行文件，未自行编译**。

**本项目所做的修改（1 处，规避 `unsafe-eval`）**

上游在生成带名字的函数包装器时使用 `new Function`（等价于 eval）：

```js
function ZA(A, I) {
    A = XA(A);
    return new Function("body", "return function " + A + '() {\n    "use strict";    return body.apply(this, arguments);\n};\n')(I);
}
```

本项目替换为等价的普通闭包实现，不再调用 `new Function`：

```js
function ZA(A, I) {
    A = XA(A);
    return (function (A, I) {
        var F = function () { return I.apply(this, arguments); };
        try { Object.defineProperty(F, "name", { value: A }); } catch (E) {}
        return F;
    })(A, I);
}
```

**原因**：OpenCV.js 的 Embind 绑定层在运行期需要动态生成胶水代码，因此本扩展把引擎放在
`content_security_policy.sandbox` 声明的沙箱 iframe 中运行（见 `src/sandbox.html`）。
上游实现里的 `new Function` 会在 AMO 静态扫描中触发 `unsafe-eval` 相关告警。
替换后**行为完全等价**（同样保留函数名），仅移除了对 `new Function` 的依赖。
除此之外未改动任何逻辑。

### 3. WeChatQRCode CNN 模型 — 官方原始文件，未修改

来自微信视觉团队官方仓库 https://github.com/WeChatCV/opencv_3rdparty/tree/wechat_qrcode
（`wechat_qrcode` 分支），用于 `wechat_qrcode` 模块的检测器与超分辨率模型。

| 包内文件 | 上游文件 | SHA256 |
|---|---|---|
| `src/models/detect.caffemodel` | `detect.caffemodel` | `cc49b8c9babaf45f3037610fe499df38c8819ebda29e90ca9f2e33270f6ef809` |
| `src/models/sr.caffemodel` | `sr.caffemodel` | `e5d36889d8e6ef2f1c1f515f807cec03979320ac81792cd8fb927c31fd658ae3` |

两个文件均与上游**逐字节一致**（可校验 SHA256）。
`detect.prototxt` / `sr.prototxt`（网络结构定义）以文本形式内嵌在 `src/OpencvQr.js` 中，同样来自上游。

## 关于沙箱 iframe 与 unsafe-eval

本扩展把 OpenCV.js 引擎放在 `manifest.json` 的 `content_security_policy.sandbox`
所声明的沙箱 iframe（`src/sandbox.html`）中运行。这是 OpenCV.js 的运行期要求：
其 Embind 绑定层需要 `new Function` 动态生成胶水代码，MV3 扩展页面的 CSP 禁止
`unsafe-eval` 且无法在 `extension_pages` 中放开。

沙箱页面**没有** `chrome.*` API 权限，也无法跨源 fetch 扩展资源，因此两个 caffemodel
由 `src/offscreen.js`（非沙箱、同源）预取后转成 `data:` URL 通过 `postMessage` 注入，
`OpencvQr` 内部 fetch 该 data URL 完成加载。所有 `postMessage` 的 targetOrigin 均为 `'*'`，
这是因为沙箱 iframe 的 origin 为 opaque（无法指定具体 origin），
且沙箱内不含任何用户数据处理逻辑——只做纯图像解码，输入为图片像素、输出为二维码文本。

## 构建说明

本项目**没有构建步骤**：`src/` 下的 JS/HTML/模型文件即最终产物，未使用 webpack / rollup / terser
等打包或压缩工具。发布时仅由 `tools/prepare-release.js` 执行以下处理：

1. 去除 `_locales/*/messages.json` 中扩展名的 ` dev` 后缀
2. 移除 `src/upload.html` 中的环境诊断区（`<!-- DIAG-BEGIN -->` ~ `<!-- DIAG-END -->`）
3. 从 Firefox 包中移除 Chromium 专属脚本 `src/offscreenChrome.js`
   （`chrome.offscreen` API 为 Chromium 专有，Firefox 未实现）

以上均为文本/文件层面的处理，不涉及代码编译或压缩，因此无需提交源码包。

## 提交方式

本版本由 GitHub Actions 自动构建并通过 AMO API 提交（`.github/workflows/release.yml`）。
仓库地址：https://github.com/hcllmsx/momoQRdecoder

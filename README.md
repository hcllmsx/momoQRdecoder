> [!TIP]
> - 本扩展最初名为 **QRdecoder**（原仓库：hcllmsx/qrdecoder ）
> 
> - 现更名为 **momoQRdecoder · 默默二维码解码器**，仓库链接也变更为 [hcllmsx/momoQRdecoder](https://github.com/hcllmsx/momoQRdecoder) 

# 默默二维码解码器 · momoQRdecoder

这是一个 Chrome / Edge / Firefox 浏览器二维码识别扩展

> [!IMPORTANT]
> **上架状态**：
>
> - 本扩展已上架 **Microsoft Edge 扩展商店**，可直接在商店搜索「默默二维码解码器」（或 MoMo QR Decoder）安装：[默默二维码解码器 - Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/phciegpefagfbgadpejnfjgkoncgmecl)。
>
> - 本扩展已上架 **Firefox 附加组件商店（AMO）**，可直接在商店搜索「默默二维码解码器」（或 momoQRdecoder）安装：[momoQRdecoder – Firefox Add-ons (AMO)](https://addons.mozilla.org/zh-CN/firefox/addon/momoqrdecoder/)。
> 
> - **Chrome 用户**：Chrome 商店暂未上架，请前往 [Releases](https://github.com/hcllmsx/momoQRdecoder/releases) 下载 zip 压缩包，按下方「使用」说明手动安装。
>

## 功能

- 一键截图识别当前网页二维码
- 在桌面网页右键菜单中通过扩展子菜单使用四种扫描与图片操作
- 延迟扫描和区域截图启动时，页面中央显示倒计时；延迟扫描适配悬停后才出现的二维码
- 手动框选任意区域识别
- 同屏多二维码分别识别，自动提示重复内容
- 结果一键复制，网址可直接新标签页打开
- 支持手动上传图片或直接读取剪贴板中的图片（桌面端）
- 双引擎识别：jsQR + 微信 WeChatQRCode，支持美化/艺术二维码

## 支持平台

| 平台 | 状态 | 说明 |
| --- | --- | --- |
| Chrome / Edge（桌面） | 支持 | 全部功能，已上架[Microsoft Edge 扩展商店](https://microsoftedge.microsoft.com/addons/detail/phciegpefagfbgadpejnfjgkoncgmecl) |
| Firefox（桌面，154+） | 支持 | 全部功能，已上架 [AMO 商店](https://addons.mozilla.org/zh-CN/firefox/addon/momoqrdecoder/) |
| Edge（Android） | 支持 | 「立即扫描」「上传图片」；延迟扫描、区域截图与读取剪贴板在移动端自动隐藏 |
| Firefox（Android） | 不支持 | 尚未适配与验证 |
| iOS（Edge / Chrome / Safari） | 不支持 | iOS 版 Edge、Chrome 不提供扩展机制；Safari 支持 Web Extension，但本项目未提供 Safari 版本 |

## 使用

1. 安装后点击浏览器工具栏图标
2. 选择「立即扫描」「延迟扫描(3秒)」或「区域截图」；也可在桌面网页空白处右键，展开「默默二维码解码器」子菜单，使用「立即扫描」「延迟扫描」「区域截图」「手动上传」四个入口
3. 结果展示在弹窗或网页右上角悬浮窗，支持复制、新标签页打开

### 手动上传与读取剪贴板

桌面端「手动上传」会打开上传页（Edge / Chrome 唤出扩展面板并自动展开上传区，Firefox 用独立小窗口），提供两个按钮：

- **读取剪贴板**（左）：直接识别剪贴板中的图片
- **上传文件**（右）：从本地选择图片识别

### 手机端（Edge Android）

手机端打开扩展后界面会自动精简为两个入口：

1. 「立即扫描」：截取当前页面识别二维码
2. 「上传图片」：打开独立上传页，从相册选择图片识别

延迟扫描和区域截图依赖鼠标操作，手机端会隐藏这两个入口；手机端不提供剪贴板读取 API，「读取剪贴板」按钮同样不显示。

## 开发者说明：版本号与发布

版本号**唯一来源**是仓库根目录的 `VERSION` 文件（格式：`x.y.z` 或 `x.y.z.w`，如 `1.2.0`）。`manifest.json`（Chromium / Edge）与 `firefox/manifest.json`（Firefox）共用同一个版本号。

> [!NOTE]
> **开发版与商店版区分**：本地源码中扩展名带 ` dev` 后缀（如「默默二维码解码器 dev」），便于与商店版区分；发布打包时会**自动去掉** ` dev` 后缀，商店包名仍是「默默二维码解码器」。
>
> 所有「发布前处理」规则（去 ` dev` 后缀、移除上传页的环境诊断区等）集中在 **`tools/prepare-release.js`**，打包前由 `.github/workflows/release.yml` 统一调用；**新增或修改规则只需改这一个文件**。

### 发版流程

1. 更新 `VERSION`，并把两份 `manifest.json` 的 `version` 字段改为同一版本号
2. 在 `CHANGELOG.md` 中补充 `## v<版本>` 小节
3. 打 tag 并推送：`git tag v<版本>` → `git push origin v<版本>`
4. GitHub Actions 自动校验版本、打包、创建 Release（附 Chromium zip 及 SHA256），并按配置上传 Edge 商店、提交 Firefox 包到 AMO 审核队列

> Tag 与 `VERSION` 不一致时工作流会直接失败。Release 页面的「更新日志」由工作流从 `CHANGELOG.md` 中对应 `## v<版本>` 的小节自动截取，发版前记得先补好该版本的条目。

**Release 附件只有 Chromium zip**：Firefox 包由工作流直接提交到 AMO 审核，不作为附件发布
（未签名的包正式版 Firefox 无法安装）。

### 仓库 Secrets

| Secret | 用途 | 未配置时 |
| --- | --- | --- |
| `EDGE_CLIENT_ID` / `EDGE_API_KEY` / `EDGE_PRODUCT_ID` | Edge 扩展商店发布 | 跳过 Edge 上传 |
| `AMO_JWT_ISSUER` / `AMO_JWT_SECRET` | AMO 自动提交（[管理 API 密钥](https://addons.mozilla.org/developers/addon/api/key/)） | 跳过 AMO 提交，Firefox 包仅构建不上传 |

> [!IMPORTANT]
> **AMO 的版本号是一次性的**：上传过就不能再用，删除或禁用也不释放。
> 审核被拒需要改代码时，**不能删 tag 重打同名 tag** —— 必须把 `VERSION` 改成更大的版本号再打新 tag。

## 常见问题

- **美化二维码识别失败？** 微信引擎首次加载约 5MB WASM 与模型，稍慢属正常；浏览器低于 Chrome 109 时自动降级为仅 jsQR。Firefox 需 **154 及以上**。
- **「读取剪贴板」按钮没出现？** 该按钮位于上传页「上传文件」左侧，按 `navigator.clipboard.read()` 是否可用决定是否显示；手机端不提供该 API 所以不显示，桌面 Edge / Chrome / Firefox 均正常显示。
- **点「读取剪贴板」后弹出浏览器自带的「粘贴」按钮？** 这是旧版本扩展的行为（未声明 `clipboardRead` 权限），请更新到最新版。
- **悬浮二维码扫不到？** 使用「延迟扫描」，确保倒计时内二维码已完全显示。

## 第三方库与来源

`src/` 下的识别引擎均为第三方开源库的**官方发行文件**（npm registry / 官方 GitHub 仓库），本项目未自行编译。
其中两个 JS 文件在官方发行文件基础上做了极小的运行时补丁（原因见下），模型文件与官方逐字节一致。

| 包内文件 | 来源 | 版本 | 许可 |
| --- | --- | --- | --- |
| `src/jsQR.js` | [jsQR](https://github.com/cozmo/jsQR) `dist/jsQR.js` | 1.4.0 | Apache-2.0 |
| `src/OpencvQr.js` | [opencv-qr](https://github.com/leidenglai/opencv-js-qrcode) `dist/OpencvQr.js` | 0.7.1 | MIT |
| `src/models/detect.caffemodel` | [WeChatCV/opencv_3rdparty](https://github.com/WeChatCV/opencv_3rdparty/tree/wechat_qrcode) | wechat_qrcode 分支 | — |
| `src/models/sr.caffemodel` | 同上 | wechat_qrcode 分支 | — |

`opencv-qr` 是 [OpenCV.js](https://opencv.org/)（Apache-2.0）+ opencv_contrib
[`wechat_qrcode`](https://github.com/opencv/opencv_contrib/tree/4.x/modules/wechat_qrcode) 模块（Apache-2.0）
的预编译发行包，其上游 OpenCV 版本由该包作者决定，本项目未重新编译。

### 本项目对第三方库的修改

| 文件 | 修改 | 原因 |
| --- | --- | --- |
| `src/jsQR.js` | `computeDimension()` 中 `moduleSize < 1` 由抛异常改为返回 `null`，调用点增加判空 | 全图 + 滑窗扫描时误判定位图案很常见，官方实现会抛异常，而 Firefox 调试器会在捕获异常时暂停 background task |
| `src/OpencvQr.js` | 函数名包装器由 `new Function` 改为普通闭包 + `Object.defineProperty` | 规避 AMO 静态扫描的 `unsafe-eval` 告警，行为等价 |

### 模型文件校验值（SHA256）

```
cc49b8c9babaf45f3037610fe499df38c8819ebda29e90ca9f2e33270f6ef809  detect.caffemodel
e5d36889d8e6ef2f1c1f515f807cec03979320ac81792cd8fb927c31fd658ae3  sr.caffemodel
```

`detect.prototxt` / `sr.prototxt`（网络结构定义）以文本形式内嵌在 `src/OpencvQr.js` 中，同样来自上游。

> [!NOTE]
> 完整的第三方库披露与构建说明见 [`tools/amo-reviewer-notes.md`](tools/amo-reviewer-notes.md)。
> 该文件会在自动提交 AMO 时作为「审核员备注」（`approval_notes`）传入，**AMO 上限 3000 字符**，
> 超限会在创建版本时返回 HTTP 400（脚本已内置校验，会提前拦截）。
> **改动 `src/` 下第三方库文件或升级库版本后，必须同步更新该文件**——AMO 要求第三方库链接指向固定 tag 的原始文件，
> 溯源信息对不上会被要求补交材料。

## 许可证

本项目以 [GNU General Public License v3.0](LICENSE) 发布（GPL-3.0）。您可以自由使用、修改和分发本项目，但任何基于本项目的衍生作品也**必须**以 GPL-3.0 许可开源，并保留上述版权声明。

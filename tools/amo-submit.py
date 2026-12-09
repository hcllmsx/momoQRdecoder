#!/usr/bin/env python3
"""
向 Mozilla AMO（addons.mozilla.org）提交 Firefox 扩展新版本。

背景
----
Firefox 正式版 / Beta 只接受 Mozilla 签名的扩展，签名统一由 AMO 完成，
无论扩展是上架 AMO 还是自行分发。所以「让 GitHub Release 里的包能直接装」
必须先经过 AMO，而 listed 通道的签名要等人工审核通过后才产出。

本脚本负责把构建好的 zip 提交进 AMO 的审核队列（listed 通道），
提交完就返回，不等待审核结果（人工审核可能需要数天）。

用法
----
    python3 tools/amo-submit.py --zip dist/momoQRdecoder-firefox-v26.12.9.zip
    python3 tools/amo-submit.py --zip <包> --notes-file tools/amo-reviewer-notes.md
    python3 tools/amo-submit.py --zip <包> --source <源码包> --notes "给审核员的说明"

环境变量（必填）
----------------
    AMO_JWT_ISSUER   AMO「管理 API 密钥」页生成的 JWT issuer，形如 user:12345678:987
    AMO_JWT_SECRET   同页生成的 JWT secret（64 位十六进制，只显示一次）

凭据只能放在仓库 Secrets 或本机环境变量里，绝不要提交进仓库。
前置条件：AMO 账号已开启两步验证并接受 Firefox Add-on Distribution Agreement，
否则 API 密钥页面是锁住的。

流程
----
1. 从 zip 内读出 manifest.json，取 add-on ID 与版本号（不硬编码，避免与实际包不一致）
2. 查询 AMO 上该 add-on 是否已有同版本号，有则跳过（AMO 版本号一次性，不可复用）
3. 上传 zip（channel=listed）拿到 upload uuid
4. 轮询上传状态，等校验器处理完成
5. 用 upload uuid 创建新版本，进入审核队列

退出码
------
    0  已提交，或该版本号在 AMO 上已存在（视为成功跳过，便于工作流重跑）
    1  失败（凭据缺失 / 校验不通过 / 接口报错等）
"""

import argparse
import base64
import hashlib
import hmac
import json
import os
import secrets
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

API_BASE = "https://addons.mozilla.org/api/v5"
CHANNEL = "listed"
POLL_INTERVAL = 5      # 秒
POLL_MAX = 120         # 约 10 分钟
REQUEST_TIMEOUT = 180  # 单次请求超时（包有 5MB+）
NOTES_MAX = 3000       # AMO 对 approval_notes 的字符数硬上限


# ---------- JWT 认证 ----------
# AMO 要求每个请求带一个 HS256 签名的 JWT，exp 最多比 iat 晚 5 分钟。
# 这里每次请求都重新生成一个，避免轮询时间超过有效期。
def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def make_jwt(issuer: str, secret: str) -> str:
    iat = int(time.time()) - 30  # 往回拨 30 秒，容忍 runner 时钟略微超前
    header = b64url(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload = b64url(json.dumps({
        "iss": issuer,
        "jti": secrets.token_hex(16),
        "iat": iat,
        "exp": iat + 300,
    }, separators=(",", ":")).encode())
    signing_input = f"{header}.{payload}".encode()
    signature = b64url(hmac.new(secret.encode(), signing_input, hashlib.sha256).digest())
    return f"{header}.{payload}.{signature}"


# ---------- HTTP ----------
def build_multipart(boundary: str, fields: dict, files: dict) -> bytes:
    out = bytearray()
    for key, value in fields.items():
        out += f"--{boundary}\r\n".encode()
        out += f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode()
        out += str(value).encode() + b"\r\n"
    for key, path in files.items():
        with open(path, "rb") as f:
            content = f.read()
        filename = os.path.basename(path)
        out += f"--{boundary}\r\n".encode()
        out += f'Content-Disposition: form-data; name="{key}"; filename="{filename}"\r\n'.encode()
        out += b"Content-Type: application/zip\r\n\r\n"
        out += content + b"\r\n"
    out += f"--{boundary}--\r\n".encode()
    return bytes(out)


def api_call(method, path, creds, *, json_body=None, fields=None, files=None):
    """发起一次 AMO API 请求，返回 (HTTP 状态码, 解析后的响应体)。"""
    issuer, secret = creds
    url = path if path.startswith("http") else API_BASE + path
    headers = {
        "Authorization": "JWT " + make_jwt(issuer, secret),
        "Accept": "application/json",
    }
    body = None
    if files is not None:
        boundary = "----amo" + secrets.token_hex(16)
        body = build_multipart(boundary, fields or {}, files)
        headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
    elif json_body is not None:
        body = json.dumps(json_body).encode("utf-8")
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw.strip() else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(raw)
        except json.JSONDecodeError:
            return e.code, {"detail": raw}


def describe(data) -> str:
    """把 AMO 的错误响应压成一行可读文本。"""
    if isinstance(data, dict):
        if "detail" in data:
            return str(data["detail"])
        return json.dumps(data, ensure_ascii=False)[:500]
    return str(data)[:500]


def print_validation(validation):
    if not isinstance(validation, dict):
        return
    for msg in validation.get("messages", []) or []:
        kind = msg.get("type", "info")
        code = msg.get("code", "")
        text = msg.get("message", "")
        print(f"    [{kind}] {text}" + (f" ({code})" if code else ""))


# ---------- 从包内读取元数据 ----------
def read_manifest_from_zip(zip_path):
    """读取包内 manifest.json，返回 (add-on ID, 版本号)。"""
    with zipfile.ZipFile(zip_path) as zf:
        names = zf.namelist()
        if "manifest.json" not in names:
            sys.exit(f"[错误] {zip_path} 的根目录没有 manifest.json，AMO 会拒绝上传。")
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))

    gecko = (manifest.get("browser_specific_settings") or {}).get("gecko") or {}
    addon_id = gecko.get("id")
    version = manifest.get("version")
    if not addon_id:
        sys.exit("[错误] manifest.json 缺少 browser_specific_settings.gecko.id，AMO 无法关联到已有扩展。")
    if not version:
        sys.exit("[错误] manifest.json 缺少 version。")
    return addon_id, version


# ---------- 主流程 ----------
def main():
    parser = argparse.ArgumentParser(description="提交 Firefox 扩展新版本到 AMO（listed 通道）")
    parser.add_argument("--zip", required=True, help="待提交的扩展包（manifest.json 需在包根）")
    parser.add_argument("--source", help="可选：源码包路径（构建产物经过打包/压缩时 AMO 会要求）")
    notes_group = parser.add_mutually_exclusive_group()
    notes_group.add_argument("--notes", default="", help="可选：给 Mozilla 审核员的说明（approval_notes）")
    notes_group.add_argument(
        "--notes-file",
        help="可选：从文件读取给审核员的说明（推荐，内容较长时用 tools/amo-reviewer-notes.md）",
    )
    args = parser.parse_args()

    notes = args.notes
    if args.notes_file:
        if not os.path.isfile(args.notes_file):
            sys.exit(f"[错误] 找不到审核员说明文件: {args.notes_file}")
        with open(args.notes_file, encoding="utf-8") as f:
            notes = f.read().strip()
        if not notes:
            sys.exit(f"[错误] 审核员说明文件为空: {args.notes_file}")
        print(f"审核员说明 : {args.notes_file}（{len(notes)} 字符）")

    # AMO 对 approval_notes 有 3000 字符硬上限，超限会在「创建版本」时返回 HTTP 400。
    # 提前拦住，避免白等一轮上传 + 校验（上传本身已成功，版本号尚未占用，可直接重跑）。
    if len(notes) > NOTES_MAX:
        sys.exit(
            f"[错误] 审核员说明 {len(notes)} 字符，超过 AMO 上限 {NOTES_MAX} 字符"
            f"（超出 {len(notes) - NOTES_MAX}）。请精简 tools/amo-reviewer-notes.md 后重跑。"
        )

    issuer = os.environ.get("AMO_JWT_ISSUER", "").strip()
    secret = os.environ.get("AMO_JWT_SECRET", "").strip()
    if not issuer or not secret:
        sys.exit("[错误] 缺少环境变量 AMO_JWT_ISSUER / AMO_JWT_SECRET。")
    creds = (issuer, secret)

    if not os.path.isfile(args.zip):
        sys.exit(f"[错误] 找不到待提交的文件: {args.zip}")
    if args.source and not os.path.isfile(args.source):
        sys.exit(f"[错误] 找不到源码包: {args.source}")

    addon_id, version = read_manifest_from_zip(args.zip)
    print(f"add-on ID : {addon_id}")
    print(f"版本号     : {version}")
    print(f"通道       : {CHANNEL}")
    print(f"包         : {args.zip}（{os.path.getsize(args.zip)} 字节）")

    encoded_id = urllib.parse.quote(addon_id, safe="@.")

    # 1) 查重：AMO 的版本号是一次性的，上传过就不能再用（删掉也不释放）。
    #    重跑工作流时这里直接跳过，而不是让上传步骤报错。
    status, data = api_call(
        "GET",
        f"/addons/addon/{encoded_id}/versions/?filter=all_with_unlisted&page_size=50",
        creds,
    )
    if status == 200:
        existing = {v.get("version") for v in data.get("results", []) or []}
        if version in existing:
            print(f"[跳过] AMO 上已存在 v{version}，无需重复提交。")
            return 0
    else:
        print(f"[提示] 查询已有版本失败（HTTP {status}），继续尝试上传：{describe(data)}")

    # 2) 上传
    print("上传到 AMO ...")
    status, data = api_call(
        "POST",
        "/addons/upload/",
        creds,
        fields={"channel": CHANNEL},
        files={"upload": args.zip},
    )
    if status not in (200, 201):
        sys.exit(f"[错误] 上传失败（HTTP {status}）：{describe(data)}")
    upload_uuid = data.get("uuid")
    if not upload_uuid:
        sys.exit(f"[错误] 上传响应里没有 uuid：{describe(data)}")
    print(f"上传成功，upload uuid = {upload_uuid}")

    # 3) 轮询校验结果
    print("等待 AMO 校验 ...")
    detail = None
    for i in range(1, POLL_MAX + 1):
        status, data = api_call("GET", f"/addons/upload/{upload_uuid}/", creds)
        if status != 200:
            sys.exit(f"[错误] 查询上传状态失败（HTTP {status}）：{describe(data)}")
        if data.get("processed"):
            detail = data
            print(f"校验完成（第 {i} 次轮询）")
            break
        print(f"  校验中 ... #{i}")
        time.sleep(POLL_INTERVAL)
    else:
        sys.exit("[错误] 等待 AMO 校验超时（约 10 分钟），请到开发者中心查看。")

    validation = detail.get("validation") or {}
    print(f"校验结果：errors={validation.get('errors')} warnings={validation.get('warnings')}")
    print_validation(validation)
    if not detail.get("valid"):
        sys.exit("[错误] AMO 校验未通过，已中止提交。")
    if detail.get("version") and detail["version"] != version:
        sys.exit(f"[错误] 校验返回的版本号 {detail['version']} 与预期 {version} 不一致。")

    # 4) 创建版本 -> 进入审核队列
    print("提交为新版本 ...")
    if args.source:
        # 带源码时必须走 multipart（JSON 里 source 只能是 null）
        fields = {"upload": upload_uuid}
        if notes:
            fields["approval_notes"] = notes
        status, data = api_call(
            "POST",
            f"/addons/addon/{encoded_id}/versions/",
            creds,
            fields=fields,
            files={"source": args.source},
        )
    else:
        payload = {"upload": upload_uuid}
        if notes:
            payload["approval_notes"] = notes
        status, data = api_call("POST", f"/addons/addon/{encoded_id}/versions/", creds, json_body=payload)

    if status not in (200, 201):
        text = describe(data)
        # 版本号撞车属于可预期情况（并发提交 / 手动上传过），按跳过处理
        if status == 400 and "version" in text.lower():
            print(f"[跳过] AMO 拒绝该版本号（可能已存在）：{text}")
            return 0
        sys.exit(f"[错误] 创建版本失败（HTTP {status}）：{text}")

    file_info = data.get("file") or {}
    print(f"已提交 v{data.get('version', version)}，文件状态：{file_info.get('status', '未知')}")
    print("接下来由 Mozilla 人工审核，审核通过后自动签名并上架。")
    print(f"开发者中心：https://addons.mozilla.org/developers/addon/{encoded_id}/versions")
    return 0


if __name__ == "__main__":
    sys.exit(main())

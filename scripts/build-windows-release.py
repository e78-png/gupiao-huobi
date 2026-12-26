#!/usr/bin/env python3
"""建置 Windows x64 自包含發布包（PyInstaller onedir ＋ 一鍵啟動視窗）。

用法（在專案根目錄執行）：
    .venv\\Scripts\\python.exe scripts\\build-windows-release.py

產物：
    release\\gupiao-huobi-windows-x64-<build>.zip
    release\\gupiao-huobi-windows-x64-<build>.zip.sha256.txt
    release-build\\package\\gupiao-huobi-windows-x64\\   （未壓縮的發布資料夾）

流程：建置前端 → PyInstaller 打包後端與前端 → 組合啟動器、使用說明、LICENSE →
壓縮。發布產物不進版控（見 .gitignore）。
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import os
import shutil
import subprocess
import sys
import zipfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND_DIR = ROOT / "frontend"
BUILD_DIR = ROOT / "release-build"
RELEASE_DIR = ROOT / "release"
PACKAGE_NAME = "gupiao-huobi-windows-x64"
APP_NAME = "gupiao"
GUIDE_TEMPLATE = ROOT / "packaging" / "windows" / "使用說明.txt"


def run_capture(args: list[str], cwd: Path | None = None) -> str | None:
    try:
        result = subprocess.run(
            args,
            cwd=str(cwd) if cwd else None,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError:
        return None
    if result.returncode != 0:
        return None
    return result.stdout.strip()


def build_label() -> tuple[str, str, bool]:
    """回傳（版本標籤、git describe、是否含未提交變更）。"""
    now = datetime.now()
    short_hash = run_capture(["git", "rev-parse", "--short", "HEAD"]) or "nogit"
    describe = run_capture(["git", "describe", "--tags", "--always", "--dirty"]) or short_hash
    status = run_capture(["git", "status", "--porcelain"])
    dirty = bool(status)
    label = f"build-{now:%Y%m%d}-{short_hash}" + ("-dirty" if dirty else "")
    return label, describe, dirty


def write_text_crlf(path: Path, text: str, bom: bool = False) -> None:
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").replace("\n", "\r\n")
    raw = normalized.encode("utf-8")
    if bom:
        raw = b"\xef\xbb\xbf" + raw
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(raw)


def build_frontend() -> None:
    npm = shutil.which("npm") or shutil.which("npm.cmd")
    if not npm:
        raise SystemExit("找不到 npm；請先安裝 Node.js 20.19+ 或 22.12+，或加上 --skip-frontend 使用既有 frontend/dist。")
    env = os.environ.copy()
    tag = run_capture(["git", "describe", "--tags", "--abbrev=0"])
    if tag:
        env["VITE_APP_VERSION"] = tag
    print("[1/4] 建置前端（npm run build）…", flush=True)
    result = subprocess.run([npm, "run", "build"], cwd=str(FRONTEND_DIR), env=env, check=False)
    if result.returncode != 0:
        raise SystemExit(f"前端建置失敗（exit code {result.returncode}）。")
    if not (FRONTEND_DIR / "dist" / "index.html").is_file():
        raise SystemExit("前端建置後找不到 frontend/dist/index.html。")


def build_backend() -> Path:
    if importlib.util.find_spec("PyInstaller") is None:
        raise SystemExit(
            "目前 Python 環境沒有 PyInstaller。請先執行：\n"
            "  .venv\\Scripts\\python.exe -m pip install -r backend\\requirements-build.txt"
        )
    dist_dir = BUILD_DIR / "pyinstaller-dist"
    work_dir = BUILD_DIR / "pyinstaller-work"
    spec_dir = BUILD_DIR / "spec"
    log_path = BUILD_DIR / "pyinstaller.log"
    for path in (dist_dir, work_dir, spec_dir):
        if path.exists():
            shutil.rmtree(path)
    BUILD_DIR.mkdir(parents=True, exist_ok=True)

    def add_data(source: Path, target: str) -> str:
        # --specpath 會讓相對路徑以 spec 所在資料夾為基準，所以一律給絕對路徑。
        return f"{source.resolve()}{os.pathsep}{target}"

    command = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--noupx",
        "--onedir",
        "--console",
        "--name",
        APP_NAME,
        "--specpath",
        str(spec_dir),
        "--distpath",
        str(dist_dir),
        "--workpath",
        str(work_dir),
        "--paths",
        str(ROOT / "backend"),
        "--add-data",
        add_data(ROOT / "backend" / "config", "backend/config"),
        "--add-data",
        add_data(ROOT / "backend" / "app" / "data", "app/data"),
        "--add-data",
        add_data(ROOT / "frontend" / "dist", "frontend/dist"),
        "--collect-submodules",
        "uvicorn",
        "--collect-submodules",
        "apscheduler",
        "--collect-all",
        "yfinance",
        "--collect-all",
        "curl_cffi",
        "--collect-all",
        "ta",
        # 只收 MCP server 需要的模組；mcp.cli 依賴選用的 typer，不能整包 collect-all。
        "--collect-submodules",
        "mcp.server",
        "--collect-submodules",
        "mcp.shared",
        "--collect-submodules",
        "mcp.types",
        "--collect-submodules",
        "mcp.os",
        "--collect-submodules",
        "mcp_types",
        "--collect-submodules",
        "app",
        "--exclude-module",
        "tkinter",
        str(ROOT / "backend" / "server_entry.py"),
    ]
    print("[2/4] 以 PyInstaller 打包後端與前端（--noupx，第一次約 1～2 分鐘）…", flush=True)
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    with log_path.open("w", encoding="utf-8", errors="replace") as log_file:
        process = subprocess.Popen(
            command,
            cwd=str(ROOT),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        assert process.stdout is not None
        for line in process.stdout:
            log_file.write(line)
            log_file.flush()
        code = process.wait()
    if code != 0:
        tail = "\n".join(log_path.read_text(encoding="utf-8", errors="replace").splitlines()[-25:])
        raise SystemExit(f"PyInstaller 建置失敗（exit code {code}），完整日誌：{log_path}\n{tail}")
    exe_dir = dist_dir / APP_NAME
    if not (exe_dir / f"{APP_NAME}.exe").is_file() or not (exe_dir / "_internal").is_dir():
        raise SystemExit(f"PyInstaller 輸出不符合預期：{exe_dir}")
    return exe_dir


def assemble_package(exe_dir: Path, label: str, describe: str, dirty: bool) -> Path:
    print("[3/4] 組合發布資料夾…", flush=True)
    package_root = BUILD_DIR / "package"
    if package_root.exists():
        shutil.rmtree(package_root)
    package = package_root / PACKAGE_NAME
    package.mkdir(parents=True, exist_ok=True)

    shutil.copy2(ROOT / "啟動股鰾.bat", package / "啟動股鰾.bat")
    write_text_crlf(package / "啟動股鰾.bat", (package / "啟動股鰾.bat").read_text(encoding="utf-8"), bom=False)

    launcher_dir = package / "scripts"
    launcher_dir.mkdir(parents=True, exist_ok=True)
    launcher_target = launcher_dir / "windows_launcher.ps1"
    shutil.copy2(ROOT / "scripts" / "windows_launcher.ps1", launcher_target)
    write_text_crlf(launcher_target, launcher_target.read_text(encoding="utf-8-sig"), bom=True)

    cli_target = launcher_dir / "cli.bat"
    shutil.copy2(ROOT / "packaging" / "windows" / "cli.bat", cli_target)
    write_text_crlf(cli_target, cli_target.read_text(encoding="utf-8"), bom=False)

    shutil.copytree(exe_dir, package / "server")

    shutil.copy2(ROOT / "packaging" / "windows" / "mcp-config.example.json", package / "mcp-config.example.json")

    shutil.copy2(ROOT / "LICENSE", package / "LICENSE")
    write_text_crlf(package / "使用說明.txt", GUIDE_TEMPLATE.read_text(encoding="utf-8"), bom=True)

    built_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    write_text_crlf(package / "version.txt", label + "\n", bom=False)
    info_lines = [
        "股鰾貨幣 Windows 自包含版",
        "==========================",
        f"版本標籤：{label}",
        f"Git 描述：{describe}",
        f"建置時間：{built_at}",
        "平台：Windows 10/11 x64",
        "模式：PyInstaller onedir（自包含 Python 執行環境、前端 dist、CLI 與 MCP stdio）",
        f"未提交變更：{'是（本機測試建置）' if dirty else '否'}",
        "",
        "包含功能：",
        "・網頁服務與前端介面：雙擊「啟動股鰾.bat」",
        "・命令列 CLI：scripts\\cli.bat（例如 scripts\\cli.bat health）",
        "・MCP stdio server：server\\gupiao.exe mcp（設定範例見 mcp-config.example.json）",
        "詳細說明請見「使用說明.txt」。",
        "輔助判讀・非投資建議；本專案不做自動下單。",
    ]
    write_text_crlf(package / "版本資訊.txt", "\n".join(info_lines) + "\n", bom=True)
    return package


def zip_package(package: Path, label: str) -> tuple[Path, str]:
    print("[4/4] 壓縮發布包並計算校驗碼…", flush=True)
    RELEASE_DIR.mkdir(parents=True, exist_ok=True)
    zip_path = RELEASE_DIR / f"{PACKAGE_NAME}-{label}.zip"
    if zip_path.exists():
        zip_path.unlink()
    files = sorted(path for path in package.rglob("*") if path.is_file())
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for file_path in files:
            arcname = Path(PACKAGE_NAME) / file_path.relative_to(package)
            archive.write(file_path, arcname.as_posix())
    digest = hashlib.sha256()
    with zip_path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    sha = digest.hexdigest()
    checksum_path = RELEASE_DIR / f"{zip_path.name}.sha256.txt"
    checksum_path.write_text(f"{sha}  {zip_path.name}\n", encoding="utf-8")
    print(f"檔案數：{len(files)}")
    print(f"SHA-256：{sha}")
    return zip_path, str(checksum_path)


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    parser = argparse.ArgumentParser(description="建置 Windows x64 自包含發布包")
    parser.add_argument("--skip-frontend", action="store_true", help="跳過 npm run build，直接使用既有 frontend/dist")
    parser.add_argument("--skip-pyinstaller", action="store_true", help="跳過 PyInstaller，重用 release-build/pyinstaller-dist")
    args = parser.parse_args()

    label, describe, dirty = build_label()
    print(f"建置標籤：{label}（git describe: {describe}）", flush=True)

    if not args.skip_frontend:
        build_frontend()
    elif not (FRONTEND_DIR / "dist" / "index.html").is_file():
        raise SystemExit("--skip-frontend 需要先有 frontend/dist/index.html。")

    if args.skip_pyinstaller:
        exe_dir = BUILD_DIR / "pyinstaller-dist" / APP_NAME
        if not (exe_dir / f"{APP_NAME}.exe").is_file():
            raise SystemExit(f"--skip-pyinstaller 找不到既有輸出：{exe_dir}")
    else:
        exe_dir = build_backend()

    package = assemble_package(exe_dir, label, describe, dirty)
    zip_path, checksum_path = zip_package(package, label)
    size_mb = zip_path.stat().st_size / (1024 * 1024)
    print("")
    print("完成。")
    print(f"  發布資料夾：{package}")
    print(f"  ZIP：{zip_path}（{size_mb:.1f} MB）")
    print(f"  校驗碼：{checksum_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Sync Maasea/sgmodule YouTube.Enhance into this repo with log output removed.

Downloads the upstream sgmodule + JS, replaces console.log( with a no-op,
rewrites script-paths to this repo, and writes:
  YouTubeEnhance.sgmodule / YouTubeEnhance.response.js / YouTubeEnhance.request.js
Exits non-zero (writing nothing) if upstream looks unexpected.
"""
import hashlib
import pathlib
import re
import sys
import urllib.request

BASE = "https://raw.githubusercontent.com/Maasea/sgmodule/master"
FILES = {
    "sgmodule": f"{BASE}/YouTube.Enhance.sgmodule",
    "response": f"{BASE}/Script/Youtube/youtube.response.js",
    "request": f"{BASE}/Script/Youtube/youtube.request.js",
}
HEADER = ("// Based on Maasea/sgmodule Script/Youtube, log output removed.\n"
          "const __nolog = () => {};\n")
ROOT = pathlib.Path(__file__).resolve().parents[2]


def fetch(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "sules-sync"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read().decode("utf-8")


def main() -> int:
    sg = fetch(FILES["sgmodule"])
    js = {}
    for key in ("response", "request"):
        text = fetch(FILES[key])
        if len(text) < 10000 or "youtube" not in text.lower():
            print(f"upstream {key}.js looks unexpected ({len(text)} bytes)",
                  file=sys.stderr)
            return 1
        js[key] = HEADER + text.replace("console.log(", "__nolog(")
        if "console." in js[key]:
            print(f"{key}.js still contains console. after transform",
                  file=sys.stderr)
            return 1

    if "youtube.response" not in sg or "youtube.request" not in sg \
            or "youtubei.googleapis.com" not in sg:
        print("upstream sgmodule looks unexpected", file=sys.stderr)
        return 1

    version = hashlib.sha256(
        (js["response"] + js["request"]).encode()).hexdigest()[:8]
    sg = re.sub(r"#!name=.*", "#!name=Youtube (Music) Enhance 无日志版", sg)
    sg = re.sub(r"#!desc=.*",
                "#!desc=适用于 Youtube & Youtube Music。"
                "基于 Maasea/sgmodule YouTube.Enhance，脚本已去掉日志输出。", sg)
    sg = sg.replace("开启调试模式用于输出更多日志",
                    "启用调试模式在无日志版中不输出日志")
    sg = sg.replace(
        "https://raw.githubusercontent.com/Maasea/sgmodule/master"
        "/Script/Youtube/youtube.response.js",
        "https://raw.githubusercontent.com/ggjff/sules/main"
        f"/YouTubeEnhance.response.js?v={version}")
    sg = sg.replace(
        "https://raw.githubusercontent.com/Maasea/sgmodule/master"
        "/Script/Youtube/youtube.request.js",
        "https://raw.githubusercontent.com/ggjff/sules/main"
        f"/YouTubeEnhance.request.js?v={version}")
    # Surge 脚本定义必须单行：合并上游的折行（name = \n type=...）
    sg = re.sub(r"(youtube\.[\w.]+ =)\s*\n\s*(type=)", r"\1 \2", sg)
    if "Maasea/sgmodule/master/Script" in sg:
        print("script-path rewrite incomplete", file=sys.stderr)
        return 1

    (ROOT / "YouTubeEnhance.sgmodule").write_text(sg)
    (ROOT / "YouTubeEnhance.response.js").write_text(js["response"])
    (ROOT / "YouTubeEnhance.request.js").write_text(js["request"])
    print(f"synced, version {version}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

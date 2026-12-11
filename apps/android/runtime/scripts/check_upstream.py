#!/usr/bin/env python3
"""Report pins in upstream.env that upstream has moved past.

Reads the latest release of each component from upstream (for Node.js, the latest release of the
pinned major line). Prints a Markdown table (for the job summary) and exits 1 when something is
outdated.

    python3 -I scripts/check_upstream.py        # GITHUB_TOKEN, when set, raises the API rate limit
"""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.request
from pathlib import Path

RUNTIME = Path(__file__).resolve().parent.parent

# component -> (GitHub repo, "release" or "tag", regex turning the name into a version).
# openab is not listed: it is built from this repository's apps/runtime/openab. OPENAB_RUST is the
# toolchain openab is built with.
GITHUB = {
    "OPENAB_RUST": ("rust-lang/rust", "release", r"^(\d+\.\d+\.\d+)$"),
    "RIPGREP": ("BurntSushi/ripgrep", "release", r"^(\d+\.\d+\.\d+)$"),
    "JQ": ("jqlang/jq", "release", r"^jq-(\d+\.\d+\.\d+)$"),
    "ZLIB": ("madler/zlib", "release", r"^v(\d+(?:\.\d+)+)$"),
    "OPENSSL": ("openssl/openssl", "release", r"^openssl-(\d+\.\d+\.\d+)$"),
    "NGHTTP2": ("nghttp2/nghttp2", "release", r"^v(\d+\.\d+\.\d+)$"),
    "LIBSSH2": ("libssh2/libssh2", "release", r"^libssh2-(\d+\.\d+\.\d+)$"),
    "CURL": ("curl/curl", "release", r"^curl-(\d+)_(\d+)_(\d+)$"),
    # The pinned LTS line only (4.1.x): newer non-LTS lines are not followed.
    "MBEDTLS": ("Mbed-TLS/mbedtls", "release", r"^mbedtls-(4\.1\.\d+)$"),
    "EXPAT": ("libexpat/libexpat", "release", r"^R_(\d+)_(\d+)_(\d+)$"),
    "GIT": ("git/git", "tag", r"^v(\d+\.\d+\.\d+)$"),
}


def latest_busybox() -> str:
    names = re.findall(r"busybox-(\d+\.\d+\.\d+)\.tar\.bz2\b", get("https://busybox.net/downloads/").decode())
    return max(names, key=key) if names else "?"


def env() -> dict[str, str]:
    values = {}
    for line in (RUNTIME / "upstream.env").read_text().splitlines():
        if "=" in line and not line.startswith(("#", " ")):
            key, value = line.split("=", 1)
            values[key] = value.split("#", 1)[0].strip().strip('"')
    return values


def get(url: str) -> bytes:
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "nuphos-android-runtime-check"}
    token = os.environ.get("GITHUB_TOKEN")
    if token and url.startswith("https://api.github.com/"):
        headers["Authorization"] = f"Bearer {token}"
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60) as response:
        return response.read()


def key(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in re.findall(r"\d+", version))


def latest_github(repo: str, kind: str, pattern: str) -> str:
    if kind == "release":
        names = [r["tag_name"] for r in json.loads(get(f"https://api.github.com/repos/{repo}/releases?per_page=30"))
                 if not r["prerelease"] and not r["draft"]]
    else:
        names = [t["name"] for t in json.loads(get(f"https://api.github.com/repos/{repo}/tags?per_page=100"))]
    versions = []
    for name in names:
        match = re.match(pattern, name)
        if match:
            versions.append(".".join(match.groups()))
    return max(versions, key=key) if versions else "?"


def latest_node(pinned: str) -> str:
    """The latest release of the pinned major line (an LTS line moves only within its major)."""
    major = pinned.split(".", 1)[0]
    versions = [r["version"].lstrip("v") for r in json.loads(get("https://nodejs.org/dist/index.json"))]
    versions = [v for v in versions if v.split(".", 1)[0] == major]
    return max(versions, key=key) if versions else "?"


def image_tag(image: str) -> str:
    """The tag of an image reference such as rust:1.100.1-alpine@sha256:..., without the digest."""
    return image.split("@", 1)[0].rsplit(":", 1)[-1]


def main() -> int:
    pins = env()
    rust = lambda: latest_github("rust-lang/rust", "release", r"^(\d+\.\d+\.\d+)$")  # noqa: E731
    checks = [
        ("busybox", pins["BUSYBOX_VERSION"], latest_busybox),
        ("node", pins["NODE_VERSION"], lambda: latest_node(pins["NODE_VERSION"])),
        # Major NDK releases only (r30, r31, ...): their tags carry no full version.
        ("ndk", pins["NDK_VERSION"], lambda: latest_github("android/ndk", "release", r"^r(\d+)[a-z]?$")),
        # The Rust images build ripgrep and supply the NDK build's host toolchain. Their digests are
        # refreshed by hand together with the tag.
        ("rust image", image_tag(pins["RUST_ALPINE_IMAGE"]).split("-", 1)[0], rust),
        ("ndk image", image_tag(pins["NDK_IMAGE"]).split("-", 1)[0], rust),
        *[(name.lower(), pins[f"{name}_VERSION"], lambda spec=spec: latest_github(*spec)) for name, spec in GITHUB.items()],
    ]
    rows, outdated = [], 0
    for name, pinned, latest_of in checks:
        try:
            latest = latest_of()
        except Exception as error:  # noqa: BLE001 - report and continue
            latest = f"? ({error})"
        stale = latest[:1].isdigit() and key(latest) > key(pinned)
        outdated += stale
        rows.append((name, pinned, latest, "update available" if stale else ""))
    print("| Component | Pinned | Upstream | |\n|---|---|---|---|")
    for row in rows:
        print("| " + " | ".join(row) + " |")
    return 1 if outdated else 0


if __name__ == "__main__":
    sys.exit(main())

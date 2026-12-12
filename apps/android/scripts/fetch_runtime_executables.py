#!/usr/bin/env python3
"""Fetch the phone runtime's executables pinned in runtime/executables.json (#6349).

Each file is checked against its pinned sha256 before it is written; a mismatch fails the build. Files whose
source is "github-release" are downloaded (and cached) from the release asset; files whose source is "local"
are copied from --local-dir (default: $NUPHOS_RUNTIME_LOCAL_DIR). Binaries are never committed.

    python3 scripts/fetch_runtime_executables.py --out app/build/runtime-executables/arm64-v8a
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "runtime" / "executables.json"


class FetchError(Exception):
    pass


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def verified(path: Path, expected: str, what: str) -> Path:
    actual = sha256(path)
    if actual != expected:
        raise FetchError(f"{what}: sha256 {actual} does not match the pinned {expected}")
    return path


def download(source: dict, cache: Path) -> Path:
    asset = cache / source["repo"].replace("/", "_") / source["tag"] / source["asset"]
    if asset.is_file() and sha256(asset) == source["assetSha256"]:
        return asset
    asset.parent.mkdir(parents=True, exist_ok=True)
    url = f"https://github.com/{source['repo']}/releases/download/{source['tag']}/{source['asset']}"
    print(f"downloading {url}", file=sys.stderr)
    with tempfile.NamedTemporaryFile(dir=asset.parent, delete=False) as tmp:
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                shutil.copyfileobj(response, tmp)
            tmp.close()
            verified(Path(tmp.name), source["assetSha256"], source["asset"])
            os.replace(tmp.name, asset)
        finally:
            if os.path.exists(tmp.name):
                os.unlink(tmp.name)
    return asset


def extract(asset: Path, member: str, target: Path) -> None:
    with tarfile.open(asset, "r:gz") as archive:
        info = archive.getmember(member)
        if not info.isfile():
            raise FetchError(f"{asset.name}: {member} is not a regular file")
        with archive.extractfile(info) as src, target.open("wb") as dst:
            shutil.copyfileobj(src, dst)


def fetch(entry: dict, out: Path, cache: Path, local_dir: Path | None) -> None:
    name, source = entry["name"], entry["source"]
    final = out / name
    if final.is_file() and sha256(final) == entry["sha256"]:
        return
    staged = out / f".{name}.part"
    try:
        if source["type"] == "github-release":
            extract(download(source, cache), source["member"], staged)
        elif source["type"] == "local":
            if local_dir is None:
                raise FetchError(f"{name} has no published source; set NUPHOS_RUNTIME_LOCAL_DIR or pass --local-dir")
            origin = local_dir / name
            if not origin.is_file():
                raise FetchError(f"{name} is missing from {local_dir}")
            shutil.copyfile(origin, staged)
        else:
            raise FetchError(f"{name}: unknown source type {source['type']!r}")
        verified(staged, entry["sha256"], name)
        staged.chmod(0o755)
        os.replace(staged, final)
    finally:
        staged.unlink(missing_ok=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, required=True, help="directory that receives lib*.so files")
    parser.add_argument("--cache", type=Path, default=Path.home() / ".cache" / "nuphos-runtime-executables")
    parser.add_argument("--local-dir", type=Path, default=os.environ.get("NUPHOS_RUNTIME_LOCAL_DIR") or None)
    parser.add_argument("--component", action="append", help="fetch only these components (default: all)")
    parser.add_argument("--manifest", type=Path, default=MANIFEST)
    args = parser.parse_args(argv)

    manifest = json.loads(args.manifest.read_text())
    entries = [e for e in manifest["executables"] if not args.component or e["component"] in args.component]
    args.out.mkdir(parents=True, exist_ok=True)
    wanted = {e["name"] for e in entries}
    # Leave nothing in the output that the manifest no longer pins.
    for stale in args.out.iterdir():
        if stale.is_file() and stale.name not in wanted:
            stale.unlink()
    try:
        for entry in entries:
            fetch(entry, args.out, args.cache, args.local_dir)
    except FetchError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    print(f"{len(entries)} executables verified in {args.out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())

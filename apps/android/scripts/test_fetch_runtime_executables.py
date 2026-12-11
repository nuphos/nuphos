"""The runtime executable fetcher writes only files whose sha256 matches the manifest (#6349). No network."""
import hashlib
import io
import json
import shutil
from pathlib import Path
import tarfile
import tempfile
import unittest

import fetch_runtime_executables as fetcher


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class FetchRuntimeExecutablesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.local = self.tmp / "local"
        self.local.mkdir()
        self.out = self.tmp / "out"
        self.cache = self.tmp / "cache"

    def manifest(self, *entries) -> Path:
        path = self.tmp / "executables.json"
        path.write_text(json.dumps({"abi": "arm64-v8a", "executables": list(entries)}))
        return path

    def run_fetch(self, manifest: Path, local: bool = True) -> int:
        args = ["--manifest", str(manifest), "--out", str(self.out), "--cache", str(self.cache)]
        return fetcher.main(args + (["--local-dir", str(self.local)] if local else []))

    def test_local_file_with_matching_hash_is_written_executable(self):
        (self.local / "libtool.so").write_bytes(b"tool")
        manifest = self.manifest({"name": "libtool.so", "component": "tools", "source": {"type": "local"}, "sha256": digest(b"tool")})
        self.assertEqual(self.run_fetch(manifest), 0)
        written = self.out / "libtool.so"
        self.assertEqual(written.read_bytes(), b"tool")
        self.assertTrue(written.stat().st_mode & 0o111)

    def test_hash_mismatch_fails_and_writes_nothing(self):
        (self.local / "libtool.so").write_bytes(b"tampered")
        manifest = self.manifest({"name": "libtool.so", "component": "tools", "source": {"type": "local"}, "sha256": digest(b"tool")})
        self.assertEqual(self.run_fetch(manifest), 1)
        self.assertEqual(list(self.out.iterdir()), [])

    def test_local_source_needs_a_directory(self):
        manifest = self.manifest({"name": "libtool.so", "component": "tools", "source": {"type": "local"}, "sha256": digest(b"tool")})
        self.assertEqual(self.run_fetch(manifest, local=False), 1)

    def test_files_no_longer_pinned_are_removed(self):
        self.out.mkdir()
        (self.out / "libold.so").write_bytes(b"old")
        (self.local / "libtool.so").write_bytes(b"tool")
        manifest = self.manifest({"name": "libtool.so", "component": "tools", "source": {"type": "local"}, "sha256": digest(b"tool")})
        self.assertEqual(self.run_fetch(manifest), 0)
        self.assertEqual(sorted(p.name for p in self.out.iterdir()), ["libtool.so"])

    def test_release_member_is_extracted_from_a_cached_asset(self):
        payload = b"codex"
        buffer = io.BytesIO()
        with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
            info = tarfile.TarInfo("codex-bin")
            info.size = len(payload)
            archive.addfile(info, io.BytesIO(payload))
        asset = buffer.getvalue()
        source = {"type": "github-release", "repo": "owner/repo", "tag": "v1", "asset": "codex.tar.gz",
                  "assetSha256": digest(asset), "member": "codex-bin"}
        cached = self.cache / "owner_repo" / "v1" / "codex.tar.gz"
        cached.parent.mkdir(parents=True)
        cached.write_bytes(asset)
        manifest = self.manifest({"name": "libcodex.so", "component": "codex", "source": source, "sha256": digest(payload)})
        self.assertEqual(self.run_fetch(manifest, local=False), 0)
        self.assertEqual((self.out / "libcodex.so").read_bytes(), payload)


if __name__ == "__main__":
    unittest.main()

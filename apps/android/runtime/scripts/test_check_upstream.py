#!/usr/bin/env python3
"""check_upstream.py must fail whenever it cannot vouch for a pin."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import unittest
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location("check_upstream", Path(__file__).with_name("check_upstream.py"))
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)


class CheckUpstreamTest(unittest.TestCase):
    def run_check(self, github=None, desktop=None) -> int:
        """Run main() offline, with every upstream equal to its pin unless overridden."""
        pins = check.env()
        by_repo = {repo: pins[f"{name}_VERSION"] for name, (repo, _, _) in check.GITHUB.items()}
        by_repo["android/ndk"] = pins["NDK_VERSION"].split(".")[0]
        with mock.patch.multiple(
            check,
            latest_busybox=lambda: pins["BUSYBOX_VERSION"],
            latest_node=lambda pinned: pinned,
            latest_rust_image=lambda variant: check.image_tag(pins["NDK_IMAGE"]).split("-")[0],
            desktop_rust=lambda: desktop or pins["OPENAB_RUST_VERSION"],
            latest_github=github or (lambda repo, kind, pattern: by_repo[repo]),
        ), contextlib.redirect_stdout(io.StringIO()):
            return check.main()

    def test_current_pins_pass(self) -> None:
        self.assertEqual(self.run_check(), 0)

    def test_no_matching_release_fails(self) -> None:
        self.assertEqual(self.run_check(github=lambda *spec: "?"), 1)

    def test_failed_request_fails(self) -> None:
        self.assertEqual(self.run_check(github=mock.Mock(side_effect=OSError("HTTP 429"))), 1)

    def test_any_other_desktop_toolchain_fails(self) -> None:
        for desktop in ("0.1.0", "999.0.0", "?"):
            self.assertEqual(self.run_check(desktop=desktop), 1, desktop)


if __name__ == "__main__":
    unittest.main()

"""Check the companion in a regular Nuphos app before distribution."""

from pathlib import Path
import plistlib
import sys


def info(path):
    with (path / "Info.plist").open("rb") as stream:
        return plistlib.load(stream)


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def verify(app):
    phone = info(app)
    children = list((app / "Watch").glob("*.app"))
    require(len(children) == 1, "Expected one embedded watchOS application")
    watch = info(children[0])
    require(watch.get("WKApplication") is True, "Invalid watchOS bundle")
    require(watch.get("CFBundleIdentifier") == "ai.nuphos.ios.watchkitapp", "Unexpected watch bundle ID")
    require(phone["CFBundleIdentifier"] == watch.get("WKCompanionAppBundleIdentifier") == "ai.nuphos.ios",
            "The watch app must point to the regular iOS app")
    for key in ("CFBundleShortVersionString", "CFBundleVersion"):
        require(phone[key] == watch.get(key), f"Version mismatch in {key}")
    require((children[0] / watch["CFBundleExecutable"]).is_file(), "Missing watch executable")
    print("Verified the embedded Nuphos watch app, parent ID, executable and versions.")


if __name__ == "__main__":
    verify(Path(sys.argv[1]))

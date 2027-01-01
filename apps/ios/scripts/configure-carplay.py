"""Enable the CarPlay scene in a fresh iOS build tree only for a voice-approved profile."""

import plistlib
import sys
from pathlib import Path

VOICE = "com.apple.developer.carplay-voice-based-conversation"
ROLE = "CPTemplateApplicationSceneSessionRoleApplication"


def configure(app, profile):
    info_path = app / "Info.plist"
    entitlements_path = app / "nuphos-ios.entitlements"
    info = plistlib.loads(info_path.read_bytes())
    requested = plistlib.loads(entitlements_path.read_bytes())
    grants = profile["Entitlements"]
    manifest = info.get("UIApplicationSceneManifest", {})
    scenes = manifest.get("UISceneConfigurations", {})

    if grants.get(VOICE) is not True:
        if VOICE in requested or ROLE in scenes:
            raise ValueError("CarPlay already configured without a matching profile. Use a clean build tree.")
        return False

    if any(k.startswith("com.apple.developer.carplay-") and k != VOICE for k in requested):
        raise ValueError("The app already requests a different CarPlay category.")
    if ROLE in scenes:
        raise ValueError("CarPlay scene already configured. Use a clean build tree.")

    requested[VOICE] = True
    modes = info.setdefault("UIBackgroundModes", [])
    if "audio" not in modes:
        modes.append("audio")
    manifest.setdefault("UIApplicationSupportsMultipleScenes", True)
    scenes[ROLE] = [{
        "UISceneClassName": "CPTemplateApplicationScene",
        "UISceneConfigurationName": "CarPlay",
        "UISceneDelegateClassName": "$(PRODUCT_MODULE_NAME).CarPlaySceneDelegate",
    }]
    manifest["UISceneConfigurations"] = scenes
    info["UIApplicationSceneManifest"] = manifest
    entitlements_path.write_bytes(plistlib.dumps(requested, sort_keys=False))
    info_path.write_bytes(plistlib.dumps(info, sort_keys=False))
    return True


def verify(profile, info, signed):
    expected = profile["Entitlements"].get(VOICE) is True
    scenes = info.get("UIApplicationSceneManifest", {}).get("UISceneConfigurations", {})
    if (signed.get(VOICE) is True) != expected or (ROLE in scenes) != expected:
        raise ValueError("Archive, profile and CarPlay registration disagree")
    if expected:
        scene = scenes[ROLE][0]
        if (scene.get("UISceneClassName") != "CPTemplateApplicationScene"
                or not scene.get("UISceneDelegateClassName", "").endswith(".CarPlaySceneDelegate")
                or "audio" not in info.get("UIBackgroundModes", [])):
            raise ValueError("Missing CarPlay voice scene or background audio")


if __name__ == "__main__":
    profile = plistlib.loads(Path(sys.argv[1]).read_bytes())
    if len(sys.argv) == 4:
        verify(profile, plistlib.loads(Path(sys.argv[2]).read_bytes()), plistlib.loads(Path(sys.argv[3]).read_bytes()))
        print("CarPlay archive matches the profile.")
    elif len(sys.argv) == 2:
        enabled = configure(Path(__file__).resolve().parents[1] / "nuphos-ios", profile)
        print("CarPlay voice enabled." if enabled else
              "App profile lacks CarPlay voice access. Building without CarPlay.")
    else:
        raise SystemExit("Expected a decoded profile and optionally an archived Info.plist and signed entitlements.")

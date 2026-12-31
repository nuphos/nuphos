"""Run against the shipping app metadata, without accounts or signing material."""
import plistlib
import runpy
import shutil
import tempfile
from pathlib import Path

ios = Path(__file__).resolve().parents[1]
script = runpy.run_path(str(ios / "scripts/configure-carplay.py"))
configure, voice, role = (script[key] for key in ("configure", "VOICE", "ROLE"))
with tempfile.TemporaryDirectory() as directory:
    app = Path(directory)
    info = app / "Info.plist"
    signing = app / "nuphos-ios.entitlements"
    for path in (info, signing):
        shutil.copy(ios / "nuphos-ios" / path.name, path)
    plain = (info.read_bytes(), signing.read_bytes())
    for grants in [{}, {voice: False}, {"com.apple.developer.carplay-communication": True}]:
        assert not configure(app, {"Entitlements": grants})
        assert plain == (info.read_bytes(), signing.read_bytes())

    meta = plistlib.loads(plain[0])
    meta["UIBackgroundModes"] = ["fetch"]
    meta["UIApplicationSceneManifest"] = {"UISceneConfigurations": {"UIWindowSceneSessionRoleApplication": []}}
    info.write_bytes(plistlib.dumps(meta))
    assert configure(app, {"Entitlements": {voice: True}})
    result = plistlib.loads(info.read_bytes())
    assert plistlib.loads(signing.read_bytes()) == {**plistlib.loads(plain[1]), voice: True}
    assert result["UIBackgroundModes"] == ["fetch", "audio"]
    scenes = result["UIApplicationSceneManifest"]["UISceneConfigurations"]
    assert scenes["UIWindowSceneSessionRoleApplication"] == []
    assert scenes[role][0]["UISceneDelegateClassName"] == "$(PRODUCT_MODULE_NAME).CarPlaySceneDelegate"
    assert all(result[k] == v for k, v in plistlib.loads(plain[0]).items()
               if k not in ("UIBackgroundModes", "UIApplicationSceneManifest"))
    verify = script["verify"]
    profile = {"Entitlements": {voice: True}}
    verify(profile, result, {voice: True})
    verify({"Entitlements": {}}, plistlib.loads(plain[0]), {})
    for meta, signed in [(result, {}), ({**result, "UIApplicationSceneManifest": {}}, {voice: True}),
                         ({**result, "UIBackgroundModes": []}, {voice: True})]:
        try:
            verify(profile, meta, signed)
        except ValueError:
            pass
        else:
            raise AssertionError("A broken voice archive must fail verification")
    try:
        configure(app, {"Entitlements": {}})
    except ValueError:
        pass
    else:
        raise AssertionError("An unapproved archive must reject stale configuration")
print("CarPlay profile checks passed")

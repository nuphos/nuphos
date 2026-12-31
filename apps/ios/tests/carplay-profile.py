"""Run against the shipping app metadata, without accounts or signing material."""
import plistlib
import runpy
import shutil
import subprocess
import sys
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
    configured = plistlib.loads(info.read_bytes())
    assert plistlib.loads(signing.read_bytes()) == {**plistlib.loads(plain[1]), voice: True}
    assert configured["UIBackgroundModes"] == ["fetch", "audio"]
    scenes = configured["UIApplicationSceneManifest"]["UISceneConfigurations"]
    assert scenes["UIWindowSceneSessionRoleApplication"] == []
    assert scenes[role][0]["UISceneDelegateClassName"] == "$(PRODUCT_MODULE_NAME).CarPlaySceneDelegate"
    assert all(configured[k] == v for k, v in plistlib.loads(plain[0]).items()
               if k not in ("UIBackgroundModes", "UIApplicationSceneManifest"))
    verify = script["verify"]
    profile = {"Entitlements": {voice: True}}
    verify(profile, configured, {voice: True})
    verify({"Entitlements": {}}, plistlib.loads(plain[0]), {})
    for meta, signed in [(configured, {}), ({**configured, "UIApplicationSceneManifest": {}}, {voice: True}),
                         ({**configured, "UIBackgroundModes": []}, {voice: True})]:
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


# Exercise the exact archive CLI boundary. Without --xml newer codesign
# versions can emit a human-readable dictionary that plistlib cannot parse.
def verify_files(folder, profile, info, signed, success=True):
    paths = [folder / f"{name}.plist" for name in ("profile", "Info", "signed")]
    for path, contents in zip(paths, [plistlib.dumps(profile), plistlib.dumps(info), signed]):
        path.write_bytes(contents)
    proc = subprocess.run([sys.executable, ios / "scripts/configure-carplay.py", *paths],
                          capture_output=True, text=True)
    assert (proc.returncode == 0) == success, proc.stderr
    if success:
        assert "archive matches the profile" in proc.stdout


with tempfile.TemporaryDirectory() as directory:
    folder = Path(directory)
    workflow = (ios.parents[1] / ".github/workflows/release-ios.yml").read_text()
    assert 'codesign -d --entitlements - --xml "$APP"' in workflow
    for enabled in [False, True]:
        grants = {voice: True} if enabled else {}
        metadata = configured if enabled else plistlib.loads(plain[0])
        xml = plistlib.dumps(grants, fmt=plistlib.FMT_XML)
        if sys.platform == "darwin":
            # Sign only a throwaway test executable, ad hoc. No keychain access.
            binary = folder / "fixture"
            entitlements = folder / "entitlements.plist"
            entitlements.write_bytes(plistlib.dumps({"test-only": True, **grants}))
            subprocess.run(["xcrun", "clang", "-x", "c", "-", "-o", binary],
                           input=b"int main(void) {return 0;}\n", check=True)
            subprocess.run(["codesign", "--force", "--sign", "-", "--timestamp=none",
                            "--entitlements", entitlements, binary], check=True)
            xml = subprocess.check_output(["codesign", "-d", "--entitlements", "-", "--xml", binary])
            assert plistlib.loads(xml).get(voice, False) == enabled
        verify_files(folder, {"Entitlements": grants}, metadata, xml)
    verify_files(folder, {"Entitlements": {}}, plistlib.loads(plain[0]), b"[Dict]\n", success=False)

print("CarPlay archive CLI checks passed")

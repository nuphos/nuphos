#!/bin/bash
# Run from apps/android on a booted emulator.
set -u
mkdir -p shots; fail=0
adb shell settings put global sysui_demo_allowed 1
find app/build/outputs/apk -name '*.apk' | tee shots/apks.txt
adb install -r -g "$(find app/build/outputs/apk -name '*debug.apk' ! -name '*androidTest*' | head -1)" || exit 1
adb install -r -g "$(find app/build/outputs/apk -name '*androidTest*.apk' | head -1)" || exit 1
runner=$(adb shell pm list instrumentation | tr -d '\r' | sed -n 's/^instrumentation:\(.*\) (target=ai\.nuphos.*/\1/p' | head -1)
echo "runner $runner"
P=ai.nuphos.android
for theme in light dark; do
  [ $theme = dark ] && { night=yes; dark=true; } || { night=no; dark=false; }
  adb shell cmd uimode night $night; sleep 2
  adb shell am instrument -w -e darkTheme $dark -e theme $theme \
    -e class $P.HomeChromeParityFixtureDeviceTest,$P.WhatsNewFixtureDeviceTest,$P.WhatsNewShotsTmpTest "$runner" | tee shots/tests-$theme.txt
  grep -q '^OK (' shots/tests-$theme.txt || fail=1
  adb shell ls -R /sdcard/Android/data/ai.nuphos.android >/dev/null 2>&1; dir=$(adb shell ls -d '/sdcard/Android/data/ai.nuphos*/files' | tr -d '\r' | head -1)
  adb pull "$dir" shots/$theme || fail=1
done
# Variants: only the What's New screens. A failure here is printed, not hidden, and does not stop the rest.
pkg=$(basename "$(dirname "$dir")")
variant() {
  adb shell rm -f "$dir/*.png"
  adb shell am instrument -w -e darkTheme false -e theme light \
    -e class "$P.HomeChromeParityFixtureDeviceTest#whatsNewDotLeadsFromTheAvatarToTheListAndSelfHostedHasNone,$P.WhatsNewShotsTmpTest" "$runner" | tee "shots/tests-$1.txt"
  adb pull "$dir" "shots/$1"
}
adb shell cmd uimode night no
adb shell settings put system font_scale 2.0; sleep 2; variant large
adb shell settings put system font_scale 1.0
adb shell cmd locale set-app-locales "$pkg" --locales zh-TW; adb shell cmd locale get-app-locales "$pkg"; sleep 2; variant zh-TW
exit $fail

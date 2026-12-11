#!/bin/bash
# Packages the runtime for the Nuphos iOS app, under $OUT:
#   NuphosRuntime.xcframework      the staticlib for every SDK built by build-rust.sh, with
#                                  include/nuphosrt.h and a module map
#   bundle-<sdk>/Frameworks/       the shell's dynamic frameworks (ios_system, dash, the command
#                                  sets, jq, curl, git, rg, OpenSSL, libssh2) to embed in the app
#   bundle-<sdk>/commandDictionary.plist  the shell's command table, copied to the app root
#   nuphos-runtime.xcconfig        links the staticlib into the app target only
# Builds missing dependencies on demand.
set -euo pipefail
source "$(dirname "$0")/common.sh"
S=$(dirname "$0")
lib=libnuphos_ios_runtime.a
mkdir -p "$OUT"

# The runtime's own commands (src/commands.rs), resolved from the app executable by ios_system.
MAIN_COMMANDS="seq cut mktemp timeout shasum sha1sum sha256sum which yes base64 unzip"
# ios_system commands left out of the table; see the bundle step below.
UNSHIPPED_COMMANDS="bc dc dig host ifconfig nc nslookup open openurl ping rlogin scp sftp ssh ssh-keygen telnet whois wol"

bash "$S/fetch-ios-system.sh"
[ -d "$DASH_OUT/dash.xcframework" ] || bash "$S/build-dash.sh"
[ -d "$JQ_OUT/jq.xcframework" ] || bash "$S/build-jq.sh"
[ -d "$NET/curl_ios.xcframework" ] || bash "$S/build-curl.sh"
[ -d "$NET/lg2.xcframework" ] || bash "$S/build-git.sh"
[ -d "$NET/rg.xcframework" ] || bash "$S/build-ripgrep.sh"

# xcframework_slice <xcframework> <sdk>: the slice directory for that SDK
xcframework_slice() {
  local d
  for d in "$1"/ios-arm64*; do
    case "$2:$d" in
      iphonesimulator:*-simulator) echo "$d"; return;;
      iphoneos:*-simulator) ;;
      iphoneos:*) echo "$d"; return;;
    esac
  done
  die "no $2 slice in $1"
}

hdr=$OUT/headers; rm -rf "$hdr"; mkdir -p "$hdr"
cp "$RT/include/nuphosrt.h" "$hdr/"
printf 'module NuphosRuntime {\n  header "nuphosrt.h"\n  export *\n}\n' > "$hdr/module.modulemap"
args=(); built=""
for sdk in $SLICES; do
  case $sdk in iphoneos) target=aarch64-apple-ios;; *) target=aarch64-apple-ios-sim;; esac
  a=$CODEX/codex-rs/target/$target/release/$lib
  [ -f "$a" ] || { log "no $target staticlib: skipping $sdk"; continue; }
  args+=(-library "$a" -headers "$hdr"); built="$built $sdk"
done
[ -n "$built" ] || die "no staticlib; run build-rust.sh"
rm -rf "$OUT/NuphosRuntime.xcframework"
xcodebuild -create-xcframework "${args[@]}" -output "$OUT/NuphosRuntime.xcframework" >/dev/null
log "xcframework:$built"

for sdk in $built; do
  B=$OUT/bundle-$sdk; FW=$B/Frameworks
  rm -rf "$B"; mkdir -p "$FW"
  cp -R "$DASH_OUT/ios_system-$sdk-arm64.framework" "$FW/ios_system.framework"
  for f in $IOS_SYSTEM_COMMANDS; do cp -R "$(xcframework_slice "$IOS_SYSTEM_OUT/$f.xcframework" "$sdk")/$f.framework" "$FW/"; done
  for f in dash dashA dashB dashC dashD dashE; do
    cp -R "$(xcframework_slice "$DASH_OUT/$f.xcframework" "$sdk")/$f.framework" "$FW/"
  done
  cp -R "$(xcframework_slice "$JQ_OUT/jq.xcframework" "$sdk")/jq.framework" "$FW/"
  for f in curl_ios libssh2 openssl lg2 rg; do cp -R "$NET/$sdk/$f.framework" "$FW/"; done

  # One command table: the source-built ios_system's, plus the commands added here.
  P=$B/commandDictionary.plist
  cp "$DASH_OUT/commandDictionary.plist" "$P"
  add() { plutil -remove "$1" "$P" 2>/dev/null || true; plutil -insert "$1" -json "$2" "$P"; }
  add dash '["dash.framework/dash","main","","file"]'
  add jq '["jq.framework/jq","main","","file"]'
  add lg2 '["lg2.framework/lg2","main","","file"]'
  add git '["lg2.framework/lg2","main","","file"]'
  add curl '["curl_ios.framework/curl_ios","main","","file"]'
  add rg '["rg.framework/rg","rg_main","","file"]'
  # Present in the frameworks but not registered by default.
  for c in basename dirname realpath sleep id; do add "$c" "[\"shell.framework/shell\",\"${c}_main\",\"\",\"file\"]"; done
  add chksum '["files.framework/files","chksum_main","","file"]'
  for c in $MAIN_COMMANDS; do add "$c" "[\"MAIN\",\"nr_cmd_${c}\",\"\",\"no\"]"; done
  # Listed by ios_system but not shipped: their frameworks (network_ios, ssh_cmd, bc_ios) are not
  # bundled, and shell.framework does not export open/openurl. Left in the table, `which` would
  # report them and the agent would only find out when one failed to load.
  for c in $UNSHIPPED_COMMANDS; do plutil -remove "$c" "$P"; done

  want=$([ "$sdk" = iphonesimulator ] && echo 7 || echo 2)   # LC_BUILD_VERSION platform
  for f in "$FW"/*.framework; do
    exe=$f/$(plutil -extract CFBundleExecutable raw "$f/Info.plist" 2>/dev/null || basename "$f" .framework)
    lipo -archs "$exe" | grep -qw arm64 || die "$f: no arm64"
    load=$(otool -l "$exe")
    grep -A4 LC_BUILD_VERSION <<<"$load" | grep -q "platform $want" || die "$f: not built for $sdk"
  done
  bash "$S/check-commands.sh" "$B" >/dev/null
  log "bundle-$sdk: $(ls "$FW" | wc -l | tr -d ' ') frameworks, $(du -sh "$FW" | cut -f1), $(plutil -convert json -o - "$P" | python3 -I -c 'import json,sys;print(len(json.load(sys.stdin)))') commands"
done

# Nothing in Swift references the C API or the MAIN commands, so -u keeps them in the executable.
u=""; for s in nr_init nr_command nr_next_event nr_free; do u="$u -Wl,-u,_$s"; done
for c in $MAIN_COMMANDS; do u="$u -Wl,-u,_nr_cmd_$c"; done
cat > "$OUT/nuphos-runtime.xcconfig" <<XC
// Generated by apps/ios/runtime/scripts/package.sh. Links the runtime into the app target only:
// WRAPPER_EXTENSION is "app" there and "appex" for the extensions.
NUPHOS_RT = $OUT
NUPHOS_RT_SDK[sdk=iphonesimulator*] = iphonesimulator
NUPHOS_RT_SDK[sdk=iphoneos*] = iphoneos
NUPHOS_RT_SLICE[sdk=iphonesimulator*] = ios-arm64-simulator
NUPHOS_RT_SLICE[sdk=iphoneos*] = ios-arm64
NUPHOS_RT_LDFLAGS_app = \$(NUPHOS_RT)/NuphosRuntime.xcframework/\$(NUPHOS_RT_SLICE)/$lib$u -lc++ -lsqlite3 -framework JavaScriptCore -framework Security -framework SystemConfiguration -framework CoreFoundation -F\$(NUPHOS_RT)/bundle-\$(NUPHOS_RT_SDK)/Frameworks -framework ios_system
OTHER_LDFLAGS = \$(inherited) \$(NUPHOS_RT_LDFLAGS_\$(WRAPPER_EXTENSION))
// One executable: ios_system resolves "MAIN" commands from it.
ENABLE_DEBUG_DYLIB = NO
// The app finds the runtime with dlsym and ios_system finds the "MAIN" commands the same way.
// Release strips every symbol from the executable by default, its exports included.
STRIP_STYLE = non-global
// The runtime has no x86_64 simulator slice.
ARCHS[sdk=iphonesimulator*] = arm64
XC
log "xcconfig: $OUT/nuphos-runtime.xcconfig"

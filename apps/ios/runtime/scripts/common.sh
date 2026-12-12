# Shared settings for the iOS runtime build scripts. Source it; do not run it.
#
# Everything the scripts download or build goes under $WORK (default apps/ios/runtime/.build,
# ignored by git). Set NUPHOS_IOS_RUNTIME_WORK to keep it elsewhere; the path must not contain
# spaces (dash_iOS uses autotools).

RT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# shellcheck source=../upstream.env
source "$RT/upstream.env"
WORK=${NUPHOS_IOS_RUNTIME_WORK:-$RT/.build}
PATCHES=$RT/patches
CODEX=$WORK/codex
MXC=$CODEX/mxc                  # codex's patched workspace refers to ../mxc
NET=$WORK/deps/net              # downloads/, src/, <sdk>/prefix, <sdk>/*.framework
DASH_SRC=$WORK/deps/dash_iOS
DASH_OUT=$WORK/deps/dash
IOS_SYSTEM_OUT=$WORK/deps/ios_system
JQ_OUT=$WORK/deps/jq
OUT=$WORK/out
SLICES="iphoneos iphonesimulator"
JOBS=${JOBS:-$(sysctl -n hw.ncpu)}

export RUSTUP_HOME=${RUSTUP_HOME:-$WORK/rust/rustup}
export CARGO_HOME=${CARGO_HOME:-$WORK/rust/cargo}
export PATH=$CARGO_HOME/bin:$PATH
export CARGO_INCREMENTAL=0

mkdir -p "$WORK"
log() { printf '[%s] %s\n' "$(date +%H:%M:%S)" "$*"; }
die() { log "ERROR: $*" >&2; exit 1; }
case "$WORK" in *[[:space:]]*) die "the work directory must not contain spaces: $WORK";; esac

# fetch <url> <sha256> [name] -> prints $NET/downloads/<name, default basename of url>
fetch() {
  local url=$1 sha=$2 f=$NET/downloads/${3:-$(basename "$1")}
  mkdir -p "$NET/downloads"
  if [ ! -f "$f" ]; then
    curl -fsSL --retry 3 -o "$f.part" "$url"
    mv "$f.part" "$f"
  fi
  echo "$sha  $f" | shasum -a 256 -c --quiet - || { rm -f "$f"; die "checksum mismatch: $url"; }
  echo "$f"
}

# slice_env <sdk>: sets SDK, SYSROOT, TRIPLE, PLATFORM, CC and PREFIX
slice_env() {
  SDK=$1
  SYSROOT=$(xcrun --sdk "$SDK" --show-sdk-path)
  TRIPLE=arm64-apple-ios$IOS_MIN
  PLATFORM=iPhoneOS
  if [ "$SDK" = iphonesimulator ]; then TRIPLE=$TRIPLE-simulator; PLATFORM=iPhoneSimulator; fi
  CC="$(xcrun --sdk "$SDK" -f clang) -target $TRIPLE -isysroot $SYSROOT"
  PREFIX=$NET/$SDK/prefix
}

# framework_plist <dir> <name> <version>
framework_plist() {
  cat > "$1/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>$2</string>
<key>CFBundleIdentifier</key><string>ai.nuphos.runtime.${2//_/-}</string>
<key>CFBundleName</key><string>$2</string>
<key>CFBundlePackageType</key><string>FMWK</string>
<key>CFBundleShortVersionString</key><string>$3</string>
<key>CFBundleVersion</key><string>1</string>
<key>MinimumOSVersion</key><string>$IOS_MIN</string>
<key>CFBundleSupportedPlatforms</key><array><string>$PLATFORM</string></array>
</dict></plist>
EOF
}

# The source-built ios_system framework for <sdk>, exposed under its real name for -F.
ios_system_link_dir() {
  local link=$NET/$1/link
  if [ ! -e "$link/ios_system.framework" ]; then
    mkdir -p "$link"
    ln -s "$DASH_OUT/ios_system-$1-arm64.framework" "$link/ios_system.framework"
  fi
  echo "$link"
}

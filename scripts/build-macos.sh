#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
output="$root/dist/RouteDeck.app"
architecture="$(/usr/bin/uname -m)"
replace=0
bundle_id="com.qiushan.routedeck"

usage() {
  printf '%s\n' '用法  scripts/build-macos.sh [--arch arm64|x86_64|universal2] [--output /path/RouteDeck.app] [--replace]'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch) architecture="${2:?需要架构}"; shift 2 ;;
    --output) output="${2:?需要输出路径}"; shift 2 ;;
    --replace) replace=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done

case "$architecture" in
  arm64|x86_64) slices=("$architecture") ;;
  universal2) slices=(arm64 x86_64) ;;
  *) usage >&2; exit 2 ;;
esac

case "$output" in
  *.app) ;;
  *) printf '%s\n' '输出路径必须以 .app 结尾。' >&2; exit 2 ;;
esac

build_python="${CLASH_PANEL_BUILD_PYTHON:-$(command -v python3)}"
"$build_python" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else "Build requires Python 3.11 or newer")'
mkdir -p "$(dirname "$output")"
output="$(cd "$(dirname "$output")" && pwd -P)/$(basename "$output")"
if [[ -e "$output" || -L "$output" ]]; then
  if [[ "$replace" -ne 1 || -L "$output" ]]; then
    printf '输出路径已存在。请用 --output 指定新位置，或用 --replace 更新手动构建的 App。\n' >&2
    exit 2
  fi
  old_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$output/Contents/Info.plist" 2>/dev/null || true)"
  if [[ "$old_id" != "$bundle_id" ]]; then
    printf '%s\n' '输出路径中的 App 不属于分流台。' >&2
    exit 2
  fi
  current_job="$(/bin/launchctl print "gui/$(id -u)/com.qiushan.routedeck.helper" 2>/dev/null || true)"
  if [[ "$current_job" == *"$output/Contents/"* && "$current_job" == *"state = running"* ]]; then
    printf '%s\n' '此 App 的后台服务仍在使用当前包。请用 --output 构建到另一位置。' >&2
    exit 2
  fi
fi

stage="$(mktemp -d "$(dirname "$output")/.routedeck-panel-build.XXXXXXXX")"
cleanup() {
  "$build_python" - "$stage" <<'PY'
from pathlib import Path
import shutil
import sys

stage = Path(sys.argv[1])
if stage.name.startswith(".routedeck-panel-build."):
    shutil.rmtree(stage)
PY
}
trap cleanup EXIT

printf '编译 macOS 分流台（%s）\n' "$architecture"
app="$stage/RouteDeck.app"
macos="$app/Contents/MacOS"
resources="$app/Contents/Resources"
helpers="$app/Contents/Helpers"
mkdir -p "$macos" "$resources" "$helpers" "$stage/AppIcon.iconset"
mkdir "$resources/Console"
for file in "$root"/macos/Console/*.{html,js,css,svg} "$root/macos/Console/LICENSE.lucide"; do
  cp "$file" "$resources/Console/"
done
cp "$root/LICENSE" "$root/NOTICE.md" "$resources/"
mkdir -p "$resources/licenses"
cp "$root"/licenses/*.txt "$resources/licenses/"
cp "$root/macos/Info.plist" "$app/Contents/Info.plist"

swift_sources=("$root/macos/GatewayLogin.swift" "$root/macos/DeviceNames.swift" "$root/macos/App.swift" "$root/macos/NetworkScope.swift" "$root/macos/ServiceBootstrap.swift")
binaries=()
for slice in "${slices[@]}"; do
  binary="$stage/RouteDeck-$slice"
  /usr/bin/xcrun swiftc -parse-as-library -O -target "$slice-apple-macos13.0" \
    -file-prefix-map "$root"=. "${swift_sources[@]}" -o "$binary"
  binaries+=("$binary")
done
if [[ "${#binaries[@]}" -gt 1 ]]; then
  /usr/bin/lipo -create "${binaries[@]}" -output "$macos/RouteDeck"
else
  cp "${binaries[0]}" "$macos/RouteDeck"
fi

/usr/bin/xcrun swiftc "$root/macos/GenerateIcon.swift" -o "$stage/generate-icon"
"$stage/generate-icon" "$stage/AppIcon.iconset"
"$build_python" "$root/scripts/make-icns.py" "$stage/AppIcon.iconset" "$resources/AppIcon.icns"

printf '%s\n' '打包本地 Python 服务和面板资源'
helper="$helpers/route-panel-service.app"
"$build_python" -m venv "$stage/build-python"
venv_python="$stage/build-python/bin/python"
"$venv_python" -m pip --disable-pip-version-check -q install 'pyinstaller==6.22.3'
asset_args=()
for asset in "$root"/route_panel/{index.html,panel.css,panel.js,extension.js,defaults.json}; do
  asset_args+=(--add-data "$asset:.")
done
PYINSTALLER_CONFIG_DIR="$stage/pyinstaller-config" "$venv_python" -m PyInstaller \
  --onedir --windowed --target-arch "$architecture" \
  --name route-panel-service --osx-bundle-identifier "$bundle_id.service" \
  --noconfirm --clean --noupx --log-level WARN \
  --workpath "$stage/pyinstaller-work" --specpath "$stage" --distpath "$stage/helper" \
  --paths "$root/route_panel" "${asset_args[@]}" "$root/route_panel/server.py"

/usr/bin/ditto "$stage/helper/route-panel-service.app" "$helper"
/usr/bin/plutil -insert LSBackgroundOnly -bool YES "$helper/Contents/Info.plist"
/usr/bin/codesign --force --sign - --timestamp=none "$helper"
/usr/bin/codesign --force --sign - --timestamp=none "$app"
/usr/bin/codesign --verify --strict --deep "$app"
"$helper/Contents/MacOS/route-panel-service" --help >/dev/null

if [[ -e "$output" ]]; then
  mv "$output" "$stage/previous.app"
fi
if ! mv "$app" "$output"; then
  if [[ -d "$stage/previous.app" ]]; then mv "$stage/previous.app" "$output"; fi
  exit 1
fi
printf '%s\n' "$output"

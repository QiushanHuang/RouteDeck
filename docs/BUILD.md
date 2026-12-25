# Build and verification · 构建与校验

## Download

The [Mac ZIP](https://github.com/QiushanHuang/RouteDeck/releases/latest/download/RouteDeck-macOS-arm64.zip) contains the Apple Silicon client and local helper. Download [SHA256SUMS.txt](https://github.com/QiushanHuang/RouteDeck/releases/latest/download/SHA256SUMS.txt) from the same release into the same directory. In that directory, run:

```sh
shasum -a 256 -c SHA256SUMS.txt
ditto -x -k RouteDeck-macOS-arm64.zip .
codesign --verify --strict --deep RouteDeck.app
```

The build uses a local ad-hoc signature. It has no Apple Developer ID signature or notarization. macOS can block it. The digest checks file integrity against the release, and a local signature does not establish publisher identity. You can inspect the source and build locally.

下载包和校验文件应来自同一版本。在下载目录运行上面的命令，再将解压后的 RouteDeck.app 移至「应用程序」。该应用未经 Apple 公证，可能受到系统拦截。校验值用于核对文件完整性。如果希望自己检查并构建，请按下一节操作。

## Build from source

Use a Mac with Xcode Command Line Tools, Python 3.11+ with venv support, and a compatible Python framework build. The distributed arm64 package was built with Python 3.12 and Swift on Apple Silicon. Node 24 is used for tests and the optional gateway web UI.

```sh
git clone https://github.com/QiushanHuang/RouteDeck.git
cd RouteDeck
bash scripts/build-macos.sh --arch arm64
```

The script creates a disposable Python environment, installs PyInstaller 6.22.3, builds the helper, generates the icon and verifies the app at `dist/RouteDeck.app`. Dependencies are fetched during the build. The Mac app does not require a separate Python installation at runtime. Build to a new location using `--output` when an existing build is running.

构建需要 Xcode 命令行工具、带 venv 的 Python 3.11+ 和匹配架构的 Python 框架。构建脚本在临时环境安装 PyInstaller，生成、打包并验证应用。运行已打包的应用时无需另装 Python。

## Checks

From the repository root, with Node 24 and Python 3.12:

```sh
node --test tests/*.test.js
python3 -B -m unittest discover -s tests
python3 scripts/check_public.py
bash scripts/test-mac.sh
```

The last command requires a Mac. For the optional gateway and integration tests:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r gateway/requirements.txt
.venv/bin/python -m unittest discover -s gateway/backend
(cd gateway && npm ci --ignore-scripts && npm run build)
.venv/bin/python tests/smoke_mac.py
.venv/bin/python tests/smoke_mac.py --modern
```

The smoke tests use temporary AppKit windows, disposable profiles and loopback services. The modern test also requires Clash Verge Rev’s `verge-mihomo` validator at its standard Applications path. Only `-t` is used on a temporary configuration. The test substitutes the running core, network inventory, login credential store and production service bootstrap.

To reproduce the documentation screens offline:

```sh
preview_dir="$(mktemp -d)"
xcrun swiftc -parse-as-library tests/ConsolePreview.swift -o "$preview_dir/preview"
"$preview_dir/preview" "$PWD/macos/Console" "$preview_dir" "$PWD/tests/console-flows.json"
```

模拟窗口仅使用回环服务及测试身份。现代网关集成测试调用已安装的 Mihomo 校验器检查临时配置。截图脚本使用合成设备和示例地址。

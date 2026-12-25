#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
arch="$(uname -m)"
for test in ServiceBootstrapTests NetworkScopeTests; do
    xcrun swiftc -target "$arch-apple-macos13.0" macos/ServiceBootstrap.swift macos/NetworkScope.swift "macos/$test.swift" -o "$work/$test"
    "$work/$test"
done
xcrun swiftc -target "$arch-apple-macos13.0" -typecheck macos/{App,DeviceNames,GatewayLogin,NetworkScope,ServiceBootstrap}.swift
plutil -lint macos/Info.plist

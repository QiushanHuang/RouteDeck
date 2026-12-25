# RouteDeck 4.0.0 · 首个公开版本

[Download the Mac app](https://github.com/QiushanHuang/RouteDeck/releases/latest/download/RouteDeck-macOS-arm64.zip) · [SHA-256](https://github.com/QiushanHuang/RouteDeck/releases/latest/download/SHA256SUMS.txt) · [Setup](https://github.com/QiushanHuang/RouteDeck#english)

RouteDeck combines a local Clash Verge Rev dashboard with optional HomeGateway controls. Select a scope, review device rules, and check the saved result. The public build starts without a gateway address, subscriptions or enabled sample rules.

- Compare Mac and gateway selectors. Change one or both, with separate read-back for each.
- Group devices, add site exceptions and preview a route without sending traffic.
- Review the changes before applying them and recover a previous plan from local history.
- Configure your own gateway origins. HTTPS sign-in can use the macOS Keychain.

**Requirements** · Apple Silicon, macOS 13+ target, Simplified Chinese interface. The Mac ZIP is ad-hoc signed and has not been notarized. It does not include a VPN service or proxy core. For per-device policies, see the [optional GPLv3 companion](https://github.com/QiushanHuang/RouteDeck/tree/main/gateway).

## 中文

这是从自用版本整理出的首个公开发行包。支持分别控制本机和家庭网关、设备分组、网站例外、方案预览、历史恢复和节点联动。首次使用需自行配置网关地址，示例规则默认关闭。已应用的家庭策略由网关独立执行。

适用于 Apple 芯片 Mac，最低系统目标 macOS 13，简体中文界面。下载包未经 Apple 公证。Mac 客户端采用 MIT 许可，独立网关配套程序沿用 GPLv3。请自行准备 Clash Verge Rev、订阅和适用的家庭网关。

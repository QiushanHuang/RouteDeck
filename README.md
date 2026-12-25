<a id="english"></a>

<p align="center"><img src="docs/images/icon.png" width="112" alt="RouteDeck icon"></p>
<h1 align="center">RouteDeck · 网络管理台</h1>
<p align="center">One Mac window for Clash Verge Rev and your home gateway.</p>
<p align="center">
  <a href="#english">English</a> · <a href="#中文">简体中文</a> ·
  <a href="https://github.com/QiushanHuang/RouteDeck/releases/latest/download/RouteDeck-macOS-arm64.zip"><strong>Download for Mac</strong></a> ·
  <a href="https://github.com/QiushanHuang/RouteDeck/releases/latest/download/SHA256SUMS.txt">SHA-256</a>
</p>
<p align="center">
  <a href="https://github.com/QiushanHuang/RouteDeck/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/QiushanHuang/RouteDeck?color=16796c"></a>
  <a href="https://github.com/QiushanHuang/RouteDeck/actions/workflows/ci.yml"><img alt="Checks" src="https://github.com/QiushanHuang/RouteDeck/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="macOS 13 or later" src="https://img.shields.io/badge/macOS-13%2B-182735">
  <img alt="Apple Silicon" src="https://img.shields.io/badge/Apple_Silicon-arm64-397a76">
  <a href="LICENSE"><img alt="Mac client MIT" src="https://img.shields.io/badge/Mac-MIT-3165bc"></a>
  <a href="gateway/LICENSE"><img alt="Gateway GPLv3" src="https://img.shields.io/badge/Gateway-GPLv3-95531f"></a>
</p>

**Give the living room TV its own route, keep the tablet on the family rules, and take your Mac to work.** RouteDeck lets you compare the routes on your Mac and on a separate [HomeGateway](https://github.com/QiushanHuang/HomeGateway) server. Once you apply a plan, the gateway keeps routing traffic while the Mac is away.

![RouteDeck overview showing the Mac, the home gateway, recent connections and per-device policies](docs/images/active.png)

*The interface is in Simplified Chinese. All screenshots use simulated devices and traffic.*

## Choose what to change

| You want to… | Where to start | What changes |
| --- | --- | --- |
| See why a connection failed | **本机 Clash** · ⌘1 | Inspect a local snapshot, filter by host, port or node, and compare connection paths. |
| Route one app on your Mac | **分流规则** · ⌘2 | Save a local rule and reactivate your Clash Verge Rev profile. Process rules stay on the Mac. |
| Give the TV a different exit | **设备分流** · ⌘4 | Edit the device or its group, check site exceptions, then review and apply the gateway plan. |
| Use the same node in two places | **出口节点** | Select Mac, gateway or both. A separate confirmation switches the selected groups immediately. |
| Undo yesterday’s change | **历史与恢复** | Load a saved version as a draft and review the differences before applying it. |

<table>
<tr>
<td width="50%"><a href="docs/images/detail.png"><img src="docs/images/detail.png" alt="Device details showing a per-site exception"></a><br><b>One device, one exception</b><br>Keep the device in its group and give a specific domain a different route.</td>
<td width="50%"><a href="docs/images/review.png"><img src="docs/images/review.png" alt="Review of pending gateway changes"></a><br><b>Review the impact</b><br>See which devices and shared domains change before the gateway reloads.</td>
</tr>
</table>

## Get started

1. Download [RouteDeck for Apple Silicon](https://github.com/QiushanHuang/RouteDeck/releases/latest/download/RouteDeck-macOS-arm64.zip), unzip it and move **RouteDeck.app** to Applications. The build is ad-hoc signed and has not been notarized by Apple. [Verify the download or build from source](docs/BUILD.md).
2. For local features, run [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev) with your own profile. Open RouteDeck and press **⌘1**. Local history starts when the helper connects.
3. For household routing, use the [optional gateway companion](gateway/README.md) on an existing Mihomo gateway. In **显示 → 设置家庭网关…** enter the management origin. Sign in and return to **⌘4**. You can use the local tools without setting up a gateway.
4. Reserve a device’s IPv4 address on your router. In **设备分流**, compare the observed MAC address, edit the draft and try **试算网站**. Check the preview, apply it, then verify a fresh connection on the device.

RouteDeck supplies no VPN subscription, proxy nodes or routing core. The household features apply to traffic already passing through the configured gateway. [Setup, policy order and limitations](docs/GUIDE.md) · [Privacy and security](SECURITY.md) · [Release notes](docs/RELEASE.md)

---

<a id="中文"></a>

## 简体中文

**电视走影音线路，平板沿用家庭规则，Mac 带去上班也不影响家里的分流。** RouteDeck 把 Clash Verge Rev 和家庭网关放在同一个 Mac 窗口。你可以只调这台电脑，也可以把方案交给独立运行的家庭网关。

![设备列表对照本机草稿、出口来源和网关现有配置](docs/images/devices.png)

[下载 Mac 应用](https://github.com/QiushanHuang/RouteDeck/releases/latest/download/RouteDeck-macOS-arm64.zip) · [校验文件](https://github.com/QiushanHuang/RouteDeck/releases/latest/download/SHA256SUMS.txt) · [深色模式](docs/images/devices-narrow.png) · [构建与测试](docs/BUILD.md)

适用于 Apple 芯片 Mac，最低系统目标为 macOS 13。界面为简体中文。下载包采用本机临时签名，未经 Apple 公证。截图均使用模拟设备和示例流量。

### 第一次打开

- **只管 Mac**。先启动 Clash Verge Rev 并启用自己的订阅。按 ⌘1 看连接，按 ⌘2 编辑本机分流规则。示例规则默认关闭，保存后在 Clash Verge Rev 重新激活订阅。
- **管理全家**。需要一个已接管设备流量的 Mihomo 网关和[配套管理服务](gateway/README.md)。在「显示 → 设置家庭网关…」填写管理页面的根地址。按 ⌘3 登录，再按 ⌘4 管理设备。
- **只改一台设备**。先在路由器固定 IPv4，核对设备地址和名称。点开设备，设置分组、出口或网站例外。从「试算网站」看预计路径，再点「预览变更」。保存草稿只写本机，确认应用后才会更新家庭规则。
- **两端一起切节点**。选择两边的策略组，界面只列出同名候选。确认后立即切换并分别回读。名字相同也可能来自不同的订阅，请先核实来源。

![在仅本机、仅家庭网关和两端一起之间切换](docs/images/nodes.png)

### 更改会影响谁

设备网站例外优先于单台出口，之后依次看设备分组和已管理设备默认值。没有指定出口的流量继续按公共域名和网关基础规则分流。公共域名也可能影响未登记的设备。

「网站规则」支持一次导入全部启用的域名，或只导入勾选项。导入后，后续设备编辑默认保留网关现状。本机进程、订阅、DNS 和 TUN 各自管理。若另一台电脑改过方案，RouteDeck 会暂停覆盖并要求核对。

家庭网关需要持续运行。使用蜂窝网络、绕过网关或由其他设备转发的流量，可能无法单独识别。应用不附带 VPN 服务、订阅或代理内核。

[使用说明](docs/GUIDE.md) · [隐私与安全](SECURITY.md) · [4.0.0 发布说明](docs/RELEASE.md)

## Licensing

The Mac client and local helper are [MIT](LICENSE). The optional [HomeGateway companion](gateway/) is independently distributed under [GPLv3](gateway/LICENSE). See [notices](NOTICE.md) for bundled components.

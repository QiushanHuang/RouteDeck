# Using RouteDeck · 使用说明

[English](#english) · [简体中文](#中文) · [README](../README.md)

<a id="english"></a>
## English

### Local dashboard

Open **⌘1** for recorded connections. The helper groups events by target and stores them locally. Use a search such as `domain:example.org port:443`, save a view, or pin a host to watch recent activity. The snapshot only covers events seen by your local Clash Verge Rev controller. RouteDeck does not capture traffic directly.

**⌘2** opens personal rules. Check the sample rules before enabling them. A domain suffix includes subdomains. An exact domain excludes them. A process name applies to the Mac alone. RouteDeck checks the current global extension script before saving. A nonstandard script is left untouched. The client expects Clash Verge Rev’s local Unix control socket and its `profiles/Script.js` layout. Different builds may need integration work. Keep a separate copy of your profile.

### Gateway

**⌘3** opens the HomeGateway management page. **显示 → 设置家庭网关…** accepts an HTTPS origin or a trusted private HTTP address, for example `http://gateway.local:8080`. Enter the root origin, with no credentials, path or query string. A backup origin should point to the same installation. The panel will not automatically fall back from HTTPS to HTTP. The companion is separate from the raw Mihomo controller.

Read the gateway’s device table after login using **⌘4 → 设备分流**. Device discovery uses the gateway’s observed IPv4 neighbors. The optional **识别设备** action asks Bonjour for names and model identifiers visible on the Mac’s LAN. Sleeping devices, isolated network segments and private Wi-Fi addresses can limit matches. Names can be edited. A MAC check helps spot conflicts at review time. The deployed matcher uses the source IP, so maintain DHCP reservations.

### Work through a change

1. Select **设备分组** and give a media group an exit. Devices with individual exits keep their individual choices. In **设备分流** use the checkboxes for batch selection, or choose a row and enable management for that device.
2. Set a domain exception, for example `video.example.org`. A more specific suffix wins. A device set to reject can still allow an explicit exception. When device routes exist, a direct prefix for reserved IPv4 ranges is installed before device rules.
3. Check **试算网站** to compare stored assignments with the draft. It does not send test traffic or emulate DNS, IP rules or the entire Mihomo configuration.
4. **保存草稿** writes locally. **预览变更** validates the candidate and lists changes. Confirmation reloads the gateway configuration and can interrupt active connections. The app verifies the saved plan. Use a fresh connection to confirm actual egress.
5. To recover, go to **历史与恢复**. Loading a version only stages it. Use the same review process to apply. RouteDeck retains up to twelve local records, subject to a size limit.

If an acknowledgment is lost, use **核对提交**. Do not repeat a write while its result is unknown. Two-end node switching is separate from profile changes. The selectors are changed independently, so a failure can leave different choices. Verify each reported result.

<a id="中文"></a>
## 简体中文

### 切换范围

| 快捷键 | 入口 | 用途 |
| --- | --- | --- |
| ⌘1 | 本机连接 | 按域名、端口、节点筛选，保存看板或关注目标 |
| ⌘2 | 本机规则 | 精确域名、域名后缀和进程名 |
| ⌘3 | 家庭网关 | 登录，查看网关连接，管理订阅、日志和基础规则 |
| ⌘4 | 总览与策略 | 设备、分组、公共域名和历史恢复 |
| ⌘F / ⌘R | 当前页面 | 搜索 / 刷新 |

本机需使用提供控制套接字和 `profiles/Script.js` 全局脚本的 Clash Verge Rev。遇到现有自定义脚本时，应用会阻止覆盖。保存前请单独备份个人配置。

### 家庭分流

1. 通过「显示 → 设置家庭网关…」填写 HomeGateway 管理入口，例如 `http://gateway.local:8080`。请勿填入订阅链接、Mihomo 原始控制地址或密码。备用入口应指向同一服务。自动记住口令需要有效 HTTPS。
2. 在「设备分流」点「识别设备」，核对型号、IP 和 MAC。Bonjour 只能看到同一网络上愿意广播的设备。设备尚未出现时，可以手动添加。设备规则按 IPv4 匹配，务必先在路由器绑定地址。
3. 勾选行用于批量操作。点设备名称进入详情，开启「参与设备分流」。网站例外包含子域名，按更具体的后缀优先。拒绝公网连接的设备也可能通过单独例外访问指定网站。新增设备路由时，保留网段会优先直连。
4. 「试算网站」只推演设备规则和公共域名。预览时检查受影响设备和规则，特别是未登记设备也可能命中的公共域名。确认应用可能打断现有连接。完成后，用实际设备发起新连接，再到网关面板核对。
5. 若提示版本变化，先核对差异。若提交后连接中断，先点「核对提交」。从「历史与恢复」载入的版本先成为草稿，再次确认才会写入网关。历史记录最多十二份，文件较大时可能精简。

原网关「设备」页是旧版白名单。它和逐设备方案互斥。需要逐台设置时，先了解撤销白名单对其他设备的影响。管理地址变化后，确认连接的是同一个家庭，再重新读取方案。

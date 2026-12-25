# Privacy and security · 隐私与安全

RouteDeck is a local administration tool. Treat access to the Mac account and the gateway administrator session as privileged.

- The local helper listens on `127.0.0.1:18765` and reads Clash Verge Rev’s local Unix socket. It records destination metadata such as host, port, route, node and error category. The SQLite history is retained for up to seven days or roughly 120,000 events. The helper can keep recording after the window closes.
- The loopback API validates the Host header and requires the panel origin and a per-process token for writes. Its reads are accessible to local processes. Use it only in a trusted local account. To stop the helper for the current login, quit RouteDeck, then run `launchctl remove com.qiushan.routedeck.helper`. Opening the app can start it again.
- Drafts, device names, addresses, plan history and script backup files are under `~/Library/Application Support/RouteDeck/`. The Mac can update the existing Clash Verge Rev global script after explicit save. Keep a backup. Unknown custom scripts are protected from replacement.
- Connect only to a HomeGateway installation you trust. Gateway origins are configured locally. Automatic sign-in requires HTTPS and stores the password in the local Keychain per origin. Manual HTTP login sends credentials and sessions over unencrypted LAN traffic. Avoid untrusted networks. The optional gateway’s original configuration is not distributed.
- **识别设备** uses local Bonjour advertisements. The match is advisory. Source IP changes, private addresses or devices sharing a connection can cause misidentification.
- When reporting a problem, remove subscription URLs, provider metadata, IP/MAC addresses, device labels, Keychain material, cookies, local scripts and connection logs. Do not post a private configuration in an issue.

本机服务监听回环地址，其他本机进程可读取其面板数据。关闭窗口后仍可能继续采集。记录包括目标域名、端口、出口和错误类型，历史上限约七天或十二万条。草稿与记录位于当前用户的 RouteDeck 应用支持目录。退出应用后可按上面的命令停止记录服务。

仅连接可信管理入口。自动登录只支持 HTTPS，按地址使用本机钥匙串。HTTP 登录的口令与会话会通过未加密的内网连接传输。反馈问题前，请移除真实地址、订阅、口令、脚本、Cookie 和连接历史。

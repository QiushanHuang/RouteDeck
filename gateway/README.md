# HomeGateway companion 1.3.0 · 家庭网关配套服务

This optional GPLv3 component runs on the gateway. The Mac client works independently. See [upstream HomeGateway](https://github.com/QiushanHuang/HomeGateway), [license](LICENSE) and [notices](NOTICE.md).

## What you need

- An existing Linux IPv4 gateway with Mihomo, a working TUN configuration in rule mode and a LAN interface visible to `ip`. Household devices must already route through this gateway.
- A working Mihomo configuration, its data directory and a private local controller compatible with the companion. The adapter expects a controller reachable from the service on loopback without an additional bearer token. Keep protections on existing deployments. Do not expose a raw controller to the LAN or Internet.
- Python 3.11+, PyYAML and a Node 24 build environment for the web UI. The frontend can be built separately and copied with the backend to a compatible host.

This directory provides a manager, not a router image or VPN account. An explicit proxy container alone cannot enforce device-specific policies for household traffic it never sees.

## Prepare an isolated installation

Build from this directory. Keep a verified backup of the current config and service state before connecting to any production installation. Use a dedicated account with access only to the configuration and directories this manager requires.

```sh
npm ci --ignore-scripts
npm run build
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m unittest discover -s backend
.venv/bin/python backend/init_auth.py ./data/auth.json
```

The last command prompts in the terminal and refuses to overwrite an existing file. An existing HomeGateway installation should use its original authentication file and state directory.

## Start the manager

The following example binds only to loopback. Supply your own configuration path and gateway interface IPv4 address. Review all paths and make sure the running Mihomo service accepts that configuration location for reloads.

```sh
.venv/bin/python backend/server.py \
  --bind 127.0.0.1 --port 8080 \
  --gateway-label "${GATEWAY_LAN_IP:?Set gateway interface IPv4}" \
  --config "${MIHOMO_CONFIG:?Set Mihomo configuration path}" \
  --mihomo-bin "${MIHOMO_BIN:?Set Mihomo executable path}" \
  --state "$PWD/data" --auth "$PWD/data/auth.json" \
  --static "$PWD/dist" --upstream http://127.0.0.1:9090 \
  --origin http://127.0.0.1:8080
```

For access from another computer, use a trusted private network and preferably a TLS reverse proxy. Preserve the external Host header and include its exact origin, such as `--origin https://gateway.example.org`. A client setting alone does not grant access. The manager must be running to edit rules. Once saved, rule enforcement is performed by Mihomo.

### Device policy

The native client calls the authenticated `/api/devices`, `/api/rules`, `/api/plan/validate` and `/api/plan/apply` endpoints. The manager keeps an overlay separate from base rules, validates the candidate using the installed core and attempts to restore the previous file if reload fails. The web UI’s legacy device allowlist is mutually exclusive with a RouteDeck plan. Do not enable global mode when depending on device restrictions.

## 中文说明

此目录包含独立运行的管理服务与网页，采用 GPLv3。单独使用 Mac 功能无需安装。家庭分流需要已有的 Linux 网关、正确配置的 Mihomo TUN、规则模式和实际经过该网关的终端流量。不能仅靠在 NAS 开一个网页来接管全家设备。

先备份当前配置与状态，按上面的命令构建网页和 Python 环境。首次部署用 `init_auth.py` 在终端设置密码。已有安装沿用原认证文件和状态目录。示例默认仅监听回环地址。跨设备访问时建议在可信内网使用 HTTPS 反向代理，并为管理服务配置准确的 Host 和 Origin。不要向公网暴露控制端口。

管理服务在应用前校验候选配置，重载失败时尝试恢复旧文件。网页中的设备白名单与 RouteDeck 逐台策略互斥。请先用非关键设备验证新连接的实际出口。

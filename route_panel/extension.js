function main(config) {
  const group = "RouteDeck · VPN";
  const proxyTypes = /^(ss|ssr|vmess|vless|trojan|hysteria|hysteria2|tuic|wireguard|snell|anytls|ssh|http|socks5|juicity|mieru|masque|trusttunnel|sudoku)$/i;
  const metadata = /剩余流量|流量剩余|流量重置|下次重置|套餐到期|订阅到期|官网|官网地址|请更新订阅|不通.*更新|更新订阅|expire at|remaining traffic/i;
  const managed = personalRules.filter(rule => rule.enabled);
  const groups = (config["proxy-groups"] || []).filter(item => item.name !== group);
  const nodes = (config.proxies || [])
    .filter(item => proxyTypes.test(item.type) && !metadata.test(item.name))
    .map(item => item.name);
  const providers = Object.keys(config["proxy-providers"] || {});
  const hasVpn = nodes.length > 0 || providers.length > 0;

  if (managed.some(rule => rule.route === "vpn") && hasVpn) {
    const selector = { name: group, type: "select" };
    if (nodes.length) selector.proxies = [...new Set(nodes)];
    if (providers.length) selector.use = providers;
    groups.push(selector);
  }

  const types = { suffix: "DOMAIN-SUFFIX", domain: "DOMAIN", process: "PROCESS-NAME" };
  const priority = managed.map(rule => {
    const policy = rule.route === "direct" ? "DIRECT" : hasVpn ? group : "REJECT";
    return [types[rule.kind], rule.value, policy].join(",");
  });
  const marker = /^DOMAIN,routedeck-panel-[a-f0-9]{20}\.invalid,REJECT$/;
  priority.push("DOMAIN," + personalRevision + ",REJECT");
  const previous = (config.rules || []).filter(rule => !priority.includes(rule) && !marker.test(rule));
  config.rules = priority.concat(previous);
  config["proxy-groups"] = groups;

  return config;
}

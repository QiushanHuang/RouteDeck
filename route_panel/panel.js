"use strict";

const $ = id => document.getElementById(id);
const routeLabels = { direct: "直连", vpn: "VPN", other: "未确认", failed: "失败" };
const errorLabels = { dns: "DNS 解析", timeout: "连接超时", tls: "TLS 握手", refused: "连接被拒", rejected: "策略拒绝", other: "其他错误" };
const modeLabels = { rule: "规则模式", global: "全局模式", direct: "直连模式" };
const kinds = { suffix: "含子域名", domain: "精确域名", process: "进程" };
const defaultFilters = { minutes: 60, route: "all", q: "", noise: false, sort: "recent", preset: "all" };
const filterIds = { minutes: "minutes", route: "route-filter", q: "history-search", noise: "noise", sort: "sort", preset: "preset" };
const minuteLabels = { 15: "最近 15 分钟", 60: "最近 1 小时", 1440: "最近 24 小时", 10080: "最近 7 天" };
const timeOnly = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const dayAndTime = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const num = value => Number(value || 0).toLocaleString("zh-CN");

let state;
let stateRequest = 0;
let prefs;
let selectedBoard = null;
let editingBoard = false;
let prefsBusy = false;
let filters = { ...defaultFilters };
let view;
let viewRequest = 0;
let activityRequest = 0;
let stopSearch;
let detail;
let detailRequest = 0;
let watchNodes = new Map();
const switching = new Set();
let rules = [];
let dirty = false;
let editing = -1;
let busy = false;
let stale = false;
let noticeTimer;

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function button(className, value, action, label) {
  const node = element("button", className, value);
  node.type = "button";
  if (label) node.setAttribute("aria-label", label);
  node.addEventListener("click", action);
  return node;
}

function notify(message) {
  clearTimeout(noticeTimer);
  const notice = $("notice");
  (document.querySelector("dialog[open]") || document.body).append(notice);
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = setTimeout(() => { $("notice").hidden = true; }, 4500);
}

async function api(path, payload) {
  if (payload !== undefined && !state?.token) throw new Error("本机面板正在连接，请稍后再试。");
  const options = payload === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Panel-Token": state.token },
    body: JSON.stringify(payload)
  };
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "面板请求失败。");
  return data;
}

function stamp(epoch, wide = false) {
  if (epoch == null) return "—";
  return (wide ? dayAndTime : timeOnly).format(new Date(epoch * 1000));
}

function timeCell(epoch, wide = false) {
  const result = element("td", "caption", stamp(epoch, wide));
  if (epoch != null) result.title = new Date(epoch * 1000).toLocaleString("zh-CN");
  return result;
}

function routeBadge(route, text) {
  return element("span", "badge " + route, text ?? routeLabels[route]);
}

function setPager(prefix, page, pageSize, total) {
  const range = prefix === "view" ? "page-range" : "event-range";
  const first = total ? (page - 1) * pageSize + 1 : 0;
  const last = Math.min(total, page * pageSize);
  $(range).textContent = total ? num(first) + "–" + num(last) + " / " + num(total) : "共 0 条";
  $(prefix + "-prev").disabled = page <= 1;
  $(prefix + "-next").disabled = last >= total;
}

function writeFilters(next) {
  filters = { ...defaultFilters, ...next };
  for (const [key, id] of Object.entries(filterIds)) {
    if (key === "noise") $(id).checked = filters.noise === true || filters.noise === "1" || filters.noise === 1;
    else $(id).value = filters[key];
  }
  filters.noise = $("noise").checked;
  filters.minutes = Number($("minutes").value);
}

function readFilters() {
  return {
    minutes: Number($("minutes").value), route: $("route-filter").value, q: $("history-search").value.trim(),
    noise: $("noise").checked, sort: $("sort").value, preset: $("preset").value,
  };
}

function filterParams(current, snapshot, page = 1) {
  const params = new URLSearchParams({ ...current, noise: Number(current.noise), page });
  if (snapshot) {
    params.set("anchor", snapshot.at);
    params.set("seq", snapshot.seq);
  }
  return params;
}

function currentBoard() {
  return prefs?.boards.find(board => board.id === selectedBoard);
}

function renderBoardHeader() {
  const board = currentBoard();
  $("board-title").textContent = board?.name ?? "总览";
  $("manage-board").hidden = !board;
  $("manage-board").disabled = prefsBusy;
  $("save-board-filter").hidden = !board || Object.keys(defaultFilters).every(key => board.filters[key] === filters[key]);
  $("save-board-filter").disabled = prefsBusy;
  $("add-board").disabled = !prefs || prefsBusy;
  $("add-pin").disabled = !prefs || prefsBusy;
}

function renderBoards() {
  const list = document.createDocumentFragment();
  const boards = [{ id: null, name: "总览" }, ...(prefs?.boards || [])];
  boards.forEach(board => {
    const selected = board.id === selectedBoard;
    const item = button("board" + (selected ? " active" : ""), "", () => selectBoard(board.id));
    item.append(element("span", "board-name", board.name));
    item.title = board.name;
    if (selected) item.setAttribute("aria-current", "true");
    list.append(item);
  });
  $("boards").replaceChildren(list);
  renderBoardHeader();
}

function selectBoard(id) {
  if (id === selectedBoard) return;
  clearTimeout(stopSearch);
  selectedBoard = id;
  writeFilters(currentBoard()?.filters ?? defaultFilters);
  renderBoards();
  loadView();
}

function renderWatches() {
  watchNodes = new Map();
  const list = document.createDocumentFragment();
  for (const host of prefs?.pins || []) {
    const row = element("div", "watch-item");
    const open = button("watch-button", "", () => openTarget(host, true));
    const label = element("span", "watch-host", host);
    label.title = host;
    const status = element("span", "watch-status", "等待记录");
    open.append(label, status);
    const remove = button("icon", "×", () => changePin(host, false), "取消关注 " + host);
    remove.title = "取消关注 " + host;
    row.append(open, remove);
    list.append(row);
    watchNodes.set(host, status);
  }
  if (!watchNodes.size) list.append(element("p", "secondary-text", prefs ? "暂无关注目标" : "正在读取关注目标"));
  $("watch-list").replaceChildren(list);
}

async function loadPrefs() {
  try {
    prefs = await api("/api/boards");
    if (selectedBoard && !currentBoard()) {
      selectedBoard = null;
      writeFilters(defaultFilters);
      if (view) loadView();
    }
    renderBoards();
    renderWatches();
    renderPinStars();
    updatePinButton();
    updateActivity();
  } catch (error) {
    $("watch-list").replaceChildren(element("p", "secondary-text", "关注目标暂不可用"));
    notify(error.message);
  }
}

async function editPrefs(update) {
  if (prefsBusy) return false;
  prefsBusy = true;
  renderBoardHeader();
  updatePinButton();
  $("accept-board").disabled = $("delete-board").disabled = $("accept-pin").disabled = true;
  try {
    const fresh = await api("/api/boards");
    update(fresh);
    prefs = await api("/api/boards", fresh);
    return true;
  } catch (error) {
    notify(error.message);
    return false;
  } finally {
    prefsBusy = false;
    $("accept-board").disabled = $("delete-board").disabled = $("accept-pin").disabled = false;
    renderBoardHeader();
    updatePinButton();
  }
}

function showBoardEditor(isExisting) {
  const board = currentBoard();
  editingBoard = isExisting && Boolean(board);
  $("board-name").value = editingBoard ? board.name : "";
  $("board-dialog-title").textContent = editingBoard ? "管理看板" : "新建看板";
  $("board-dialog-help").hidden = editingBoard;
  $("delete-board").hidden = !editingBoard;
  $("accept-board").textContent = editingBoard ? "保存名称" : "创建看板";
  $("board-dialog").showModal();
}

async function saveBoardName(event) {
  event.preventDefault();
  const name = $("board-name").value.trim();
  if (!name) { notify("请输入看板名称。"); return; }
  const id = editingBoard ? selectedBoard : "board-" + Date.now().toString(16) + Math.random().toString(16).slice(2, 8);
  const savedFilters = readFilters();
  const ok = await editPrefs(fresh => {
    if (editingBoard) {
      const board = fresh.boards.find(item => item.id === id);
      if (!board) throw new Error("该看板已被移除。");
      board.name = name;
    } else {
      fresh.boards.push({ id, name, filters: savedFilters });
    }
  });
  if (!ok) return;
  selectedBoard = id;
  $("board-dialog").close();
  renderBoards();
}

async function saveBoardFilters() {
  const id = selectedBoard;
  const savedFilters = readFilters();
  if (await editPrefs(fresh => {
    const board = fresh.boards.find(item => item.id === id);
    if (!board) throw new Error("该看板已被移除。");
    board.filters = savedFilters;
  })) {
    renderBoards();
    notify("已保存当前筛选。");
  }
}

async function deleteBoard() {
  const id = selectedBoard;
  if (!await editPrefs(fresh => { fresh.boards = fresh.boards.filter(board => board.id !== id); })) return;
  $("board-dialog").close();
  selectBoard(null);
}

function updatePinButton() {
  const pinned = prefs?.pins.includes(detail?.host);
  $("target-pin").textContent = pinned ? "取消关注" : "关注目标";
  $("target-pin").disabled = !detail || !prefs || prefsBusy;
}

function renderPinStars() {
  document.querySelectorAll("#targets-body .target-name").forEach(row => {
    const pinned = prefs?.pins.includes(row.dataset.host);
    const star = row.querySelector(".target-star");
    if (star) star.hidden = !pinned;
  });
}

async function changePin(host, add) {
  if (!host) return false;
  const ok = await editPrefs(fresh => {
    if (add && !fresh.pins.includes(host)) fresh.pins.push(host);
    if (!add) fresh.pins = fresh.pins.filter(label => label !== host);
  });
  if (ok) {
    renderWatches();
    renderPinStars();
    updatePinButton();
    updateActivity();
  }
  return ok;
}

function renderSummary(summary) {
  $("count-targets").textContent = num(summary.targets);
  $("count-events").textContent = num(summary.events);
  Object.keys(routeLabels).forEach((route, index) => {
    $("count-" + route).textContent = num(summary[route]);
    $("segments").children[index].style.width = (summary.events ? 100 * summary[route] / summary.events : 0) + "%";
  });
}

function renderView(data) {
  renderSummary(data.summary);
  $("snapshot-time").textContent = "快照 " + stamp(data.snapshot.at);
  $("snapshot-time").title = new Date(data.snapshot.at * 1000).toLocaleString("zh-CN");
  const fragment = document.createDocumentFragment();
  for (const item of data.rows) {
    const row = element("tr");
    const name = element("div", "target-name");
    name.dataset.host = item.host;
    const link = button("target-link", item.host, () => openTarget(item.host));
    link.title = item.host;
    const star = element("span", "target-star", "★");
    star.title = "已关注";
    star.hidden = !prefs?.pins.includes(item.host);
    name.append(link, star);
    const first = element("td");
    first.append(name);
    row.append(first);
    for (const type of ["events", "direct", "vpn", "other", "failed"]) {
      const cell = element("td");
      const value = item[type];
      cell.append(element("span", "cell-number " + type + (value ? "" : " zero"), value ? num(value) : "—"));
      row.append(cell);
    }
    row.append(timeCell(item.last, filters.minutes > 1440));
    fragment.append(row);
  }
  $("targets-body").replaceChildren(fragment);
  $("target-scroll").scrollTop = 0;
  $("targets-empty").hidden = Boolean(data.rows.length);
  $("targets-empty").textContent = "没有符合当前筛选的目标。";
  setPager("view", data.page, data.pageSize, data.summary.targets);
  const { oldest, retentionDays, maxRecords } = data.coverage;
  $("coverage").textContent = "本机保留最多 " + num(retentionDays) + " 天或 " + num(maxRecords) + " 条" +
    (oldest ? " · 最早记录 " + stamp(oldest, true) : "");
}

function paintFilters() {
  for (const metric of document.querySelectorAll(".metric[data-route]")) {
    metric.setAttribute("aria-pressed", String(metric.dataset.route === filters.route));
  }
  renderBoardHeader();
}

async function loadView({ refresh = false, page = 1, anchor = view?.snapshot } = {}) {
  const request = ++viewRequest;
  ++activityRequest;
  const params = filterParams(filters, refresh ? null : anchor, page);
  $("refresh-view").disabled = true;
  $("target-scroll").setAttribute("aria-busy", "true");
  paintFilters();
  try {
    const data = await api("/api/view?" + params);
    if (request !== viewRequest) return;
    view = data;
    renderView(data);
    updateActivity();
  } catch (error) {
    if (request !== viewRequest) return;
    if (view) notify(error.message);
    else $("targets-empty").textContent = error.message;
  } finally {
    if (request === viewRequest) {
      $("refresh-view").disabled = false;
      $("target-scroll").removeAttribute("aria-busy");
    }
  }
}

function applyFilters(force = false) {
  clearTimeout(stopSearch);
  const current = readFilters();
  if (!force && view && Object.keys(defaultFilters).every(key => current[key] === filters[key])) return;
  filters = current;
  loadView({ refresh: force });
}

async function updateActivity() {
  if (!view || $("connections").hidden || document.hidden) return;
  const request = ++activityRequest;
  const params = filterParams(filters, view.snapshot);
  try {
    const data = await api("/api/activity?" + params);
    if (request !== activityRequest) return;
    const pending = $("pending-count");
    const events = data.pending.events;
    const targets = data.pending.targets;
    const status = data.storageError ? "本机记录存储异常" : data.recording ? "暂无新事件" : "等待 Mihomo 日志";
    pending.textContent = events ? num(events) + " 条新事件 · " + num(targets) + " 个目标" : status;
    pending.classList.toggle("has-pending", Boolean(events));
    const observed = new Map(data.watches.map(item => [item.host, item]));
    for (const [host, node] of watchNodes) {
      const item = observed.get(host);
      let text = "暂无事件";
      if (item?.events) {
        text = Object.keys(routeLabels).filter(route => item[route]).map(route => routeLabels[route] + " " + num(item[route])).join(" · ");
      }
      if (node.textContent !== text) node.textContent = text;
      node.classList.toggle("failure", Boolean(item?.failed));
      node.title = item?.last ? "最近 " + stamp(item.last, true) : "";
    }
  } catch {
    if (request !== activityRequest) return;
    $("pending-count").textContent = "记录器未连接";
    $("pending-count").classList.remove("has-pending");
  }
}

function detailRow(record, aggregate) {
  const row = element("tr");
  const port = element("td", "mono", record.port);
  port.append(element("span", "detail-detail", record.network));
  const out = element("td");
  const failed = record.outcome === "failed";
  out.append(routeBadge(failed ? "failed" : record.route, failed ? errorLabels[record.error_kind] || "失败" : undefined));
  if (record.chain) {
    out.append(element("span", "detail-detail" + (failed ? " attempt" : ""), (failed ? "尝试出口 " : "") + record.chain));
  }
  row.append(port, out, element("td", "mono", record.rule || "—"));
  if (aggregate) row.append(element("td", "cell-number", num(record.events)));
  row.append(timeCell(aggregate ? record.last : record.at, detail.minutes > 1440));
  return row;
}

function showDetailMode(mode) {
  if (detail) detail.mode = mode;
  const data = detail?.data;
  const rows = mode === "paths" ? data?.paths : data?.rows;
  $("paths-table").hidden = mode !== "paths" || !rows?.length;
  $("events-table").hidden = mode !== "events" || !rows?.length;
  $("events-footer").hidden = mode !== "events" || !rows?.length;
  $("detail-empty").hidden = Boolean(rows?.length);
  $("show-paths").setAttribute("aria-pressed", String(mode === "paths"));
  $("show-events").setAttribute("aria-pressed", String(mode === "events"));
  $("target-scroll-detail").scrollTop = 0;
}

function renderDetail(data) {
  const { summary, paths, rows, page, pageSize } = data;
  $("paths-body").replaceChildren(...paths.map(path => detailRow(path, true)));
  $("events-body").replaceChildren(...rows.map(record => detailRow(record, false)));
  const badges = [routeBadge("other", num(summary.events) + " 条事件")];
  for (const [route, label] of Object.entries(routeLabels)) {
    if (summary[route]) badges.push(routeBadge(route, label + " " + num(summary[route])));
  }
  $("target-counts").replaceChildren(...badges);
  $("target-context").textContent = minuteLabels[detail.minutes] + " · 截至 " + stamp(data.snapshot.at);
  $("detail-empty").textContent = "该目标在这段时间内没有记录。";
  setPager("event", page, pageSize, summary.events);
  showDetailMode(detail.mode);
}

async function loadDetail(page = 1) {
  const request = ++detailRequest;
  const { host, snapshot, minutes } = detail;
  const params = new URLSearchParams({ host, minutes, page });
  if (snapshot) {
    params.set("anchor", snapshot.at);
    params.set("seq", snapshot.seq);
  }
  try {
    const data = await api("/api/target?" + params);
    if (request !== detailRequest || !$("target-dialog").open) return;
    detail.snapshot = data.snapshot;
    detail.data = data;
    renderDetail(data);
  } catch (error) {
    if (request !== detailRequest) return;
    $("detail-empty").hidden = false;
    $("detail-empty").textContent = error.message;
  }
}

function openTarget(host, live = false) {
  detail = { host, snapshot: live ? null : view?.snapshot, minutes: live ? 15 : filters.minutes, mode: "paths" };
  $("target-title").textContent = host;
  $("target-context").textContent = "";
  $("target-counts").replaceChildren();
  $("paths-body").replaceChildren();
  $("events-body").replaceChildren();
  $("detail-empty").textContent = "正在读取目标记录…";
  updatePinButton();
  showDetailMode("paths");
  $("target-dialog").showModal();
  loadDetail();
}

function focusTarget() {
  const { host, minutes, snapshot } = detail;
  $("target-dialog").close();
  clearTimeout(stopSearch);
  writeFilters({ ...filters, minutes, q: "host:" + host, route: "all", preset: "all", noise: true });
  loadView({ anchor: snapshot });
  $("history-search").focus();
}

function renderNode(groupName, group) {
  const input = $("node-" + groupName);
  $("group-" + groupName).textContent = group?.name ?? "当前没有可用的策略组";
  const nodes = group?.nodes?.length ? group.nodes : [group?.selected || ""];
  const key = JSON.stringify(nodes);
  if (input.dataset.options !== key) {
    input.replaceChildren(...nodes.map(name => new Option(name || "暂无选项", name)));
    input.dataset.options = key;
  }
  if (!switching.has(groupName)) input.value = group?.selected ?? "";
  input.disabled = switching.has(groupName) || !group?.select || !group?.nodes?.length;
}

function renderRuntime(core) {
  const online = Boolean(core?.online);
  const warning = online && (core.tun === false || core.mode !== "rule");
  $("core-dot").classList.toggle("ready", online && !warning);
  $("core-dot").classList.toggle("warning", warning);
  $("core-status").textContent = online ? (modeLabels[core.mode] || core.mode || "Mihomo 在线") +
    (core.tun === true ? " · TUN 开启" : core.tun === false ? " · TUN 关闭" : "") : "Mihomo 未连接";
  const messages = [];
  if (online && core.mode !== "rule") messages.push("当前未使用规则模式，分流规则暂不参与匹配。");
  if (online && core.tun === false) messages.push("TUN 已关闭，部分应用连接可能不会出现在记录中。");
  if (!online) messages.push("正在等待 Clash Verge。");
  $("proxy-warning").textContent = messages.join(" ");
  $("proxy-warning").hidden = !messages.length;
  renderNode("default", core?.default);
  renderNode("personal", core?.personal ?? (core?.nodes?.length
    ? { name: "RouteDeck · VPN", selected: core.selected, nodes: core.nodes, select: true } : null));
}

function setStatus() {
  const core = state?.core;
  renderRuntime(core);
  const status = $("rule-status");
  const applied = state?.installed && core?.applied && core.mode === "rule";
  status.classList.toggle("pending", dirty || !applied || stale);
  if (stale) status.textContent = "脚本已在别处更新。请刷新页面以读入最新规则。";
  else if (!state?.writable) status.textContent = state?.reason || "正在读取全局脚本";
  else if (dirty) status.textContent = "有未保存的更改。";
  else if (!state.installed) status.textContent = "保存后，在 Clash Verge 的订阅页点击「重新激活订阅」。";
  else if (!core?.online) status.textContent = "规则已保存。连接 Clash 后可核对加载状态。";
  else if (core.mode !== "rule") status.textContent = "请在 Clash Verge 切换到规则模式。";
  else if (!core.applied) status.textContent = "规则已保存。在 Clash Verge 的订阅页点击「重新激活订阅」。";
  else status.textContent = "当前订阅已加载这些规则。";
  $("save-rules").disabled = busy || stale || !state?.writable || !(dirty || !state.installed);
  $("add-rule").disabled = busy || stale || !state?.writable;
}

function renderRules() {
  const query = $("rule-search").value.trim().toLowerCase();
  const list = document.createDocumentFragment();
  $("rule-count").textContent = num(rules.filter(rule => rule.enabled).length) + " 条启用 · 从上到下匹配";
  const locked = busy || stale || !state?.writable;
  rules.forEach((rule, index) => {
    if (!(rule.label + " " + rule.value).toLowerCase().includes(query)) return;
    const row = element("div", "rule" + (rule.enabled ? "" : " disabled"));
    const description = element("div");
    description.append(element("div", "rule-value", rule.value), element("span", "rule-meta", rule.label + " · " + kinds[rule.kind]));
    const actions = element("div", "rule-buttons");
    const up = button("icon", "↑", () => moveRule(index, -1), "上移 " + rule.value);
    const down = button("icon", "↓", () => moveRule(index, 1), "下移 " + rule.value);
    const edit = button("button plain small", "编辑", () => openEditor(index), "编辑 " + rule.value);
    up.disabled = locked || index === 0;
    down.disabled = locked || index === rules.length - 1;
    edit.disabled = locked;
    actions.append(up, down, edit);
    row.append(description, rule.enabled ? routeBadge(rule.route) : routeBadge("other", "停用"), actions);
    list.append(row);
  });
  if (!list.children.length) list.append(element("p", "empty", query ? "没有匹配的规则" : "还没有规则"));
  $("rule-list").replaceChildren(list);
  setStatus();
}

function updateRules() {
  const saved = state.rules;
  dirty = rules.length !== saved.length || rules.some((rule, index) =>
    ["label", "kind", "value", "route", "enabled"].some(field => rule[field] !== saved[index][field])
  );
  renderRules();
}

function moveRule(index, offset) {
  const [rule] = rules.splice(index, 1);
  rules.splice(index + offset, 0, rule);
  updateRules();
}

function openEditor(index) {
  editing = index;
  const rule = rules[index] || { label: "", kind: "suffix", value: "", route: "direct", enabled: true };
  $("editor-title").textContent = index < 0 ? "添加规则" : "编辑规则";
  $("accept-rule").textContent = index < 0 ? "添加到列表" : "更新规则";
  $("delete-rule").hidden = index < 0;
  for (const field of ["label", "kind", "value", "route"]) $("rule-" + field).value = rule[field];
  $("rule-enabled").checked = rule.enabled;
  $("rule-value").setCustomValidity("");
  $("rule-value").placeholder = rule.kind === "process" ? "Microsoft Outlook" : "example.com";
  $("editor").showModal();
}

async function loadState() {
  const request = ++stateRequest;
  try {
    const data = await api("/api/state");
    if (request !== stateRequest || busy) return;
    if ((dirty || $("editor").open) && data.revision !== state?.revision) {
      const changed = !stale;
      stale = true;
      state = { ...state, core: data.core, token: data.token };
      if (changed) renderRules();
      else setStatus();
      return;
    }
    const updated = data.revision !== state?.revision;
    state = data;
    if (!dirty && updated) {
      rules = data.rules.map(rule => ({ ...rule }));
      stale = false;
      renderRules();
    } else {
      setStatus();
    }
  } catch {
    if (request !== stateRequest) return;
    $("core-status").textContent = "本机面板未连接";
    $("core-dot").classList.remove("ready", "warning");
  }
}

async function saveRules() {
  busy = true;
  renderRules();
  try {
    const data = await api("/api/rules", { rules, revision: state.revision });
    state = { ...state, ...data, core: { ...state.core, applied: false } };
    rules = data.rules.map(rule => ({ ...rule }));
    dirty = false;
    notify("已保存到全局扩展脚本。");
  } catch (error) {
    notify(error.message);
  } finally {
    busy = false;
    renderRules();
    await loadState();
  }
}

async function updateNode(group, name) {
  switching.add(group);
  $("node-" + group).disabled = true;
  try {
    await api("/api/node", { group, name });
    await loadState();
    notify("已选择 " + name + "。");
  } catch (error) {
    await loadState();
    notify(error.message);
  } finally {
    switching.delete(group);
    renderRuntime(state?.core);
  }
}

function syncTab() {
  const showRules = location.hash === "#rules";
  $("connections").hidden = showRules;
  $("rules").hidden = !showRules;
  $("nav-connections").toggleAttribute("aria-current", !showRules);
  $("nav-rules").toggleAttribute("aria-current", showRules);
  $(showRules ? "nav-rules" : "nav-connections").setAttribute("aria-current", "page");
  if (!showRules && !view) loadView();
  else if (!showRules) updateActivity();
}

$("filters").addEventListener("submit", event => { event.preventDefault(); applyFilters(); });
$("history-search").addEventListener("input", event => {
  if (event.isComposing) return;
  clearTimeout(stopSearch);
  stopSearch = setTimeout(applyFilters, 220);
});
for (const id of ["minutes", "route-filter", "sort", "preset", "noise"]) {
  $(id).addEventListener("change", () => applyFilters());
}
document.querySelectorAll(".metric[data-route]").forEach(item => item.addEventListener("click", () => {
  const route = item.dataset.route;
  $("route-filter").value = route === filters.route ? "all" : route;
  applyFilters();
}));
$("refresh-view").addEventListener("click", () => applyFilters(true));
$("view-prev").addEventListener("click", () => loadView({ page: view.page - 1 }));
$("view-next").addEventListener("click", () => loadView({ page: view.page + 1 }));
$("show-search-help").addEventListener("click", () => $("search-help").showModal());
$("target-pin").addEventListener("click", () => changePin(detail.host, !prefs.pins.includes(detail.host)));
$("target-focus").addEventListener("click", focusTarget);
$("show-paths").addEventListener("click", () => showDetailMode("paths"));
$("show-events").addEventListener("click", () => showDetailMode("events"));
$("event-prev").addEventListener("click", () => loadDetail(detail.data.page - 1));
$("event-next").addEventListener("click", () => loadDetail(detail.data.page + 1));
$("target-dialog").addEventListener("close", () => { ++detailRequest; detail = undefined; });
$("add-board").addEventListener("click", () => showBoardEditor(false));
$("manage-board").addEventListener("click", () => showBoardEditor(true));
$("board-form").addEventListener("submit", saveBoardName);
$("save-board-filter").addEventListener("click", saveBoardFilters);
$("delete-board").addEventListener("click", deleteBoard);
$("add-pin").addEventListener("click", () => {
  $("pin-host").value = "";
  $("pin-dialog").showModal();
});
$("pin-form").addEventListener("submit", async event => {
  event.preventDefault();
  const host = $("pin-host").value.trim();
  if (await changePin(host, true)) $("pin-dialog").close();
});
document.querySelectorAll("[data-close]").forEach(control => control.addEventListener("click", () => $(control.dataset.close).close()));
$("show-proxy").addEventListener("click", () => { $("proxy-dialog").showModal(); loadState(); });
for (const group of ["default", "personal"]) {
  $("node-" + group).addEventListener("change", event => updateNode(group, event.target.value));
}
document.querySelectorAll("[data-open-verge]").forEach(control => control.addEventListener("click", async () => {
  try { await api("/api/open-verge", {}); } catch (error) { notify(error.message); }
}));
$("add-rule").addEventListener("click", () => openEditor(-1));
$("delete-rule").addEventListener("click", () => {
  rules.splice(editing, 1);
  $("editor").close();
  updateRules();
});
$("rule-kind").addEventListener("change", () => {
  $("rule-value").placeholder = $("rule-kind").value === "process" ? "Microsoft Outlook" : "example.com";
  $("rule-value").setCustomValidity("");
});
$("rule-value").addEventListener("input", () => $("rule-value").setCustomValidity(""));
$("rule-form").addEventListener("submit", event => {
  event.preventDefault();
  const rule = { enabled: $("rule-enabled").checked };
  for (const field of ["label", "kind", "value", "route"]) rule[field] = $("rule-" + field).value.trim();
  const key = value => value.toLowerCase().replace(/\.+$/, "");
  if (rules.some((item, index) => index !== editing && item.kind === rule.kind && key(item.value) === key(rule.value))) {
    $("rule-value").setCustomValidity("这个匹配条件已存在");
    $("rule-value").reportValidity();
    return;
  }
  if (editing < 0) rules.push(rule);
  else rules[editing] = rule;
  $("editor").close();
  updateRules();
});
$("rule-search").addEventListener("input", renderRules);
$("save-rules").addEventListener("click", saveRules);
window.addEventListener("hashchange", syncTab);
window.addEventListener("beforeunload", event => {
  if (dirty) event.preventDefault();
});
document.addEventListener("keydown", event => {
  if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey ||
      event.target.closest("input,button,textarea,select,[contenteditable]") || document.querySelector("dialog[open]")) return;
  event.preventDefault();
  $($("rules").hidden ? "history-search" : "rule-search").focus();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) { loadState(); updateActivity(); }
});
writeFilters(defaultFilters);
loadState();
loadPrefs();
syncTab();
setInterval(() => { if (!document.hidden) loadState(); }, 12000);
setInterval(updateActivity, 8000);

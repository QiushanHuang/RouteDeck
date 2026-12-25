"use strict";

// A selector change is immediate, independent of saved routing plans.
// No access to UI state: all reads/writes go through the injected native bridge.
(function (root) {
  const label = {home:"家庭网关", mac:"本机"};
  const scopes = {home:["home"], mac:["mac"], both:["home","mac"]};
  const builtins = new Set(["DIRECT","REJECT","REJECT-DROP","PASS","PASS-RULE","GLOBAL","COMPATIBLE"]);
  const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
  const isName = value => typeof value === "string" && value.trim().length > 0;
  const active = mode => !mode || String(mode).toLowerCase() === "rule";
  const unique = values => Array.isArray(values) ? [...new Set(values.filter(isName))] : [];

  function inspect(side, data, request) {
    const both = request.scope === "both";
    if (side === "home") {
      if (!data?.online) throw Error("家庭网关内核未连接");
      if (!active(data.mode) || !active(data.devices?.mode)) throw Error("请先将家庭网关切回规则模式");
      const revision = data.rules?.revision;
      if (revision && [data.stateRevision,data.devices?.revision].some(r => r && r !== revision)) {
        throw Error("网关状态与配置版本不同，请刷新");
      }
      const group = data.groups?.find(g => g.name === request.group);
      if (!isName(group?.name) || group.type !== "Selector" || !data.rules?.targets?.includes(group.name)) {
        throw Error("请选择可手动切换的家庭策略组");
      }
      let choices = unique(group.all);
      if (both) {
        const nodes = new Set(unique(data.nodes));
        choices = choices.filter(n => nodes.has(n) && !builtins.has(n));
      }
      return {group:group.name, current:group.now, choices, all:unique(group.all),
        revision, at:Number.isFinite(data.at) ? data.at : null};
    }
    const core = data?.core;
    if (!core?.online) throw Error("本机 Clash 内核未连接");
    if (!active(core.mode)) throw Error("请先将本机 Clash 切回规则模式");
    if (!["personal","default"].includes(request.local)) throw Error("请选择本机策略组");
    const group = core[request.local];
    if (!isName(group?.name) || !group.select) throw Error("所选本机策略组不可手动切换");
    const all = unique(group.nodes);
    const choices = both ? all.filter(n => !builtins.has(n) && n !== core.personal?.name && n !== core.default?.name) : all;
    return {group:group.name, current:group.selected, choices, all, revision:data.revision};
  }

  function inspectRequest({scope,home,mac,group,local="personal"}) {
    if (!Object.hasOwn(scopes,scope)) throw Error("请选择切换范围");
    const sides = scopes[scope];
    const views = {};
    for (const side of sides) {
      const v = inspect(side,side === "home" ? home : mac,{scope,group,local});
      if (!isName(v.current)) throw Error(label[side]+"当前选择未知，请刷新");
      views[side] = v;
    }
    const allowed = new Set(views.mac?.choices);
    const choices = scope === "both" ? views.home.choices.filter(n => allowed.has(n)) : views[scope].choices;
    return {views,choices,sides};
  }

  function options(request) {
    try { return inspectRequest(request).choices; }
    catch { return []; }
  }

  function prepare(request) {
    const {views,choices,sides} = inspectRequest(request);
    const {scope,name,local="personal"} = request;
    if (!choices.includes(name)) throw Error("目标已不在所选策略组中，请重新选择");
    const plan = {scope,name,local,group:views.home?.group,home:null,mac:null,changed:false};
    for (const side of sides) {
      const {group,current,revision,at} = views[side];
      plan[side] = Object.freeze({group,from:current,revision,at});
      if (current !== name) plan.changed = true;
    }
    return Object.freeze(plan);
  }

  async function invoke(call, op, data) {
    const result = await call(op,data);
    if (result?.error) throw Object.assign(Error(result.error),{status:result.status});
    return result;
  }

  // Gateway /state is cached. Compare server-side sample timestamps only, to
  // avoid requiring the Mac and gateway clocks to agree. Never retry a write.
  async function readHome(call, since, wait, preflight) {
    if (since == null) await wait(2300);
    for (const ms of [0,500,900,1300,1700]) {
      if (ms) await wait(ms);
      const data = await invoke(call,"snapshot");
      if (!data?.online) throw Error("家庭网关内核未连接");
      // An open confirmation may predate several samples. The very first
      // read can already be newer than the dialog, yet still miss an edit
      // made just before the user clicked. Wait for a new heartbeat.
      if (preflight && !ms && since != null && Number.isFinite(data.at)) {
        since = Math.max(since,data.at);
      }
      if (since != null && !(Number.isFinite(data.at) && data.at > since)) continue;
      if (data.stateRevision && data.rules?.revision && data.stateRevision !== data.rules.revision) continue;
      return data;
    }
    throw Error("网关尚未返回新状态，请稍后刷新");
  }

  // A transport error does not tell us whether a write occurred. Only a
  // definite rejection can allow compensation, never a timeout or a 5xx.
  async function write(call,op,data) {
    try {
      const reply = await invoke(call,op,data);
      return {ack: op === "select" ? reply?.selected === data.node : reply?.ok === true};
    } catch (e) {
      return {ack:false,rejected:[400,401,403,404,409,422,429].includes(e?.status)};
    }
  }

  async function execute(call,plan,{wait=sleep}={}) {
    const sides = scopes[plan.scope];
    const view = {};
    let stamp = plan.home?.at;
    const current = side => view[side]?.current ?? null;
    const aligned = () => sides.every(side => current(side) === plan.name);
    const outcome = (status,text) => {
      const result = {status,ok:status==="success" || status==="unchanged",home:null,mac:null};
      const detail = sides.map(side => {
        const {from,group} = plan[side];
        result[side] = {group,from,current:current(side)};
        return label[side]+" · "+group+" → "+(current(side) ?? "未确认");
      });
      result.message = [text,...detail].join("。");
      return result;
    };
    async function observe(preflight=false) {
      const errors = [];
      // Read the live local selector last, after waiting for a new gateway sample.
      for (const side of sides) {
        view[side] = null;
        try {
          const data = side === "home" ? await readHome(call,stamp,wait,preflight) : await invoke(call,"mac");
          const v = inspect(side,data,plan);
          if (side === "home") stamp = v.at;
          if (v.group !== plan[side].group || v.revision !== plan[side].revision) {
            throw Error(label[side]+"策略组或配置已变更，请刷新");
          }
          if (!isName(v.current)) throw Error(label[side]+"选择未知");
          if (!v.choices.includes(plan.name)) throw Error(label[side]+"目标已不可选，请刷新");
          view[side] = v;
        } catch (e) { errors.push(e?.message || label[side]+"读取失败"); }
      }
      return errors.join("。");
    }
    function unresolved(writeResult) {
      if (sides.some(side => current(side) == null)) {
        return outcome("uncertain","无法确认切换结果，请刷新核对，未继续写入");
      }
      if (sides.some(side => current(side) !== plan[side].from)) {
        return outcome("partial","策略组选择与预期不一致，请核对");
      }
      return writeResult?.rejected
        ? outcome("failed","切换被拒绝，已核对原选择")
        : outcome("uncertain","当前仍是原选择，写入结果未确认，请稍后刷新");
    }
    const blocked = await observe(true);
    if (blocked) return outcome("blocked",blocked);
    if (sides.some(side => current(side) !== plan[side].from)) {
      return outcome("blocked","确认期间节点选择已变化，未写入，请刷新");
    }
    if (!plan.changed) return outcome("unchanged","所选策略组已使用该节点");

    let homeWrite;
    if (plan.home && current("home") !== plan.name) {
      homeWrite = await write(call,"select",{group:plan.group,node:plan.name});
      if (await observe() || current("home") !== plan.name) return unresolved(homeWrite);
      if (aligned()) return outcome("success","已核对策略组选择");
      if (current("mac") !== plan.mac.from) return unresolved(homeWrite);
    }
    const op = plan.local === "default" ? "macDefaultNode" : "macNode";
    const macWrite = await write(call,op,{name:plan.name});
    if (await observe()) return unresolved(macWrite);
    if (aligned()) return outcome("success","已核对策略组选择");

    // Only undo our own acknowledged first write after a definite refusal,
    // fresh observations, unchanged configuration and an available old target.
    if (macWrite.rejected && homeWrite?.ack && stamp != null &&
        current("home") === plan.name && current("mac") === plan.mac.from &&
        view.home.all.includes(plan.home.from)) {
      await write(call,"select",{group:plan.group,node:plan.home.from});
      if (await observe()) return unresolved(macWrite);
      if (sides.every(side => current(side) === plan[side].from)) {
        return outcome("restored","本机拒绝切换，家庭策略组已恢复，已核对两端");
      }
    }
    return unresolved(macWrite);
  }

  const api = Object.freeze({options,prepare,execute});
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.NodeControl = api;
})(globalThis);

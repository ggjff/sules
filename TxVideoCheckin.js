/**
 * 腾讯视频每日任务（Surge 本地版）
 *
 * 接口依据 TomCatXue/MyCookieCenter 的腾讯视频插件（2026-12 版，
 * 上游 MaYIHEI/paperclip，原作 WowYiJiu），按 Surge 原生 API 重写。
 *
 * 抓取：开模块后进 App「我的 → 视频VIP」会员中心即可，
 *       六个 video.qq.com 域的请求增量合并 Cookie，不用去网页版。
 * 续期：App 通道 Account/Refresh（vuid+vusession+vurefresh 换新会话，
 *       令牌滚动），失败时回放网页 NewRefresh 兜底。
 * 任务：签到领 V 力值 → V 力值抽奖 → 领福利券 → 金币中心，
 *       四个开关独立，00:02 起跑抢券，带 3~8 秒随机延迟。
 *
 * 本地运行，请求从手机 IP 发出，不增加登录设备。
 * 账号触发滑块/短信验证时需手动签到一次恢复。
 */

const K = {
  cookie: "txsp_cookie",
  webCookie: "txsp_refresh_cookie",
  webBody: "txsp_refresh_body",
  lotteryPool: "txsp_lottery_pool",
};

const REFRESH_APP = "https://pbaccess.video.qq.com/trpc.anywhere_door.account.Account/Refresh?vplatform=5";
const REFRESH_WEB = "https://pbaccess.video.qq.com/trpc.video_account_login.web_login_trpc.WebLoginTrpc/NewRefresh";
const CHECKIN_URL =
  "https://vip.video.qq.com/rpc/trpc.new_task_system.task_system.TaskSystem/CheckIn?rpc_data=%7B%7D";
const ACT_API = "https://activity.video.qq.com/fcgi-bin/asyn_activity";
const LOTTERY_ACT = "trr69dwle61dwisptr12gj12ja";
const LOTTERY_POOLS = ["43kwa67scker73ia85gjq8ch11", "xh94kpfpi2xoiljhxiu3epss4g"];
const COUPONS = [
  { act: "tr607p8587ii7zp53eog20y565", module: "gopzyc36eow5c4a7ed8z8szll9", name: "嘿影电影票福利" },
  { act: "z4lpthi9h219lifagkksheez25", module: "zjp5wau2y18riskxwek98fdcqg", name: "138元美团券包" },
];
const GOLDCOIN_ACTIVITIES = [
  { id: "12620", name: "幸运大转盘" },
  { id: "12622", name: "盲盒抽奖" },
  { id: "12625", name: "老虎机抽奖" },
];
const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const ACT_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0_1 like Mac OS X) AppleWebKit/537.51.1 (KHTML, like Gecko) Mobile/11A465 QQLiveBrowser/9.04.75 AppType/UN WebKitCore/WKWebView iOS cellPhone/iPhone 16e AppBuild/25247";

const CAP_HOST_RE = /^https:\/\/(vip|pbaccess|access|film|m|activity)\.video\.qq\.com\//i;
const RENEW_RE =
  /^https:\/\/pbaccess\.video\.qq\.com\/(trpc\.anywhere_door\.account\.Account\/Refresh|trpc\.video_account_login\.web_login_trpc\.WebLoginTrpc\/NewRefresh)/i;

// 三套字段命名：QQ 登录 vqq_* / 微信登录无前缀 / 手机号登录 v_*
const ALIAS = {
  vuid: ["vqq_vuserid", "v_vuserid", "vuserid"],
  vusession: ["vqq_vusession", "v_vusession", "vusession"],
  // 上游验证过的字段优先：vqq_refresh_token / v_t_refresh_token；
  // 其余是 App 抓取可能带的不同命名，续期时逐个候选试（见 renewSession）
  refresh: ["vqq_refresh_token", "v_t_refresh_token", "v_vurefresh", "vurefresh", "refresh_token"],
  login: ["main_login", "v_main_login"],
  openid: ["openid", "v_t_openid", "vqq_openid"],
  accessToken: ["access_token", "v_t_access_token", "vqq_access_token"],
  appid: ["appid", "v_t_appid", "vqq_appid"],
};

/* ---------- 基础工具 ---------- */

function notify(subtitle, body) {
  $notification.post("腾讯视频", subtitle || "", body || "");
}

function parseArgs() {
  const out = {};
  if (typeof $argument === "string") {
    for (const pair of $argument.split("&")) {
      const i = pair.indexOf("=");
      if (i > 0) out[pair.slice(0, i)] = pair.slice(i + 1);
    }
  }
  return out;
}
const ARG = parseArgs();
const on = (key) => ARG[key] === undefined || ARG[key] === "true" || ARG[key] === "1";

function http(method, url, headers, body) {
  return new Promise((resolve) => {
    const opts = { url, headers, timeout: 20 };
    if (method === "POST") opts.body = body || "{}";
    $httpClient[method.toLowerCase()](opts, (error, resp, data) => {
      resolve({ error, status: resp ? resp.status : 0, headers: resp ? resp.headers : {}, data });
    });
  });
}

function safeJSON(s) {
  try {
    return typeof s === "string" ? JSON.parse(s) : s;
  } catch (e) {
    return null;
  }
}

/* ---------- Cookie 工具 ---------- */

function parseCookie(str) {
  const map = new Map();
  for (const part of String(str || "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) map.set(k, v);
  }
  return map;
}

function serializeCookie(map) {
  const out = [];
  for (const [k, v] of map) if (k) out.push(`${k}=${v}`);
  return out.join("; ");
}

function getVal(cookie, name) {
  const m = new RegExp(`(?:^|;)\\s*${name}=([^;]*)`).exec(String(cookie || ""));
  return m ? m[1] : "";
}

function setVal(cookie, name, value) {
  const map = parseCookie(cookie);
  map.set(name, value);
  return serializeCookie(map);
}

function pick(cookie, kind) {
  for (const name of ALIAS[kind]) {
    const v = getVal(cookie, name);
    if (v) return { field: name, value: v };
  }
  return { field: "", value: "" };
}

// 增量合并：旧值打底，新值覆盖非空字段，缺字段不删旧值
function mergeCookie(oldCookie, newCookie) {
  const map = parseCookie(oldCookie);
  for (const [k, v] of parseCookie(newCookie)) if (v) map.set(k, v);
  return serializeCookie(map);
}

function mergeSetCookie(cookie, headers) {
  const lower = {};
  for (const k of Object.keys(headers || {})) lower[k.toLowerCase()] = headers[k];
  const sc = lower["set-cookie"];
  if (!sc) return cookie;
  const map = parseCookie(cookie);
  for (const line of String(sc).split(/\n|,(?=\s*[^=;,\s]+=)/)) {
    const m = /^\s*([^=;\s]+)=([^;]*)/.exec(line);
    if (!m || !m[2]) continue;
    if (/^(expires|domain|path|max-age|priority|samesite|secure|httponly|version|comment)$/i.test(m[1])) continue;
    map.set(m[1], m[2]);
  }
  return serializeCookie(map);
}

// 活动域（fcgi 老接口）读网页形态字段，把 trpc 形态投影过去，只补不删
function webCookieOf(cookie) {
  let out = cookie;
  const put = (name, val) => {
    if (val) out = setVal(out, name, val);
  };
  put("vuserid", pick(cookie, "vuid").value);
  put("vusession", pick(cookie, "vusession").value);
  put("openid", pick(cookie, "openid").value);
  put("access_token", pick(cookie, "accessToken").value);
  put("appid", pick(cookie, "appid").value);
  put("main_login", pick(cookie, "login").value);
  return out;
}

function hasAuth(cookie) {
  return !!(pick(cookie, "refresh").value || pick(cookie, "vusession").value);
}

function identityOf(cookie) {
  if (!cookie) return "";
  return pick(cookie, "vuid").value + "|" + pick(cookie, "refresh").value;
}

function lowerHeaders(headers) {
  const out = {};
  for (const k of Object.keys(headers || {})) out[k.toLowerCase()] = headers[k];
  return out;
}

/* ---------- 抓取 ---------- */

function captureFromRequest() {
  if ($request.method === "OPTIONS") return;
  const url = $request.url || "";
  if (!CAP_HOST_RE.test(url)) return;
  const incoming = lowerHeaders($request.headers)["cookie"] || "";
  if (!incoming) return;

  // 网页刷新接口的 cookie+body 留一份，续期兜底回放
  if (/web_login_trpc\.WebLoginTrpc\/NewRefresh/i.test(url) && $request.body && hasAuth(incoming)) {
    $persistentStore.write(incoming, K.webCookie);
    $persistentStore.write(String($request.body), K.webBody);
  }
  if (!hasAuth(incoming)) return;

  const old = $persistentStore.read(K.cookie) || "";
  const merged = mergeCookie(old, incoming);
  if (merged === old) return;
  $persistentStore.write(merged, K.cookie);

  const idBefore = identityOf(old);
  const idAfter = identityOf(merged);
  if (!idBefore) {
    notify(
      "✅ Cookie 获取成功",
      pick(merged, "refresh").value ? "已含续期令牌，自动任务可用；可把模块参数「抓取Cookie」改 false" : "只有会话令牌，建议再进一次会员中心"
    );
  } else if (idBefore !== idAfter) {
    notify("✅ Cookie 已更新", "登录账号或续期令牌变了");
  }
  // 仅会话轮换静默更新，不弹通知
}

// App 自己调续期接口时，把滚动后的令牌收下来
function captureFromResponse() {
  const url = ($request && $request.url) || "";
  if (!RENEW_RE.test(url)) return;
  const reqCookie = lowerHeaders(($request && $request.headers) || {})["cookie"] || "";
  const old = $persistentStore.read(K.cookie) || "";
  let merged = mergeSetCookie(mergeCookie(old, reqCookie), $response.headers);

  const obj = safeJSON($response.body);
  const d = (obj && (obj.data || obj)) || null;
  if (d && d.vusession) {
    for (const name of ALIAS.vusession) if (getVal(merged, name)) merged = setVal(merged, name, d.vusession);
  }
  const ref = d && (d.vurefresh || d.refresh_token);
  if (ref) {
    for (const name of ALIAS.refresh) if (getVal(merged, name)) merged = setVal(merged, name, ref);
  }
  if (hasAuth(merged) && merged !== old) $persistentStore.write(merged, K.cookie);
}

/* ---------- 续期 ---------- */

function applyRenew(cookie, respHeaders, newSess, newRefresh) {
  let out = mergeSetCookie(cookie, respHeaders);
  if (newSess) for (const name of ALIAS.vusession) if (getVal(out, name)) out = setVal(out, name, newSess);
  if (newRefresh) for (const name of ALIAS.refresh) if (getVal(out, name)) out = setVal(out, name, newRefresh);
  return out;
}

async function reqJSON(method, url, cookie, body) {
  const headers = {
    Cookie: cookie,
    accept: "application/json, text/plain, */*",
    "accept-language": "zh-CN,zh;q=0.9",
    origin: "https://film.video.qq.com",
    referer: "https://film.video.qq.com/",
    "User-Agent": UA,
  };
  if (method === "POST") headers["content-type"] = "application/json";
  const { error, headers: respHeaders, data } = await http(method, url, headers, body);
  if (error) return null;
  const obj = safeJSON(data);
  if (obj) obj._headers = respHeaders;
  return obj;
}

function briefOf(o) {
  if (!o) return "无响应";
  // 错误码可能在顶层，也可能嵌在 data 里，两处都看
  const inner = o.data && typeof o.data === "object" ? o.data : {};
  const code =
    o.err_code !== undefined ? o.err_code
    : o.ret !== undefined ? o.ret
    : o.errcode !== undefined ? o.errcode
    : inner.err_code !== undefined ? inner.err_code
    : inner.ret !== undefined ? inner.ret
    : inner.errcode;
  const parts = [];
  if (code !== undefined) parts.push("ret=" + code);
  const msg = o.err_msg || o.msg || o.message || inner.err_msg || inner.msg || inner.message;
  if (msg) parts.push(String(msg).slice(0, 60));
  if (!parts.length) parts.push("keys=" + Object.keys(o).filter((k) => k !== "_headers").slice(0, 6).join(","));
  return parts.join(" ");
}

async function renewSession(cookie) {
  const vuid = pick(cookie, "vuid").value;
  const sess = pick(cookie, "vusession").value;
  const rt = pick(cookie, "refresh");
  const reasons = [];
  console.log(
    `[续期] vuid=${vuid || "空"} 会话字段=${pick(cookie, "vusession").field || "无"} 令牌字段=${rt.field || "无"} 登录=${pick(cookie, "login").value || "?"}`
  );

  // 通道 A：App 账号网关。增量合并会让多个命名的令牌字段并存、旧的也不删，
  // 只取第一个可能取到过期/不适配这个接口的那份，所以逐个候选试到成功为止
  const candidates = [];
  const seen = new Set();
  for (const name of ALIAS.refresh) {
    const v = getVal(cookie, name);
    if (v && !seen.has(v)) {
      seen.add(v);
      candidates.push({ field: name, value: v });
    }
  }
  if (candidates.length) {
    for (const cand of candidates) {
      const body = JSON.stringify({ vuid: Number(vuid) || vuid, vusession: sess, vurefresh: cand.value });
      const rf = await reqJSON("POST", REFRESH_APP, cookie, body);
      const d = (rf && (rf.data || rf)) || {};
      console.log(`[续期A] 字段=${cand.field} ${briefOf(rf)}`);
      if (rf && d.vusession) {
        return {
          cookie: applyRenew(cookie, rf._headers, d.vusession, d.vurefresh || d.refresh_token),
          via: "App",
          rolled: !!(d.vurefresh || d.refresh_token),
        };
      }
      reasons.push(`App(${cand.field}):` + briefOf(rf));
    }
  } else {
    reasons.push("App:无令牌");
  }
  // 通道 B：回放网页 NewRefresh
  const webBody = $persistentStore.read(K.webBody);
  const webCookie = $persistentStore.read(K.webCookie);
  if (webBody && webCookie) {
    const rf = await reqJSON("POST", REFRESH_WEB, webCookie, webBody);
    const d = (rf && (rf.data || rf)) || {};
    console.log(`[续期B] ${briefOf(rf)}`);
    if (rf && d.vusession) {
      return {
        cookie: applyRenew(mergeCookie(webCookie, cookie), rf._headers, d.vusession, d.refresh_token),
        via: "网页",
        rolled: !!d.refresh_token,
      };
    }
    reasons.push("网页:" + briefOf(rf));
  }
  return { failed: reasons.join("；") };
}

async function ensureSession() {
  const cookie = $persistentStore.read(K.cookie) || "";
  if (!cookie) return { cookie: "", msg: "", fatal: "未抓到 Cookie，进腾讯视频 App 会员中心抓一次" };
  const renewed = await renewSession(cookie);
  if (renewed && !renewed.failed) {
    $persistentStore.write(renewed.cookie, K.cookie);
    return {
      cookie: renewed.cookie,
      msg: `🔑 续期成功（${renewed.via}通道，令牌${renewed.rolled ? "已滚动" : "未滚动"}）`,
      fatal: "",
    };
  }
  if (!pick(cookie, "vusession").value) {
    return { cookie, msg: "", fatal: "续期失败且无 vusession，进 App 会员中心重新抓一次" };
  }
  if (!pick(cookie, "refresh").value) {
    return { cookie, msg: "⚠️ 无续期令牌，用现有会话执行（过期需重抓）", fatal: "" };
  }
  return { cookie, msg: `⚠️ 续期失败（${renewed.failed}），用旧会话试执行`, fatal: "" };
}

/* ---------- 签到 ---------- */

async function doCheckin(cookie) {
  const res = await reqJSON("GET", CHECKIN_URL, cookie, null);
  if (res && res.ret === 0 && res.check_in_score != null) {
    return { ok: true, line: `✅ 签到成功，获得 ${res.check_in_score} V力值` };
  }
  if (res && (res.ret === -2002 || /已签|already/i.test(res.err_msg || ""))) {
    return { ok: true, line: "✨ 今日已签到" };
  }
  return { ok: false, line: `❌ 签到失败: ${res ? JSON.stringify(res).slice(0, 160) : "无响应"}` };
}

/* ---------- 活动接口（抽奖/领券） ---------- */

function actUrl(act, type, option, module, ptag, aid) {
  return (
    `${ACT_API}?platform=7&type=${type}&option=${option}&act_id=${act}&module_id=${module}` +
    `&ptag=${ptag || ""}&is_prepublish=&aid=${aid || "V0%2524%25248%253A900027"}&otype=xjson&_ts=${Date.now()}`
  );
}

async function actReq(url, act, cookie) {
  const { error, data } = await http("GET", url, {
    Cookie: webCookieOf(cookie),
    accept: "application/json, text/plain, */*",
    "accept-language": "zh-CN,zh;q=0.9",
    origin: "https://film.video.qq.com",
    referer: `https://film.video.qq.com/magic-act/${act}/index_index.html`,
    "User-Agent": ACT_UA,
  });
  if (error) return null;
  return safeJSON(data);
}

const isAuthFail = (res) =>
  res && (res.ret === -102 || /未登录|not\s*login|请登录/i.test(res.msg || ""));

async function doLottery(cookie) {
  const last = $persistentStore.read(K.lotteryPool);
  const pools = LOTTERY_POOLS.slice();
  if (last && pools.includes(last)) {
    pools.splice(pools.indexOf(last), 1);
    pools.unshift(last);
  }
  let authFail = false;
  for (const pool of pools) {
    const chk = await actReq(actUrl(LOTTERY_ACT, 100143, 104, pool), LOTTERY_ACT, cookie);
    if (!chk || chk.ret !== 0 || chk.msg !== "success") {
      if (isAuthFail(chk)) authFail = true;
      continue;
    }
    const res = await actReq(actUrl(LOTTERY_ACT, 100143, 100, pool), LOTTERY_ACT, cookie);
    if (res && res.lotter_result === 1) {
      const p = (res.prize_list && res.prize_list[0]) || {};
      $persistentStore.write(pool, K.lotteryPool);
      const lines = [`🎉 抽奖中奖：${p.lotter_name || res.lotter_ext || "奖品"}`];
      if (p.cdkey) lines.push(`   CDKey：${p.cdkey}`);
      if (p.lotter_url_h5) lines.push(`   兑换：${p.lotter_url_h5}`);
      return { ok: true, text: lines.join("\n") };
    }
  }
  if (authFail) return { ok: false, authFail: true, text: "❌ 抽奖：活动接口不认登录态，进会员中心重新抓 Cookie" };
  return { ok: true, text: "🎲 抽奖：今日已抽完" };
}

async function doCoupons(cookie) {
  const got = [];
  const reasons = [];
  let authFail = false;
  for (const c of COUPONS) {
    const st = await actReq(actUrl(c.act, 100160, 101, c.module, "channel.rightmodule", "V0%2524%25248%253A2003"), c.act, cookie);
    const d = (st && st.data) || {};
    const stMsg = (st && st.msg) || "";
    if (isAuthFail(st)) authFail = true;
    if (!st || st.ret !== 0 || !d.has_right) {
      if (/领完|领光了|总量/.test(stMsg)) reasons.push(`${c.name}：已被抢光`);
      else if (d.has_right === 0 && !stMsg) reasons.push(`${c.name}：今日无资格`);
      else if (stMsg && !/success/i.test(stMsg)) reasons.push(`${c.name}：${stMsg}`);
      continue;
    }
    const res = await actReq(actUrl(c.act, 100160, 100, c.module, "channel.rightmodule", "V0%2524%25248%253A2003"), c.act, cookie);
    const msg = (res && res.msg) || "";
    const failed = /不满足|无领取资格|已领完|领完|失败|错误|不存在|未开始|已结束/.test(msg);
    if (res && res.ret === 0 && !failed) {
      got.push(`🎫 领券：${c.name} 成功`);
      const list = res.receive_list || res.receive_result_list || [];
      for (const it of list) {
        const nm = it.property_name || it.name || it.title || "";
        const code = it.cdkey || it.code || it.property_code || "";
        if (nm) got.push(`   ${nm}`);
        if (code) got.push(`   券码：${code}`);
      }
    } else if (/已领完|领完|总量/.test(msg)) {
      reasons.push(`${c.name}：已被抢光`);
    }
  }
  if (got.length) return { ok: true, text: got.join("\n") };
  if (authFail) return { ok: false, text: "❌ 领券：活动接口不认登录态，进会员中心重新抓 Cookie" };
  return { ok: true, text: "🎫 领券：今日无券可领" + (reasons.length ? "\n   " + reasons.join("\n   ") : "") };
}

/* ---------- 金币中心 ---------- */

function gtkOf(cookie) {
  const skey = pick(cookie, "vusession").value || "";
  let hash = 5381;
  for (let i = 0; i < skey.length; i++) hash += (hash << 5) + skey.charCodeAt(i);
  return hash & 0x7fffffff;
}

async function goldcoinReq(path, cookie, body) {
  const gtk = gtkOf(cookie);
  const url = `https://pbaccess.video.qq.com/${path}?g_tk=${gtk}&g_vstk=${gtk}&g_actk=5381`;
  const { error, data } = await http(
    "POST",
    url,
    {
      Cookie: cookie,
      accept: "application/json, text/plain, */*",
      "accept-language": "zh-CN,zh;q=0.9",
      "content-type": "application/json",
      origin: "https://m.v.qq.com",
      referer: "https://m.v.qq.com/",
      "User-Agent": ACT_UA,
    },
    JSON.stringify(body || {})
  );
  if (error) return null;
  return safeJSON(data);
}

const codeOf = (o) => (o ? (o.err_code !== undefined ? o.err_code : o.ret) : undefined);

async function runGoldcoinActivity(act, cookie) {
  const results = [];
  const activity = await goldcoinReq("activity/access/QueryActivityWeb", cookie, {
    request_id: String(Date.now()),
    activity_id: act.id,
  });
  if (codeOf(activity) !== 0) {
    results.push({ kind: "fail", line: `❌ 金币·${act.name}：查询活动失败` });
    return results;
  }
  let login = null;
  let lottery = null;
  for (const t of (activity.data && activity.data.data) || []) {
    for (const s of t.sub_task_config || []) {
      if ((s.sub_task_type === "18" || /登录/.test(s.sub_task_name || "")) && !login) {
        login = { task_id: t.task_id, sub_task_id: s.sub_task_id };
      }
      if (s.sub_task_type === "19" && /lottery_task_id/.test(s.config_json || "") && !lottery) {
        lottery = { task_id: t.task_id, sub_task_id: s.sub_task_id };
      }
    }
  }
  if (!login && !lottery) {
    results.push({ kind: "fail", line: `❌ 金币·${act.name}：没有可自动的任务` });
    return results;
  }
  if (login) {
    const res = await goldcoinReq("trpc.growth_raptor.generic_task.GenericTask/UserExec", cookie, {
      common_params: { request_id: String(Date.now()), activity_id: act.id, task_id: login.task_id, sub_task_id: login.sub_task_id },
      task_params: { business_key: String(Date.now()), business_params: "" },
    });
    const prog = res && res.data && res.data.sub_task_progress;
    if (codeOf(res) === 0 && prog && prog.status === 2) {
      results.push({ kind: "login", line: `✅ 金币·${act.name}：每日登录签到成功` });
    } else if (codeOf(res) === 0 || /完成|已经|已签|已领/.test((res && res.err_msg) || "")) {
      results.push({ kind: "login", line: `✨ 金币·${act.name}：登录任务已完成` });
    } else {
      results.push({ kind: "fail", line: `❌ 金币·${act.name}：登录任务失败` });
    }
  }
  if (lottery) {
    const common = { request_id: String(Date.now()), activity_id: act.id, task_id: lottery.task_id, sub_task_id: lottery.sub_task_id };
    const pre = await goldcoinReq("trpc.growth_raptor.lottery.Lottery/PreLotteryForWeb", cookie, { common_params: common });
    const hasTimes = pre && pre.data && pre.data.user_has_lottery_times > 0;
    if (codeOf(pre) !== 0) {
      results.push({ kind: "fail", line: `❌ 金币·${act.name}：抽奖预检失败` });
    } else if (!hasTimes) {
      results.push({ kind: "normal", line: `🎲 金币·${act.name}：今日已抽完` });
    } else {
      const lot = await goldcoinReq("trpc.growth_raptor.lottery.Lottery/LotteryForWeb", cookie, { common_params: common });
      if (codeOf(lot) === 0 && lot.data && lot.data.lottery_result) {
        const prize = (lot.data.prize_data && lot.data.prize_data.reward_name) || "奖品";
        results.push({ kind: "win", line: `🎉 金币·${act.name}：抽中 ${prize}` });
      } else if (codeOf(lot) === 0) {
        results.push({ kind: "normal", line: `🎲 金币·${act.name}：抽奖完成` });
      } else if (/余额|不足|扣减|不够/.test((lot && lot.err_msg) || "")) {
        results.push({ kind: "normal", line: `🎲 金币·${act.name}：免费次数用完` });
      } else {
        results.push({ kind: "fail", line: `❌ 金币·${act.name}：抽奖失败` });
      }
    }
  }
  return results;
}

async function doGoldcoin(cookie) {
  const wins = [];
  const fails = [];
  let ran = 0;
  let done = 0;
  for (const act of GOLDCOIN_ACTIVITIES) {
    for (const r of await runGoldcoinActivity(act, cookie)) {
      if (r.kind === "win") wins.push(r.line);
      else if (r.kind === "fail") fails.push(r.line);
      else if (r.kind === "login") done++;
      else ran++;
    }
    await new Promise((r) => setTimeout(r, 1000 + Math.floor(Math.random() * 1000)));
  }
  const lines = [...wins, ...fails];
  if (done || ran) {
    const parts = [];
    if (done) parts.push(`${done} 场签到`);
    if (ran) parts.push(`${ran} 场抽奖`);
    lines.push(`🎰 金币中心：${parts.join("、")}完成${wins.length ? "" : "，今日无中奖"}`);
  }
  if (!lines.length) lines.push("🎰 金币中心：今日无任务可执行");
  return { lines, hasFail: fails.length > 0 };
}

/* ---------- 入口 ---------- */

async function runTasks() {
  const checkinOn = on("checkin");
  const lotteryOn = on("lottery");
  const couponOn = on("coupon");
  const goldcoinOn = on("goldcoin");
  if (!checkinOn && !lotteryOn && !couponOn && !goldcoinOn) {
    $done();
    return;
  }
  const sess = await ensureSession();
  if (sess.fatal) {
    notify("❌ 无法执行", sess.fatal);
    $done();
    return;
  }
  const cookie = sess.cookie;
  const done = [];
  const fails = [];
  const collect = (r, text) => (r.ok ? done : fails).push(text);

  // 00:02 是为抢券定的：续期后先领券，不加延迟；其余任务在随机延迟后跑
  let couponResult = null;
  if (couponOn) couponResult = await doCoupons(cookie);

  // 3~8 秒随机延迟，避开整点尖峰
  await new Promise((r) => setTimeout(r, (3 + Math.floor(Math.random() * 6)) * 1000));

  if (checkinOn) {
    const r = await doCheckin(cookie);
    collect(r, r.line);
  }
  if (lotteryOn) {
    const r = await doLottery(cookie);
    collect(r, r.text);
  }
  if (couponResult) collect(couponResult, couponResult.text);
  if (goldcoinOn) {
    const r = await doGoldcoin(cookie);
    fails.push(...r.lines.filter((l) => l.startsWith("❌")));
    done.push(...r.lines.filter((l) => !l.startsWith("❌")));
  }

  if (fails.length) {
    // 续期诊断也要带上：任务失败时恰恰最需要看续期那行原因
    notify(
      fails.length === 1 ? "❌ 有任务失败" : `❌ ${fails.length} 项失败`,
      (sess.msg ? [sess.msg] : []).concat(fails, done).join("\n")
    );
  } else if (done.length) {
    notify("✅ 每日任务完成", (sess.msg ? [sess.msg] : []).concat(done).join("\n"));
  }
  $done();
}

if (typeof $request !== "undefined") {
  try {
    if (typeof $response !== "undefined") captureFromResponse();
    else captureFromRequest();
  } catch (e) {
    console.log(`抓取异常: ${e}`);
  }
  $done({});
} else {
  runTasks().catch((e) => {
    notify("❌ 任务异常", e && e.message ? e.message : String(e));
    $done();
  });
}

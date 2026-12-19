/**
 * 腾讯视频会员签到（Surge 本地版）
 *
 * 原理（接口参考 WowYiJiu/Personal 的 tenvideo.js，2024-06 版）：
 * 1. 抓取：App 会员中心请求 ReadTaskList 时存下 Cookie（txspCookie）；
 *    网页版 v.qq.com 刷新时存下 NewRefresh 的 Cookie 与请求体
 *    （txspRefreshCookie / txspRefreshBody），用于刷新 vqq_vusession。
 * 2. 定时：先调 NewRefresh 刷新 vusession，再查会员信息，
 *    是视频 VIP 就签到领 V 力值；是体育 VIP 再签热爱值 + 领球票。
 *
 * 本地运行，请求从手机 IP 发出，不增加登录设备。
 * 账号触发滑块/短信验证时签到会失败，需手动签到一次恢复。
 */

const KEY_COOKIE = "txspCookie";
const KEY_REFRESH_COOKIE = "txspRefreshCookie";
const KEY_REFRESH_BODY = "txspRefreshBody";

function notify(title, subtitle, body) {
  $notification.post(title, subtitle || "", body || "");
}

function get(url, headers) {
  return new Promise((resolve) => {
    $httpClient.get({ url, headers, timeout: 15 }, (error, resp, data) => {
      resolve({ error, status: resp ? resp.status : 0, data });
    });
  });
}

function post(url, headers, body) {
  return new Promise((resolve) => {
    $httpClient.post({ url, headers, body, timeout: 15 }, (error, resp, data) => {
      resolve({ error, status: resp ? resp.status : 0, data });
    });
  });
}

function parseJSON(data) {
  try {
    return JSON.parse(data);
  } catch (e) {
    return null;
  }
}

/* ---------- 抓取模式 ---------- */

function saveValue(key, value, label) {
  if (!value) {
    notify("腾讯视频签到", "", `⚠️ ${label} 未找到`);
    return;
  }
  const old = $persistentStore.read(key);
  if (old === value) {
    notify("腾讯视频签到", "", `⚠️ ${label} 未变动，跳过更新`);
  } else {
    $persistentStore.write(value, key);
    notify("腾讯视频签到", "", `🎉 ${label} ${old ? "更新" : "写入"}成功`);
  }
}

function capture() {
  const url = $request.url;
  const headers = $request.headers || {};
  const cookie = headers["Cookie"] || headers["cookie"];
  if (/\/rpc\/trpc\.new_task_system\.task_system\.TaskSystem\/ReadTaskList/.test(url)) {
    saveValue(KEY_COOKIE, cookie, "txspCookie");
  } else if (/\/trpc\.videosearch\.hot_rank\.HotRankServantHttp\/HotRankHttp/.test(url)) {
    saveValue(KEY_REFRESH_COOKIE, cookie, "txspRefreshCookie");
  } else if (/\/trpc\.video_account_login\.web_login_trpc\.WebLoginTrpc\/NewRefresh/.test(url)) {
    saveValue(KEY_REFRESH_BODY, $request.body, "txspRefreshBody");
  }
  $done({});
}

/* ---------- 签到模式 ---------- */

const REFERER_VIDEO =
  "https://film.video.qq.com/x/grade/?ptag=user.apho&ovscroll=0&hidetitlebar=1&isDarkMode=1&uiType=REGULAR";
const REFERER_SPORTS =
  "https://film.video.qq.com/x/sports-grade/?ovscroll=0&hidetitlebar=1&immersive=1";

let cookie = $persistentStore.read(KEY_COOKIE) || "";

async function refreshVusession(lines) {
  const refreshCookie = $persistentStore.read(KEY_REFRESH_COOKIE);
  const refreshBody = $persistentStore.read(KEY_REFRESH_BODY);
  if (!refreshCookie || !refreshBody) {
    lines.push("未抓到刷新数据，跳过 vusession 刷新");
    return;
  }
  const { error, data } = await post(
    "https://pbaccess.video.qq.com/trpc.video_account_login.web_login_trpc.WebLoginTrpc/NewRefresh",
    {
      cookie: refreshCookie,
      origin: "https://v.qq.com",
      referer: "https://v.qq.com/",
      "Content-Type": "application/json",
    },
    refreshBody
  );
  const obj = !error && parseJSON(data);
  if (obj && obj.data && obj.data.errcode === 0 && obj.data.vusession) {
    const mainLogin = (cookie.match(/main_login=([^;]*)/) || [])[1];
    if (mainLogin === "wx") {
      cookie = cookie.replace(/(vusession=)[^;]*/, `$1${obj.data.vusession}`);
    } else {
      cookie = cookie.replace(/(vqq_vusession=)[^;]*/, `$1${obj.data.vusession}`);
    }
    $persistentStore.write(cookie, KEY_COOKIE);
    console.log("刷新 vusession 成功");
  } else {
    lines.push("刷新 vusession 失败（可能需重新抓网页版数据）");
  }
}

async function getVipInfo() {
  const { error, data } = await post(
    "https://vip.video.qq.com/rpc/trpc.query_vipinfo.vipinfo.QueryVipInfo/GetVipUserInfoH5",
    { cookie, "Content-Type": "application/json" },
    JSON.stringify({ geticon: 1, viptype: "svip|sports|nfl", platform: 5 })
  );
  if (error) return null;
  return parseJSON(data);
}

async function readTaskList(businessId, extra, referer) {
  const rpc = encodeURIComponent(
    JSON.stringify(Object.assign({ business_id: String(businessId), platform: 5 }, extra || {}))
  );
  const { error, data } = await get(
    `https://vip.video.qq.com/rpc/trpc.new_task_system.task_system.TaskSystem/ReadTaskList?rpc_data=${rpc}`,
    { Referer: referer, Cookie: cookie }
  );
  if (error) return null;
  return parseJSON(data);
}

async function checkIn(rpcData, referer) {
  const { error, data } = await get(
    `https://vip.video.qq.com/rpc/trpc.new_task_system.task_system.TaskSystem/CheckIn?rpc_data=${encodeURIComponent(
      JSON.stringify(rpcData)
    )}`,
    { Referer: referer, Cookie: cookie }
  );
  if (error) return null;
  return parseJSON(data);
}

async function claimTicket(moduleId, type, option) {
  const { error, data } = await get(
    `https://activity.video.qq.com/fcgi-bin/asyn_activity?otype=xjson&act_id=118561&module_id=${moduleId}&type=${type}&option=${option}`,
    {
      Origin: "https://film.video.qq.com",
      Referer: "https://film.video.qq.com/x/sports-vip-channel/?from=tab",
      Cookie: cookie,
    }
  );
  if (error) return null;
  return parseJSON(data);
}

async function run() {
  const lines = [];
  if (!cookie) {
    notify("腾讯视频签到", "", "未抓到 Cookie：先开模块，进 App「我的 → 视频VIP」会员中心，再用浏览器打开 v.qq.com 刷新一次");
    $done();
    return;
  }

  await refreshVusession(lines);

  const vip = await getVipInfo();
  if (!vip || !vip.servicetype) {
    lines.push("Cookie 已失效，请重新抓取");
    notify("腾讯视频签到", "", lines.join("\n"));
    $done();
    return;
  }

  const isVideoVip = vip.vip === 1;
  const isSportsVip = vip.sports && vip.sports.vip && vip.sports.vip.vip === 1;

  if (isVideoVip) {
    const list = await readTaskList(1, null, REFERER_VIDEO);
    const task =
      list && list.task_list
        ? list.task_list.find((t) => t.task_maintitle === "VIP会员每日签到")
        : null;
    if (list && list.limit_info && list.limit_info.month_received_score === list.limit_info.month_limit) {
      lines.push(`本月 V 力值已满 ${list.limit_info.month_limit}，下月再来`);
    } else if (task && task.task_status) {
      lines.push("腾讯视频今天已签到");
    } else {
      const res = await checkIn({}, REFERER_VIDEO);
      if (res && res.ret === 0 && res.check_in_score !== undefined) {
        lines.push(`签到成功：+${res.check_in_score} V力值`);
      } else if (res && res.ret === -2002) {
        lines.push("腾讯视频今天已签到");
      } else {
        lines.push(`腾讯视频签到失败：${res ? JSON.stringify(res) : "网络错误"}`);
      }
    }
    lines.push(`等级 ${vip.level}，成长值 ${vip.score}，VIP 到期 ${vip.endTime}`);
  } else {
    lines.push("当前不是腾讯视频 VIP，跳过");
  }

  if (isSportsVip) {
    const list = await readTaskList(3, { channel_id: 4 }, REFERER_SPORTS);
    const task =
      list && list.task_list ? list.task_list.find((t) => t.task_maintitle === "每日签到") : null;
    if (task && task.task_status) {
      lines.push("腾讯体育今天已签到");
    } else {
      const res = await checkIn({ task_id: 8006 }, REFERER_SPORTS);
      if (res && res.ret === 0 && res.check_in_score !== undefined) {
        lines.push(`体育签到成功：+${res.check_in_score} 热爱值`);
      } else if (res && res.ret === -2002) {
        lines.push("腾讯体育今天已签到");
      } else {
        lines.push(`腾讯体育签到失败：${res ? JSON.stringify(res) : "网络错误"}`);
      }
    }
    const day = await claimTicket(158089, 90, 5);
    if (day && day.ret === 0) lines.push("每日球票领取成功");
    else if (day && day.ret === -2021) lines.push("每日球票已领取");
    if (new Date().getDate() === 1) {
      const month = await claimTicket(165163, 100160, 100);
      if (month && month.ret === 0) lines.push("每月球票领取成功");
      else if (month && month.ret === -903) lines.push("每月球票已领取");
    }
  }

  notify("腾讯视频签到", "", lines.join("\n"));
  $done();
}

if (typeof $request !== "undefined") {
  capture();
} else {
  run().catch((e) => {
    notify("腾讯视频签到", "", `运行出错：${e && e.message ? e.message : e}`);
    $done();
  });
}

// QDReader 广告加点任务（激励任务）
// 来源：用户 2026-12-09 抓到的真实 finishWatch 请求（Surge 归档）。
// 做法：每天 3 个奖励，是 3 个不同的 taskId（尾号依次 +1），
// 每个 taskId 连调 3 次 finishWatch，gradientLevel 依次 1、2、3，
// 第 3 次返回奖励（实测：6点章节卡，1天）。
// 签名：每次请求都要现算签名，走 QDReader 模块同款签名服务
// （api.120399.xyz/qdreader/sign），和手机上那个模块用的是同一个服务。
// Cookie：复用 QDReader 模块抓到的那份（$persistentStore 的 QDREADER_COOKIE）。
//
// 用法：把这个 js 和下面的 sgmodule 一起加进 Surge，
// 每天跑一次即可（cron 由 sgmodule 定）。

const COOKIE_KEY = 'QDREADER_COOKIE';
const SIGN_URL = 'https://api.120399.xyz/qdreader/sign';
const FINISH_URL = 'https://magev6.if.qidian.com/argus/api/v1/video/adv/finishWatch';
// 抓包里这个广告任务的 taskId。每天有 3 个奖励，是 3 个不同的 taskId，
// 尾号依次 +1（2026-12-09 是 ...384、...385、...386），每个各做 3 次
// finishWatch（gradientLevel 1、2、3）拿 1 个奖励。
// 注意：第 1 级请求体带 banId=0，第 2、3 级不带（抓包实测）。
const TASK_IDS = ['1274511773194256384', '1274511773194256385', '1274511773194256386'];
const UA = 'QDReaderAppStore/5.9.480 (iPhone; iOS 27.0.1; Scale/3.00)';

function parseCookie(str) {
  const out = {};
  (str || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}

// 给一次网络请求加单独超时，超时就直接报错，不干等到脚本超时。
// 注意：Surge 里没有 $task，要用 $httpClient.post。
function fetchWithTimeout(opt, ms) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; reject(new Error('请求超时 ' + ms + 'ms')); }
    }, ms);
    $httpClient.post(opt, function(error, response, data) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve({ body: data, status: response && response.status });
    });
  });
}

// 调签名服务，给一次 finishWatch 现算签名头。
// 返回一个可直接拼到请求头里的对象；拿不到就返回 null。
function signRequest(cookie, formBody) {
  return new Promise(resolve => {
    const c = parseCookie(cookie);
    const payload = {
      qdh: c.QDH || '',
      qdheader: c.QDHeader || '',
      url: FINISH_URL,
      method: 'post',
      data: formBody,
      uid: c.uid || '',
      guid: c.ywguid || '',
      qimei: c.qid || '',
      qimei36: c.qidth || ''
    };
    fetchWithTimeout({
      url: SIGN_URL,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }, 15000).then(resp => {
      let obj = {};
      try { obj = JSON.parse(resp.body || '{}'); } catch (e) { obj = {}; }
      // 签名服务返回的形态不固定，这里按几种常见形态取签名头
      const h = obj.headers || (obj.data && obj.data.headers) || obj.data || obj;
      const headers = {};
      ['qdsign', 'borgus', 'ibex', 'tstamp', 'sdksign', 'helios'].forEach(k => {
        if (h[k]) headers[k] = h[k];
      });
      // 至少要有 qdsign 或 borgus 才算签上了
      if (headers.qdsign || headers.borgus) {
        resolve(headers);
      } else {
        console.log('[QDReaderAdv] 签名服务返回异常: ' + (resp.body || '').slice(0, 200));
        resolve(null);
      }
    }, err => {
      console.log('[QDReaderAdv] 签名服务请求失败: ' + err);
      resolve(null);
    });
  });
}

function finishWatch(cookie, taskId, level) {
  return new Promise(async resolve => {
    // 抓包实测：第 1 级带 banId=0，第 2、3 级不带
    const formBody = level === 1
      ? 'banId=0&gradientLevel=1&h5=0&taskId=' + taskId + '&type=1'
      : 'gradientLevel=' + level + '&h5=0&taskId=' + taskId + '&type=1';
    const signHeaders = await signRequest(cookie, formBody);
    if (!signHeaders) {
      resolve({ ok: false, error: '签名失败' });
      return;
    }
    const headers = Object.assign({
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': UA,
      'Accept': 'application/json',
      'Cookie': cookie
    }, signHeaders);
    fetchWithTimeout({
      url: FINISH_URL,
      headers: headers,
      body: formBody
    }, 15000).then(resp => {
      let obj = {};
      try { obj = JSON.parse(resp.body || '{}'); } catch (e) { obj = {}; }
      resolve({ ok: obj.Result === 0, result: obj.Result, rewardList: (obj.Data && obj.Data.RewardList) || [] });
    }, err => {
      resolve({ ok: false, error: String(err) });
    });
  });
}

async function main() {
  const cookie = $persistentStore.read(COOKIE_KEY);
  if (!cookie) {
    $notification.post('起点广告加点', '', '没有找到 Cookie，先打开起点 App 进一次福利中心抓取');
    $done();
    return;
  }
  // 看 3 个广告拿 1 个奖励，一共 3 个奖励（3 个不同的 taskId，各做 3 次）
  const ROUNDS = 3;
  const rewards = [];
  const errors = [];
  for (let round = 1; round <= ROUNDS; round++) {
    const taskId = TASK_IDS[round - 1];
    for (let level = 1; level <= 3; level++) {
      const r = await finishWatch(cookie, taskId, level);
      if (!r.ok) {
        errors.push('第 ' + round + ' 次第 ' + level + ' 级失败：' + (r.error || ('Result ' + r.result)));
        break;
      }
      (r.rewardList || []).forEach(x => { if (x.Desc) rewards.push(x.Desc); });
      console.log('[QDReaderAdv] 第 ' + round + ' 次 gradientLevel ' + level + ' 完成');
    }
  }
  let msg = '';
  if (rewards.length) msg += '拿到奖励：' + rewards.join('、') + '（共 ' + rewards.length + ' 个）';
  if (errors.length) msg += (msg ? '\n' : '') + errors.join('\n');
  if (!msg) msg = '3 次都完成了，本次没有新奖励';
  $notification.post('起点广告加点', '', msg);
  $done();
}

main();

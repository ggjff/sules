// QDReader 广告加点任务（激励任务）
// 来源：用户 2026-12-09 抓到的真实 finishWatch 请求（Surge 归档）。
// 做法：先拉 mainPage 拿当天可做的“广告·加点！”任务（TaskType 300，
// Status 0 或 2），每个 taskId 连调 3 次 finishWatch，
// gradientLevel 依次 1、2、3，第 3 次返回奖励（实测：6点章节卡，1天）。
// 每天 3 个奖励，是 3 个不同的 taskId。
// 签名：每次请求都要现算签名，走 QDReader 模块同款签名服务
// （api.120399.xyz/qdreader/sign），和手机上那个模块用的是同一个服务。
// Cookie：复用 QDReader 模块抓到的那份（$persistentStore 的 QDREADER_COOKIE）。
//
// 用法：把这个 js 和下面的 sgmodule 一起加进 Surge，
// 每天跑一次即可（cron 由 sgmodule 定）。

const COOKIE_KEY = 'QDREADER_COOKIE';
const SIGN_URL = 'https://api.120399.xyz/qdreader/sign';
const FINISH_URL = 'https://magev6.if.qidian.com/argus/api/v1/video/adv/finishWatch';
const MAINPAGE_URL = 'https://h5.if.qidian.com/argus/api/v2/video/adv/mainPage';
const MAINPAGE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/QDReader';
const MAINPAGE_REFERER = 'https://h5.if.qidian.com/new/welfareCenter/?_viewmode=0&_smode=1';
// 兜底 taskId（2026-12-09 的 3 个）。拉不到任务列表时用这份。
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

// GET 一次，带单独超时。注意：Surge 里没有 $task，要用 $httpClient。
function getWithTimeout(opt, ms) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; reject(new Error('请求超时 ' + ms + 'ms')); }
    }, ms);
    $httpClient.get(opt, function(error, response, data) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve({ body: data, status: response && response.status });
    });
  });
}

// 拉任务列表，返回当前可做的广告加点 taskId 数组；拿不到返回 null。
// 2026-12-29 扩展：递归扫 mainPage 整个 Data（不只 ReadingPageTaskModule），
// 收集所有 TaskType 300 且 Status 0/2 的任务，限时惊喜那组若在别的模块里也能拿到；
// 另外标题含“限时/惊喜”的任务不管 TaskType 也收（Status 0/2）。
function collectTasks(node, out, seen) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach(x => collectTasks(x, out, seen)); return; }
  const id = node.TaskId || node.taskId;
  if (id && !seen[String(id)]) {
    const title = String(node.Title || node.TaskName || node.Name || node.Desc || '');
    const statusOk = node.Status === 0 || node.Status === 2 || node.status === 0 || node.status === 2;
    if (statusOk && (node.TaskType === 300 || /限时|惊喜/.test(title))) {
      seen[String(id)] = true;
      out.push(String(id));
    }
  }
  Object.keys(node).forEach(k => collectTasks(node[k], out, seen));
}

function fetchTaskList(cookie) {
  return new Promise(async resolve => {
    const signHeaders = await signRequest(cookie, MAINPAGE_URL, 'get', '');
    const headers = Object.assign({
      'User-Agent': MAINPAGE_UA,
      'Referer': MAINPAGE_REFERER,
      'Accept': '*/*',
      'Accept-Encoding': 'identity',
      'Cookie': cookie
    }, signHeaders || {});
    getWithTimeout({
      url: MAINPAGE_URL,
      headers: headers
    }, 15000).then(resp => {
      let obj = {};
      try { obj = JSON.parse(resp.body || '{}'); } catch (e) { obj = {}; }
      const ids = [];
      collectTasks(obj.Data || {}, ids, {});
      resolve(ids.length ? ids : null);
    }, err => {
      resolve(null);
    });
  });
}

// 调签名服务，给一次请求现算签名头。
// 返回一个可直接拼到请求头里的对象；拿不到就返回 null。
function signRequest(cookie, url, method, data) {
  return new Promise(resolve => {
    const c = parseCookie(cookie);
    const payload = {
      qdh: c.QDH || '',
      qdheader: c.QDHeader || '',
      url: url,
      method: method,
      data: data || '',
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
        resolve(null);
      }
    }, err => {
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
    const signHeaders = await signRequest(cookie, FINISH_URL, 'post', formBody);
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
  // 先拉任务列表拿当天的 taskId，拿不到就用写死的兜底
  let taskIds = await fetchTaskList(cookie);
  if (!taskIds) {
    taskIds = TASK_IDS;
  }
  // 看 3 个广告拿 1 个奖励，一共 3 个奖励（3 个不同的 taskId，各做 3 次）
  const rewards = [];
  const errors = [];
  for (let i = 0; i < taskIds.length; i++) {
    const taskId = taskIds[i];
    const round = i + 1;
    for (let level = 1; level <= 3; level++) {
      const r = await finishWatch(cookie, taskId, level);
      if (!r.ok) {
        errors.push('第 ' + round + ' 次第 ' + level + ' 级失败：' + (r.error || ('Result ' + r.result)));
        break;
      }
      (r.rewardList || []).forEach(x => { if (x.Desc) rewards.push(x.Desc); });
    }
  }
  let msg = '';
  if (rewards.length) msg += '拿到奖励：' + rewards.join('、') + '（共 ' + rewards.length + ' 个）';
  if (errors.length) msg += (msg ? '\n' : '') + errors.join('\n');
  if (!msg) msg = '任务都完成了，本次没有新奖励';
  $notification.post('起点广告加点（含限时惊喜）', '', msg);
  $done();
}

main();

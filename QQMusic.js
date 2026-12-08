/*
  QQ音乐绿钻成长值签到 — 自己写的干净版（无混淆）
  适用：Surge / Quantumult X / Loon

  原理：
  1. 首次使用：打开 QQ 音乐 App，在「我的 → 会员 → 每日签到」手动签到一次，
     脚本会把这次签到请求的 Cookie、请求地址和请求体保存下来。
  2. 之后每天定时任务把保存的请求原样重放一次，完成签到。
     平时打开 QQ 音乐时，musicu.fcg 的请求会顺带刷新保存的 Cookie。

  注意：
  - 签的是绿钻成长值，不是直接送会员天数；连续签到的天数用来在 App 内
    「签到领会员」活动里兑换会员体验天数（7 天 / 14 天 / 21 天）。
  - 签到请求地址里带 sign 参数，放久了可能过期；如果某天自动签到失败，
    在 App 里再手动签一次即可刷新。
*/

(function () {
  // ---------- 环境判断 ----------
  var isQX = typeof $task !== 'undefined';
  var isSurge = typeof $httpClient !== 'undefined' && typeof $persistentStore !== 'undefined';

  // ---------- 常量 ----------
  var KEY_COOKIE = 'qqmusic_cookie';
  var KEY_URL = 'qqmusic_request_url';
  var KEY_HEADERS = 'qqmusic_request_headers';
  var KEY_BODY = 'qqmusic_request_body';

  // 绿钻成长值签到请求（u6.y.qq.com）
  var SIGN_URL_RE = /^https:\/\/u6\.y\.qq\.com\/cgi-bin\/musics\.fcg\?_webcgikey=EveryDaySignLvzScore&_=\d+&sign=\w+/;
  // 任意 musicu.fcg 请求都带有最新 Cookie，用来静默刷新
  var COOKIE_URL_RE = /^http:\/\/u6\.y\.qq\.com\/cgi-bin\/musicu\.fcg/;

  // ---------- 存储 / 通知 / 请求 ----------
  function read(key) {
    if (isQX) return $prefs.valueForKey(key);
    return $persistentStore.read(key);
  }

  function write(value, key) {
    if (isQX) return $prefs.setValueForKey(value, key);
    return $persistentStore.write(value, key);
  }

  function notify(title, subtitle, message) {
    if (isQX) $notify(title, subtitle, message);
    else $notification.post(title, subtitle, message);
    console.log(title + '\n' + subtitle + '\n' + message);
  }

  // 定时任务结束
  function doneCron() {
    if (isQX) $done();
    else $done();
  }

  // 请求改写结束（不改动原请求，放行）
  function doneRequest() {
    if (isQX) $done();
    else $done({});
  }

  function post(options, callback) {
    if (isQX) {
      $task.fetch(options).then(
        function (resp) { callback(null, resp, resp.body); },
        function (reason) { callback(reason && reason.error ? reason.error : reason, null, null); }
      );
    } else {
      $httpClient.post(options, function (error, response, body) {
        callback(error, response, body);
      });
    }
  }

  function getCookie(headers) {
    if (!headers) return null;
    return headers.Cookie || headers.cookie || null;
  }

  // ---------- 请求改写：抓 Cookie / 抓签到请求 ----------
  if (typeof $request !== 'undefined') {
    var url = $request.url || '';

    // musicu.fcg：刷新 Cookie
    if (COOKIE_URL_RE.test(url)) {
      var cookie = getCookie($request.headers);
      if (cookie) {
        var saved = read(KEY_COOKIE);
        if (!saved) {
          write(cookie, KEY_COOKIE);
          notify('QQ音乐', '首次获取Cookie成功', 'Cookie已保存');
        } else if (saved !== cookie) {
          write(cookie, KEY_COOKIE);
          console.log('QQ音乐: Cookie已更新');
        }
      }
      doneRequest();
      return;
    }

    // 不是签到请求，放行
    if (!SIGN_URL_RE.test(url)) {
      doneRequest();
      return;
    }

    // 签到请求：保存地址、请求头、请求体
    write(url, KEY_URL);
    write(JSON.stringify($request.headers || {}), KEY_HEADERS);
    write($request.body || '', KEY_BODY);
    notify('QQ音乐', '获取参数成功', '请求数据已成功保存');
    doneRequest();
    return;
  }

  // ---------- 定时任务：重放签到请求 ----------
  var savedUrl = read(KEY_URL);
  var savedHeadersRaw = read(KEY_HEADERS);
  var savedBody = read(KEY_BODY);
  var savedCookie = read(KEY_COOKIE);

  if (!savedUrl || !savedHeadersRaw || typeof savedBody === 'undefined') {
    notify('QQ音乐', '错误', '未找到存储的请求数据，请先在 App 内手动签到一次');
    doneCron();
    return;
  }

  if (!savedCookie) {
    notify('QQ音乐', '错误', '未找到存储的Cookie，请先打开一次 QQ 音乐');
    doneCron();
    return;
  }

  var savedHeaders;
  try {
    savedHeaders = JSON.parse(savedHeadersRaw);
  } catch (e) {
    notify('QQ音乐', '错误', '存储的请求头解析失败，请重新手动签到一次');
    doneCron();
    return;
  }
  savedHeaders.Cookie = savedCookie;

  post({ url: savedUrl, headers: savedHeaders, body: savedBody, method: 'POST' }, function (error, response, body) {
    if (error) {
      notify('QQ音乐', '请求重放失败', String(error));
      doneCron();
      return;
    }

    var obj;
    try {
      obj = JSON.parse(body);
    } catch (e) {
      notify('QQ音乐', '错误', '解析响应失败: ' + e);
      doneCron();
      return;
    }

    var data = obj && obj.req_0 && obj.req_0.data;
    var code = obj && obj.req_0 ? obj.req_0.code : null;

    if (code !== 0 && code !== null) {
      notify('QQ音乐', '签到失败', '接口返回 code: ' + code);
    } else if (data && typeof data.Total !== 'undefined' && data.Total !== null) {
      // Total 为本次签到获得的成长值；为 0 一般表示今日已签过
      if (data.Total === 0) {
        notify('QQ音乐绿钻成长值签到', '今日已签到', '本次没有新增成长值');
      } else {
        notify('QQ音乐绿钻成长值签到', '签到成功', '获得 ' + data.Total + ' 成长值');
      }
    } else if (data && data.Msg) {
      notify('QQ音乐绿钻成长值签到', '签到失败', '失败原因：' + data.Msg);
    } else {
      notify('QQ音乐', '获取数据失败', 'QQ音乐签到失败');
    }
    doneCron();
  });
})();

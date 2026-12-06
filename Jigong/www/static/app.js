/* 记工客户端 · 原生 JS 单页应用 */
'use strict';

/* ---------- 启动安全网（老安卓 WebView 兼容） ----------
   1) 全局错误横幅：任何未捕获异常都显示在顶部小横幅里，不再静默白屏；
   2) localStorage 探活：个别机型在 file:// 下访问 localStorage 会抛错，
      坏了就用内存实现顶替（本次打开能正常记工，只是数据不跨重启）；
   3) lsGet：顶层读本地存储一律走它，抛错返回空，绝不让存储问题带崩整个脚本。 */
let _errShown = 0;
function showFatalError(msg) {
  try {
    let bar = document.getElementById('err-banner');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'err-banner';
      bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;background:#b02a1e;color:#fff;font-size:13px;line-height:1.5;padding:8px 38px 8px 12px;box-shadow:0 2px 8px rgba(0,0,0,.25)';
      const x = document.createElement('span');
      x.textContent = '✕';
      x.style.cssText = 'position:absolute;top:6px;right:12px;cursor:pointer;font-size:15px';
      x.onclick = () => { try { bar.remove(); } catch (e) {} };
      const t = document.createElement('span');
      t.id = 'err-banner-msg';
      bar.appendChild(t);
      bar.appendChild(x);
      (document.body || document.documentElement).appendChild(bar);
    }
    const m = document.getElementById('err-banner-msg');
    if (m) m.textContent = '出错了：' + msg + '（本地记工仍可继续用）';
  } catch (e) {}
}
window.addEventListener('error', e => { if (_errShown++ < 3) showFatalError((e && e.message) || '未知错误'); });
window.addEventListener('unhandledrejection', e => {
  if (_errShown++ < 3) { const r = e && e.reason; showFatalError((r && r.message) || String(r || '未知错误')); }
});
(function probeLocalStorage() {
  let ok = false;
  try { localStorage.setItem('__jg_probe__', '1'); localStorage.removeItem('__jg_probe__'); ok = true; } catch (e) {}
  if (ok) return;
  const mem = {};
  const shim = {
    getItem: k => (Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null),
    setItem: (k, v) => { mem[k] = String(v); },
    removeItem: k => { delete mem[k]; },
    clear: () => { Object.keys(mem).forEach(k => delete mem[k]); },
    key: i => Object.keys(mem)[i] || null,
  };
  Object.defineProperty(shim, 'length', { get: () => Object.keys(mem).length });
  let installed = false;
  try { Object.defineProperty(window, 'localStorage', { value: shim, configurable: true }); installed = true; } catch (e) {}
  if (!installed) showFatalError('本地存储不可用，本次打开记的工退出后不会保留');
})();
function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }

/* ---------- 基础状态 ---------- */
const $ = (s, el) => (el || document).querySelector(s);
const $$ = (s, el) => [...(el || document).querySelectorAll(s)];
/* 内置服务器地址（公网大门）：地址写死在客户端里，设置里不显示、也不能改（v2.1.1 起
   自定义地址功能整体下线）。网页版同源优先（给它发页面的就是服务器本身，公网打开时
   同源即内置地址）；App 内打包打开时用内置地址。旧版存过的自定义地址一律忽略并清除。 */
const PRESET_BASE = 'http://47.104.15.72';
/* 本客户端版本（应用内更新比对用）：APK 里优先读原生桥 appVersionCode()（= 安装包的
   versionCode），网页/PWA 用这两个常量。发新版时三处一起改：这里、AndroidManifest.xml、
   服务器 data/app-version.json。 */
const CLIENT_VERSION_CODE = 23;
const CLIENT_VERSION_NAME = '2.1.1';
try { localStorage.removeItem('jg_api_key'); } catch (e) {}   // 旧版「密钥直连」已下线：客户端只用账号密码登录
try { localStorage.removeItem('jg_api_base'); } catch (e) {}   // v2.1.1：自定义服务器地址已下线，存过的覆盖值清掉，一律用内置地址
const state = {
  token: lsGet('jg_token') || '',
  role: lsGet('jg_role') || '',
  username: lsGet('jg_username') || '',
  displayName: lsGet('jg_display_name') || '',
  workerId: +(lsGet('jg_worker_id') || 0),
  workerName: lsGet('jg_worker_name') || '',
  page: 'dashboard',
  pendingCount: 0,
  signPending: 0,            // 工人待签字文件数（待签字入口角标）
  local: true,               // 本地模式：未连接服务器时用本地数据，打开就能记工
  offlineAuto: false,        // 镜像模式（v2.0.14）：有令牌但网络不通，自动改从本机镜像（完整副本）读写；联网后自动推改动、拉新镜像、切回服务器模式
  syncing: false,
  lastSync: +(lsGet('jg_last_sync') || 0),
  workers: [], sites: [], teams: [], pieceItems: [],
  settings: null,       // 系统配置（包月标准天数、公司名称等）
};
/* 当前生效的服务器地址：同源（http 打开时，给它发页面的服务器）> 内置地址（App 内打包打开时）。
   没有任何用户可改的覆盖：自定义地址已下线，jg_api_base 在启动时清除。 */
function apiBase() {
  return location.protocol.startsWith('http') ? '' : PRESET_BASE;
}

/* 旧扫码报工链接形如 /?site_code=XXXX：先把 code 存下来，进 App 时消费掉并提示一句（报工已下线） */
(function captureSiteCode() {
  try {
    const code = new URLSearchParams(location.search).get('site_code');
    if (code) {
      localStorage.setItem('jg_site_code', code);
      try { history.replaceState(null, '', location.pathname); } catch (e) {} // file:// 下个别 WebView 会抛错，忽略
    }
  } catch (e) {}
})();

function companyName() { return (state.settings && state.settings.company_name) || ''; }
function applyBrand() {
  const name = companyName() || '记工';
  const b = $('#brand-name'); if (b) b.textContent = name;
  const t = $('#login-title'); if (t) t.textContent = name;
  document.title = name + ' · 工地记工算工资';
}
const PAY_TYPES = ['按天', '按时', '计件', '包月'];
const UNIT_LABEL = { '按天': '元/天', '按时': '元/时', '计件': '元/件', '包月': '元/月' };
const QTY_LABEL = { '按天': '天数', '按时': '小时', '计件': '件数', '包月': '月数' };
const money = n => '¥' + (Math.round((+n || 0) * 100) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/* 日历格子专用紧凑金额（v2.0.17）：整元不带小数、大额用「万」。手机上格子只有
   四十来像素宽，¥12,345.67 全写必被裁掉——这是考勤表在手机上显示不全的主因之一 */
const calMoney = n => {
  const v = Math.round((+n || 0) * 100) / 100;
  if (Math.abs(v) >= 10000) return '¥' + (Math.round(v / 1000) / 10).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + '万';
  return '¥' + (Number.isInteger(v) ? String(v) : v.toFixed(2));
};
const fmtQty = n => String(Math.round((+n || 0) * 100) / 100); // 数量显示：2 而不是 2.0
const esc = s => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayStr = () => { const d = new Date(); return d.toISOString().slice(0, 10); };
const monthStr = (d) => (d || new Date()).toISOString().slice(0, 7);
function shiftMonth(m, delta) { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + delta, 1); return d.toISOString().slice(0, 7); }
/* 年月选择器：老安卓 WebView 对 month 类型的原生输入框支持差（点不开），月份纯文字标签又点不动，
   统一改用「年 select + 月 select」：点任意一个下拉就能跳到任意月份。id 唯一，值格式 'YYYY-MM'。 */
function monthPickerHTML(id, value) {
  const [y, m] = (value || monthStr()).split('-').map(Number);
  const nowY = new Date().getFullYear();
  const years = [];
  for (let yy = nowY - 4; yy <= nowY + 1; yy++) years.push(yy);
  if (!years.includes(y)) years.unshift(y);
  return `<span class="month-pick"><select id="${id}-y" aria-label="年">${years.map(yy => `<option value="${yy}" ${yy === y ? 'selected' : ''}>${yy}年</option>`).join('')}</select><select id="${id}-m" aria-label="月">${Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}" ${i + 1 === m ? 'selected' : ''}>${i + 1}月</option>`).join('')}</select></span>`;
}
function monthPickerBind(id, onChange) {
  const read = () => `${$('#' + id + '-y').value}-${String($('#' + id + '-m').value).padStart(2, '0')}`;
  $('#' + id + '-y').onchange = () => onChange(read());
  $('#' + id + '-m').onchange = () => onChange(read());
}

function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.add('hidden'), ms);
}

/* ---------- 应用层加密通道（v2.0.13） ----------
   公网入口还是 HTTP 明文时，在软件层再套一条加密通道：
   - 服务器有一对 RSA-2048 密钥（公钥经 /api/app/pubkey 公开）。本 APK 里内置了
     同一把公钥（下方 PINNED 常量，与服务器 data/server-keys.json 里的那把一致）：
     App 登录只认内置公钥，取到的公钥只做比对——路上有人换了公钥也骗不到密码。
     网页/PWA 没有内置公钥，用取到的那把（能防偷听，防不了有人篡改通道本身）。
   - 登录时随机生成 AES-256 会话密钥：公钥包裹会话密钥、会话密钥加密账号密码；
     服务器把会话密钥绑到令牌上，之后这个会话的请求/响应都走 AES-GCM 密文。
   - 会话密钥和令牌一起存在本机（localStorage），重启 App 不用重登、通道自动恢复；
     退出/被顶下线时一并清掉。
   - 这台设备/浏览器不支持 WebCrypto（老 WebView 等）时自动回退明文登录，
     设置页会如实显示「当前设备不支持加密通道」，绝不把人挡在门外。
   - 换服务器密钥 = 换一把锁：要同时发新版 App（内置新公钥），见 README。 */
const PINNED_PUBKEY_KID = '66eac3188e06a626';
const PINNED_PUBKEY_PEM = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA1cnv3T3W5o6sdJoocA7+
7CSRoR12dyCMNojL/cn7dN6z1I7WAeszCAvk2Nf77Ks9Jq2yXU0ZZhIZUc8XH7K8
TlNZUSLElxGRc8DZKDd336mjTIu9ogvg+bTtjjaC19Z2XNB8nju2fWoGJvrK2y3X
BMPF5S9zBKzFtuKanaFFdT9I5dMJKWOuCMENHLrqfhcds9/dY2M0MmHWCyBTpiKr
R6BbmzWCLm+hVXaPd9HEzrc6EyDjwu79RvfOCN+917UjHgzsfA8hOReVDAbkPDlw
yTZNNE4f4mTOunrsVMTRAOhdGM8pyvNQMSNaNutXBMA0qt0YOue3rCKf1zSvjsz7
NwIDAQAB
-----END PUBLIC KEY-----`;
const ENC_EXCLUDED_PATHS = ['/api/app/version', '/api/app/download', '/api/app/pubkey', '/api/login/encrypted'];
const JGEnc = {
  supported: !!(window.crypto && crypto.subtle && crypto.subtle.importKey
                && crypto.subtle.generateKey && crypto.subtle.encrypt),
  active: false,     // 本次登录会话已建立加密通道
  key: null,         // CryptoKey（AES-GCM 会话密钥）
  _pubCache: null,   // 网页端取到的服务器公钥 {kid, key}
};
function b64encodeBytes(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64decodeBytes(b64) {
  const s = atob(b64);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}
async function encImportPubkey(pem) {
  const der = b64decodeBytes(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''));
  return crypto.subtle.importKey('spki', der, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
}
async function encServerPubkey() {
  /* APK（本地 file:// 打开的打包客户端）：只认内置公钥；顺手取一份服务器的比对 kid，
     对不上也照内置的用（并在控制台留痕）。网页端：用取到的公钥。 */
  if (location.protocol === 'file:' || window.JigongBridge) {
    try {
      const r = await fetch(apiBase() + '/api/app/pubkey');
      if (r.ok) {
        const j = await r.json();
        if (j.kid !== PINNED_PUBKEY_KID) console.warn('服务器公钥与 App 内置公钥不一致，仍使用内置公钥');
      }
    } catch (e) { /* 取不到不挡登录，内置公钥足够 */ }
    return { kid: PINNED_PUBKEY_KID, key: await encImportPubkey(PINNED_PUBKEY_PEM) };
  }
  if (!JGEnc._pubCache) {
    const r = await fetch(apiBase() + '/api/app/pubkey');
    if (!r.ok) throw new Error('取服务器公钥失败');
    const j = await r.json();
    JGEnc._pubCache = { kid: j.kid, key: await encImportPubkey(j.publicKeyPem) };
  }
  return JGEnc._pubCache;
}
async function encEncrypt(key, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
  return { iv: b64encodeBytes(iv), data: b64encodeBytes(new Uint8Array(ct)) };
}
async function encDecrypt(key, env) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64decodeBytes(env.iv) }, key, b64decodeBytes(env.data));
  return new Uint8Array(pt);
}
async function encPersistKey() {
  if (!JGEnc.key) return;
  try {
    const raw = await crypto.subtle.exportKey('raw', JGEnc.key);
    localStorage.setItem('jg_enc_key', b64encodeBytes(new Uint8Array(raw)));
  } catch (e) {}
}
async function encRestore() {
  /* 启动时把上次登录存下的会话密钥读回来，通道随令牌一起恢复 */
  if (!JGEnc.supported || JGEnc.key) return;
  try {
    const b64 = lsGet('jg_enc_key');
    if (!b64) return;
    JGEnc.key = await crypto.subtle.importKey('raw', b64decodeBytes(b64), { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
    JGEnc.active = true;
  } catch (e) { JGEnc.key = null; JGEnc.active = false; }
}
function encClear() {
  JGEnc.key = null; JGEnc.active = false;
  try { localStorage.removeItem('jg_enc_key'); } catch (e) {}
}
function encStatusText() {
  if (!JGEnc.supported) return '当前设备不支持加密通道';
  if (JGEnc.active) return '加密通道已开启';
  return '未开启（登录后自动开启）';
}
/* 加密登录：成功返回解密后的登录响应对象。认证类错误（401/403/429）带 status 抛出、
   不回退（那就是服务器的正式答复）；通道类失败（老服务器没这个接口、网络、解密失败）
   抛出无 status 的错误，由 doLogin 回退明文登录。 */
async function encLogin(username, password) {
  const pub = await encServerPubkey();
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const raw = await crypto.subtle.exportKey('raw', key);
  const wrapped = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pub.key, raw);
  const env = await encEncrypt(key, new TextEncoder().encode(JSON.stringify({ username, password })));
  let resp;
  try {
    resp = await fetch(apiBase() + '/api/login/encrypted', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kid: pub.kid, wrappedKey: b64encodeBytes(new Uint8Array(wrapped)), iv: env.iv, data: env.data }),
    });
  } catch (e) { throw new Error('连不上服务器，检查网络后再试'); }
  if (!resp.ok) {
    let msg = '登录失败(' + resp.status + ')';
    try { msg = (await resp.json()).detail || msg; } catch (e) {}
    const err = new Error(msg);
    if ([401, 403, 429].includes(resp.status)) err.status = resp.status;
    throw err;
  }
  const payload = JSON.parse(new TextDecoder().decode(await encDecrypt(key, await resp.json())));
  JGEnc.key = key; JGEnc.active = true;
  await encPersistKey();
  return payload;
}
/* 请求超时与在途登记（v2.0.15）：api() 这条路以前是裸奔 fetch——没有
   AbortSignal、没有超时。链路中途卡死（响应体传一半停住，公网→nginx→SSH
   隧道→NAS 这条路上并不罕见）时 Promise 永不 settle：退出登录的确认处理
   串行 await 了同步和拉镜像，就这样被拖死（点退出毫无反应、顶栏永远
   「同步中…」，用户实报）。现在每个请求都有超时上限，自己建的中断控制器
   登记在 _inflightCtl 里，退出登录时 abortAllRequests() 一把全掐掉。
   JG_TIMEOUTS 集中放这里，方便按链路质量调：普通接口 30 秒，全量镜像是
   2.4 MB 大包（加密后约 3.2 MB）给足 60 秒。 */
const JG_TIMEOUTS = { api: 30000, mirror: 60000, pullFirst: 10000 };
const _inflightCtl = new Set();
function _fetchSignal(opts) {
  if (opts && opts.signal) return { signal: opts.signal, done: () => {} };   // 调用方自带（如 serverFetch 的 abortAfter）：用它的
  const ms = opts && opts.timeoutMs;
  if (!ms || typeof AbortController === 'undefined') return { signal: undefined, done: () => {} };
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  _inflightCtl.add(ctl);
  return { signal: ctl.signal, done: () => { clearTimeout(t); _inflightCtl.delete(ctl); } };
}
function abortAllRequests() {
  for (const ctl of Array.from(_inflightCtl)) { try { ctl.abort(); } catch (e) {} }
  _inflightCtl.clear();
}
/* 身份代次：每次清身份（退出/被顶/过期）都 +1（见 clearIdentity）。在途的
   同步/拉镜像在关键 await 之后比对代次，变了就悄悄收尾——迟到的网络结果
   不许把已经退出的身份「复活」，也不许再去动同步徽标。 */
let _authEpoch = 0;

/* 通道感知的 fetch：加密会话激活时，给 /api/ 请求（公开接口除外、仅字符串/无请求体）
   加 X-JG-Enc 头并把请求体加密成信封；响应带 X-JG-Enc 头时解密成普通 Response 返回，
   对所有调用方完全透明。服务器侧绑定失效（恢复过备份等）时自动退回明文重试一次。 */
async function encAwareFetch(url, opts) {
  const sig = _fetchSignal(opts || {});
  const fopts = { ...(opts || {}) };
  delete fopts.timeoutMs;
  if (sig.signal) fopts.signal = sig.signal;
  try {
    const base = apiBase();
    const path = base && url.startsWith(base) ? url.slice(base.length) : url;
    const bodyOk = fopts.body == null || typeof fopts.body === 'string';
    const useEnc = JGEnc.active && JGEnc.key && bodyOk && path.startsWith('/api/')
      && !ENC_EXCLUDED_PATHS.some(p => path.startsWith(p));
    if (!useEnc) return await fetch(url, fopts);
    const headers = { ...(fopts.headers || {}), 'X-JG-Enc': '1' };
    let body = fopts.body;
    if (typeof body === 'string' && body.length) {
      body = JSON.stringify(await encEncrypt(JGEnc.key, new TextEncoder().encode(body)));
    }
    const resp = await fetch(url, { ...fopts, headers, body });
    if (resp.status === 400) {
      try {
        const t = await resp.clone().text();
        if (t.includes('加密通道未建立') || t.includes('加密请求无法解密')) {
          encClear();
          return await fetch(url, fopts);
        }
      } catch (e) {}
    }
    if (resp.headers.get('x-jg-enc') !== '1') return resp;
    const pt = await encDecrypt(JGEnc.key, await resp.json());
    const h = new Headers();
    resp.headers.forEach((v, k) => {
      const lk = k.toLowerCase();
      if (lk !== 'content-length' && lk !== 'content-encoding' && lk !== 'x-jg-enc') h.set(k, v);
    });
    return new Response(pt, { status: resp.status, statusText: resp.statusText, headers: h });
  } finally { sig.done(); }
}

/* ---------- API 层 ---------- */
/* 服务器 id → 本机镜像行 id：转入镜像模式时，在途请求带着的还是服务器口径的
   id（工人/工地/计件项目/记录/借支），落到本地数据层前先按 server_id 换算成本机 id，
   换算不到（本机没有这行）就原样保留，让本地层按不存在处理。 */
function _srvToLocalId(coll, srvId) {
  const n = +srvId || 0;
  if (!n) return srvId;
  const row = ldb()[coll].find(x => x.server_id === n);
  return row ? row.id : srvId;
}
function _translateForLocal(path, opts) {
  const collOf = seg => ({ records: 'records', advances: 'advances', workers: 'workers',
    sites: 'sites', teams: 'teams', 'piece-items': 'piece_items' })[seg] || null;
  let p = path.replace(/^\/api\/admin\/(records|advances|workers|sites|teams|piece-items)\/(\d+)(\/purge)?/,
    (m0, seg, id, tail) => `/api/admin/${seg}/${_srvToLocalId(collOf(seg), id)}${tail || ''}`);
  p = p.replace(/([?&]worker_id=)(\d+)/, (m0, pre, id) => pre + _srvToLocalId('workers', id));
  let o = opts;
  if (opts && typeof opts.body === 'string' && opts.body) {
    try {
      const b = JSON.parse(opts.body);
      let touched = false;
      for (const [k, coll] of [['worker_id', 'workers'], ['site_id', 'sites'], ['piece_item_id', 'piece_items']]) {
        if (b[k]) { b[k] = _srvToLocalId(coll, b[k]); touched = true; }
      }
      if (Array.isArray(b.items)) for (const it of b.items) {
        if (it && it.worker_id) { it.worker_id = _srvToLocalId('workers', it.worker_id); touched = true; }
      }
      if (touched) o = { ...opts, body: JSON.stringify(b) };
    } catch (e) { /* 不是 JSON 就不动 */ }
  }
  return [p, o];
}

async function api(path, opts = {}) {
  if (state.local) return apiLocal(path, opts);   // 本地模式：走本地数据层（同名接口）
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
  const url = /^https?:\/\//.test(path) ? path : apiBase() + path;
  let resp;
  try {
    resp = await encAwareFetch(url, { ...opts, headers, timeoutMs: opts.timeoutMs || JG_TIMEOUTS.api });
  } catch (e) {
    /* 只有网络层失败（fetch 抛 TypeError）才转镜像模式；解密等其它错误不冒充断网。
       超时中断（AbortError）同理：等满 JG_TIMEOUTS 还没回来，这条链路跟断了没区别。
       转入成功就用本机镜像把这次请求办完（读直接出数、写落本机待同步），
       用户不该因为没网就被卡在报错页上——这正是 v2.0.14 要解决的「不在线也能登记看数据」。 */
    if (e && (e.name === 'TypeError' || e.name === 'AbortError') && state.token && await enterMirrorMode()) {
      const [p, o] = _translateForLocal(path, opts);
      return apiLocal(p, o);
    }
    const err = new Error('网络不通'); err.offline = true; throw err;
  }
  if (resp.status === 401) {
    /* v2.1.1 起多设备共存，服务器不再回 SESSION_REPLACED；任何 401 一律按普通登录失效处理 */
    onAuthLost(); throw new Error('登录已过期');
  }
  if (!resp.ok) {
    let msg = '请求失败(' + resp.status + ')';
    let detailObj = null;
    try { const j = await resp.json();
      if (j.detail && typeof j.detail === 'object') { detailObj = j.detail; msg = j.detail.message || msg; }
      else msg = j.detail || msg;
    } catch (e) {}
    const err = new Error(msg); err.status = resp.status; err.detailObj = detailObj; throw err;
  }
  const ct = resp.headers.get('content-type') || '';
  return ct.includes('application/json') ? resp.json() : resp;
}

/* 直连服务器的请求（不看 state.local）：本地模式下拿着令牌补传本地记录时用。
   401 抛带 auth 标记的错误，网络失败抛带 offline 标记的错误，交给调用方处理。 */
async function apiServer(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
  let resp;
  try {
    resp = await serverFetch(path, { ...opts, headers }, opts.timeoutMs || 10000);
  } catch (e) {
    const err = new Error('网络不通'); err.offline = true; throw err;
  }
  if (resp.status === 401) {
    const err = new Error('登录已过期'); err.auth = true;
    throw err;
  }
  if (!resp.ok) {
    let msg = '请求失败(' + resp.status + ')';
    let detailObj = null;
    try { const j = await resp.json();
      if (j.detail && typeof j.detail === 'object') { detailObj = j.detail; msg = j.detail.message || msg; }
      else msg = j.detail || msg;
    } catch (e) {}
    const err = new Error(msg); err.status = resp.status; err.detailObj = detailObj; throw err;
  }
  const ct = resp.headers.get('content-type') || '';
  return ct.includes('application/json') ? resp.json() : resp;
}

/* ---------- 鉴权头（导出/备份等直接 fetch 的地方用） ---------- */
function authHeaders() {
  const h = {};
  if (state.token) h['Authorization'] = 'Bearer ' + state.token;
  return h;
}

/* ---------- 文件下载（网页用浏览器下载；安卓 App 里走原生桥存到下载目录） ---------- */
async function downloadBlob(blob, filename) {
  if (window.JigongBridge && window.JigongBridge.saveFile) {
    try {
      const buf = await blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      window.JigongBridge.saveFile(filename, btoa(bin));
      toast('已保存到手机「下载」目录：' + filename);
      return;
    } catch (e) { /* 桥失败时退回浏览器下载 */ }
  }
  const u = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = u; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 4000);
}

/* ---------- 打印（单据/对工单） ----------
   网页/PWA 走 window.print()；安卓 APK 的 WebView 不响应 window.print()，
   走原生桥 JigongBridge.printPage()（系统打印框架渲染当前页，打印 CSS 同样生效），
   打印出来的是带双方签字图、签字时间和来源注记的完整单据，不是空白表格。 */
function printDoc() {
  if (window.JigongBridge && typeof window.JigongBridge.printPage === 'function') {
    try { window.JigongBridge.printPage(); return; } catch (e) { /* 桥失败退回网页打印 */ }
  }
  window.print();
}

/* ---------- 应用内更新（v2.0.7，用户原话：「再更新一个应用内更新功能」） ----------
   服务器把最新版信息放在 GET /api/app/version（公开接口，读 data/app-version.json），
   安装包放在 GET /api/app/download（data/jigong.apk）。客户端启动时（服务器模式，
   每次启动只查一次）比对版本号：服务器 versionCode 比自己大就弹更新单（新版本号 +
   更新说明 +「立即更新」/「以后再说」，可关掉不强制）。
   - APK：自己的版本号优先读原生桥 appVersionCode()；点更新走桥 downloadAndInstall()
     下载新包并拉起系统安装（同签名覆盖安装，不用卸载）。
   - 网页/PWA：没有安装包可装，「立即更新」就是刷新到服务器上的最新外壳。
   设置页有「检查更新」手动入口（显示当前版本），本地模式点检查会提示先登录。 */
let _updateCheckedThisLaunch = false;

function ownVersionCode() {
  if (window.JigongBridge && typeof window.JigongBridge.appVersionCode === 'function') {
    try { const c = parseInt(window.JigongBridge.appVersionCode(), 10); if (c > 0) return c; } catch (e) { /* 桥坏了用常量兜底 */ }
  }
  return CLIENT_VERSION_CODE;
}

async function checkAppUpdate(manual) {
  if (state.local) {
    if (manual) toast('现在是本地模式，先在上面登录服务器才能检查更新', 2800);
    return;
  }
  let info;
  try { info = await apiServer('/api/app/version'); }
  catch (e) { if (manual) toast('检查更新失败：' + e.message, 2800); return; }
  if (!info || !info.versionCode || info.versionCode <= ownVersionCode()) {
    if (manual) toast(`已是最新版本（v${CLIENT_VERSION_NAME}）`);
    return;
  }
  /* 自动检查时若正被结账拦截锁住、或已有弹窗在展示，就先不打扰（下次启动/手动检查再说） */
  if (!manual && (sigGateActive() || !$('#modal-mask').classList.contains('hidden'))) return;
  showUpdateSheet(info);
}

function showUpdateSheet(info) {
  openModal('发现新版本', `
    <p>新版本：<b>v${esc(info.versionName || '')}</b>（你现在是 v${CLIENT_VERSION_NAME}）</p>
    ${info.notes ? `<p class="muted" style="white-space:pre-wrap;margin-top:8px">${esc(info.notes)}</p>` : ''}
    <div class="toolbar" style="margin-top:16px">
      <button class="btn primary big" id="upd-go">立即更新</button>
      <button class="btn big" id="upd-later">以后再说</button>
    </div>`);
  $('#upd-later').onclick = () => closeModal();
  $('#upd-go').onclick = () => { closeModal(); startAppUpdate(info); };
}

function startAppUpdate(info) {
  const raw = info.apkUrl || '/api/app/download';
  const url = /^https?:\/\//.test(raw) ? raw : (apiBase() + raw);
  if (window.JigongBridge && typeof window.JigongBridge.downloadAndInstall === 'function') {
    try {
      window.JigongBridge.downloadAndInstall(url);
      toast('正在下载新版本，下载完会自动打开安装', 3200);
      return;
    } catch (e) { /* 桥失败退回网页刷新 */ }
  }
  /* 网页/PWA：刷新到最新外壳（顺带催一下 Service Worker 检查更新） */
  toast('正在刷新到最新版本…');
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistration) {
      navigator.serviceWorker.getRegistration().then(reg => { if (reg) reg.update(); }).catch(() => {});
    }
  } catch (e) {}
  setTimeout(() => { try { location.reload(); } catch (e) {} }, 600);
}

/* 启动自动检查：只在服务器模式、每次启动最多查一次 */
function maybeCheckAppUpdate() {
  if (_updateCheckedThisLaunch || state.local || !state.token) return;
  _updateCheckedThisLaunch = true;
  checkAppUpdate(false);
}

/* ---------- 同步引擎 ----------
   读：各页面先渲染本地缓存、再向服务器拉最新（页面里各自实现缓存兜底）；
       syncNow() 还会把常用数据预取进缓存，离线打开也能看。
   写：离线报工进 outbox 队列，按提交顺序逐条补发；服务器拒绝的条目标记失败原因、
       留在队列里等人工处理，不静默丢弃。
   冲突策略：已审核/已结算的数据以服务器为准（本地只是缓存副本，刷新即覆盖）；
       本地待同步的报工只追加不覆盖，所以不会互相冲掉。 */
const OUTBOX_KEY = 'jg_outbox';
const getOutbox = () => { try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]'); } catch (e) { return []; } };
const setOutbox = q => { localStorage.setItem(OUTBOX_KEY, JSON.stringify(q)); updateSyncUI(); };

const fmtClock = ts => { const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
function syncStateInfo() {
  if (state.local) {
    if (state.offlineAuto) { const n = countPendingSync(); return { cls: 'off', text: n ? `离线 · 待同步 ${n}` : '离线 · 本机数据' }; }
    if (state.token) { const n = countPendingSync(); if (n) return { cls: 'warn', text: `待同步 ${n}` }; }
    return { cls: 'warn', text: '本地模式' };
  }
  const n = getOutbox().length + countPendingSync();   // 待同步 = 离线报工队列 + 本机待传（记录/借支/结算单/签字）
  if (!navigator.onLine) return { cls: 'off', text: n ? `离线 · 待同步 ${n}` : '离线' };
  if (state.syncing) return { cls: 'busy', text: '同步中…' };
  if (n) return { cls: 'warn', text: `待同步 ${n}` };
  return { cls: 'ok', text: state.lastSync ? `已同步 ${fmtClock(state.lastSync)}` : '已同步' };
}
/* 本机镜像元信息（上次全量同步时间 + 各表条数）：缓存在内存变量里，
   避免每次刷新同步徽标都去解析整份本地库（镜像有几 MB，解析不便宜） */
let _mirrorMeta = undefined;
function mirrorMeta() {
  if (_mirrorMeta === undefined) {
    try { _mirrorMeta = ldb().mirror || null; } catch (e) { _mirrorMeta = null; }
  }
  return _mirrorMeta;
}
function mirrorInfoText() {
  const m = mirrorMeta();
  if (!m || !m.counts) return '还没有镜像（登录服务器后自动建立）';
  const c = m.counts;
  return `记工 ${c.records || 0} 条 · 借支 ${c.advances || 0} 笔 · 结算单 ${c.settlements || 0} 张 · 工人 ${c.workers || 0} 人`;
}
function mirrorTimeText() {
  const m = mirrorMeta();
  if (!m || !m.at) return '尚未同步过';
  try { return new Date(m.at).toLocaleString('zh-CN'); } catch (e) { return m.at; }
}
function updateSyncUI() {
  const info = syncStateInfo();
  const btn = $('#sync-btn');
  if (btn) { btn.textContent = info.text; btn.className = 'sync-pill ' + info.cls; }
  const el = $('#sync-status');
  if (el) { el.textContent = info.text; el.className = 'sync-status ' + info.cls; }
  const side = $('#sync-status-side'); if (side) side.textContent = info.text;
  const pf = $('#pf-sync-status'); if (pf) pf.textContent = info.text;
  const pft = $('#pf-sync-time'); if (pft) pft.textContent = state.lastSync ? new Date(state.lastSync).toLocaleString('zh-CN') : '尚未同步';
  const pfn = $('#pf-outbox-count'); if (pfn) pfn.textContent = getOutbox().length;
  const mi = $('#pf-mirror-info'); if (mi) mi.textContent = mirrorInfoText();
  const mt = $('#pf-mirror-time'); if (mt) mt.textContent = mirrorTimeText();
  const pc = $('#pf-pending-count'); if (pc) { try { pc.textContent = countPendingSync(); } catch (e) {} }
  try { updateGuardUI(); } catch (e) {}   // 变空保险横幅/设置页状态行跟着每次同步 UI 刷新走
}
function updateSyncBadge() { updateSyncUI(); }  // 兼容旧调用名
function updateNetBadge() { updateSyncUI(); }    // 兼容旧调用名
/* 离线横幅两种形态：① 退出登录后的离线工作（带「去登录」按钮）；
   ② 镜像模式（有令牌、纯粹是网络不通，不需要再登录，按钮藏起来） */
function updateOfflineBanner() {
  const b = $('#offline-banner');
  if (!b) return;
  const span = b.querySelector ? b.querySelector('span') : null;
  const btn = $('#offline-login');
  if (state.offlineAuto) {
    b.classList.remove('hidden');
    if (span) span.textContent = '网络不通 · 正在用本机数据记工，记工或签字时会自动尝试同步';
    if (btn) btn.classList.add('hidden');
    return;
  }
  if (btn) btn.classList.remove('hidden');
  if (span) span.textContent = '未登录 · 现在记的先存在本机，登录后自动同步';
  b.classList.toggle('hidden', !(state.local && lsGet('jg_offline_work') === '1'));
}

async function flushOutbox() {
  const q = getOutbox();
  if (!q.length || !state.token || state.local) { updateSyncUI(); return; }
  const rest = [];
  let sent = 0, stopped = false;
  for (const item of q) {
    if (stopped || !state.token || state.local) { rest.push(item); continue; }   // 期间退出登录：剩下的原样留队，别错投进本地库
    const payload = { ...item }; delete payload._error;
    try { await api('/api/records', { method: 'POST', body: JSON.stringify(payload) }); sent++; }
    catch (e) {
      if (e.offline) { rest.push(item); stopped = true; }        // 断网：剩下的原样保留，下次按顺序再发
      else { item._error = e.message; rest.push(item); }          // 服务器拒绝：留队列并记下原因
    }
  }
  setOutbox(rest);
  if (sent) toast(`已同步 ${sent} 条离线报工`);
  updateSyncUI();
}

/* 把当前身份常用数据预取进本地缓存，离线时各页面能直接渲染 */
async function prefetchViews() {
  try {
    if (state.role === 'admin') {
      cacheSet('dashboard', await api('/api/admin/dashboard'));
    } else if (state.workerId) {
      const [recs, advs, setts, cal] = await Promise.all([
        api('/api/records?mine=1'), api('/api/advances?mine=1'), api('/api/settlements?mine=1'),
        api('/api/attendance/calendar?month=' + monthStr())]);
      cacheSet('myrecords', recs); cacheSet('myadvances', advs);
      cacheSet('mysettlements', setts); cacheSet('myattendance', cal);
    }
  } catch (e) { /* 预取失败不打扰用户，页面自己会再拉 */ }
}

/* ---------- 同步模型（v2.0.16 事件驱动） ----------
   用户定版：云端只负责储存数据，同步只在明确的事件点发生，不再有任何定时轮询、
   启动自动拉取、保存即自动补传。全部触发点（每个触发点 = 把待传的全部推上去，
   再拉一份新镜像）：
     1. 记工保存后（单条保存、批量保存都只算一次）；
     2. 任何一份单据签完字后（工头签 / 工人签 / 当面签，预支单与结账证明都算）；
     3. 工人打开「我的考勤 / 我的记录 / 我的结算 / 待签字」（先拉新数据再渲染）；
     4. 登录成功（登录 = 向云端对一次账）；
     5. 设置里手动点「立即同步」（顶栏同步徽标同效）。
   触发都是即发即忘：同步失败/卡住绝不挡住触发它的操作（请求有超时上限，
   v2.0.15 的有界请求机制），没传上去的留在本机，顶栏/设置里的「待同步 N」
   就是唯一事实来源，下个触发点再传。没登录或没网时触发直接跳过、只排队。 */
let _syncAgain = false;
function triggerSync(reason) {
  if (!state.token) return;                        // 未登录：只排队，登录时统一同步
  if (state.syncing) { _syncAgain = true; return; } // 正在同步：本轮收尾后再补一轮，带上刚存的改动
  syncNow(false);
}

/* 工人页面打开前先拉一次（触发点 3）：服务器模式下拉一份新镜像再渲染；
   镜像模式下改为触发一次恢复同步（不等它，页面先用本机数据渲染）。 */
async function pullFirst() {
  if (!state.token) return;
  if (state.offlineAuto) { triggerSync('view'); return; }
  if (state.local) return;
  try { await pullMirror(JG_TIMEOUTS.pullFirst); } catch (e) { /* 拉不到就用现有镜像渲染 */ }
  if (state.role === 'worker') { try { checkPendingSignatures(); } catch (e) {} }
}

/* 一次完整同步：先把本机待传的全部推上去（离线报工队列 + 本地记录/借支/墓碑 +
   本地结算单 + 待补传签字），再拉全量镜像与基础数据。
   镜像模式下（offlineAuto）走恢复流程：推本机改动 → 拉新镜像 → 切回服务器模式。
   纯本地模式（没令牌）与启动期还没校验完令牌的窗口不做任何服务器动作。 */
async function syncNow(manual) {
  if (!state.token || state.syncing) { updateSyncUI(); return; }
  if (state.local && !state.offlineAuto) { updateSyncUI(); return; }
  if (!navigator.onLine && !state.offlineAuto) { updateSyncUI(); if (manual) toast('现在没网，记工和签字会先存在本机'); return; }
  state.syncing = true; updateSyncUI();
  const epoch = _authEpoch;
  try {
    await flushOutbox();
    if (_authEpoch !== epoch) return;   // 期间已退出登录：悄悄收尾，别再碰状态
    if (state.offlineAuto) {
      const ok = await exitMirrorMode();
      if (_authEpoch !== epoch) return;
      if (!ok) { if (manual) toast('还没连上服务器，继续用本机数据'); return; }
    } else {
      const r = await flushLocalPushes();
      if (_authEpoch !== epoch) return;
      await pullMirror();
      if (_authEpoch !== epoch) return;
      await loadBase();
      await loadSettings();
      if (r && r.settlementsConflict) toast(`有 ${r.settlementsConflict} 张本地结算单和服务器对不上，已标「同步冲突」，请到结算页核对`, 4200);
    }
    if (_authEpoch !== epoch) return;
    if (state.role === 'admin') await refreshPending();
    await prefetchViews();
    if (_authEpoch !== epoch) return;
    state.lastSync = Date.now();
    localStorage.setItem('jg_last_sync', String(state.lastSync));
    if (manual) toast('已同步到最新');
  } catch (e) {
    if (_authEpoch !== epoch) return;   // 已退出：迟到的失败别再触发退出流程
    if (e && e.auth) { onAuthLost(); }
    else if (manual) toast('同步失败：' + e.message);
  }
  finally {
    if (_authEpoch === epoch) {
      state.syncing = false; updateSyncUI();
      /* 同步进行中又有新触发（刚存了一条记工/签了字）：补跑一轮，把新改动带上 */
      if (_syncAgain) { _syncAgain = false; if (state.token) syncNow(false); }
    }
  }
}

/* 单据页（结账证明/预支单）正在展示：单据是盖在当前页之上的整页内容，state.page
   不变——签字队列的弹出判断靠它挡住「单据开着时又顶一份新的」。 */
let docViewOpen = false;
function viewRefreshBlocked() {
  if (sigGateActive()) return true;   // 结账拦截中：任何自动顶出的东西都不能把拦截页冲掉
  if (docViewOpen) return true;       // 单据页展示中：不许把单据冲掉
  const mask = $('#modal-mask');
  if (mask && !mask.classList.contains('hidden')) return true;
  const a = document.activeElement;
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT')) return true;
  return false;
}

/* ---------- 本地缓存（离线可看） ---------- */
const cacheSet = (k, v) => { try { localStorage.setItem('jg_cache_' + k, JSON.stringify({ t: Date.now(), v })); } catch (e) {} };
const cacheGet = k => { try { const o = JSON.parse(localStorage.getItem('jg_cache_' + k) || 'null'); return o ? o.v : null; } catch (e) { return null; } };

/* ================= 本地模式（不连服务器也能记工） =================
   本地数据集存 localStorage，形状与服务器一致；api() 在本地模式下走 apiLocal()，
   它按同样的接口路径在本机算出同样的返回，页面渲染代码不用改。
   本地记录都带 client_uuid；登录服务器后可一键上传（服务器按 uuid 去重）。
   审核 / 结算 / 用户管理是服务器功能，本地模式不提供（界面上会提示连接服务器）。 */
const LDB_KEY = 'jg_local_db';
function ldbDefault() {
  return { version: 1, seq: { worker: 1, site: 1, team: 1, piece: 1, record: 1, advance: 1, settlement: 1, settlement_local: 1 },
    workers: [], sites: [], teams: [], piece_items: [], records: [], advances: [],
    settlements: [],   // v2.0.14 镜像里的结算单（汇总 + 计数 + 签字状态）；v2.0.16 起本地也能新建（负数 id、带明细快照与签字图，上传后换 server_id）
    sig_queue: [],   // v2.0.16 待补传签字：给服务器单据（预支单/结账证明）在本机签好的签字图 {kind, server_id, role, via, image, at}，同步时上传、确认后出队
    mirror: null,      // v2.0.14 镜像元信息 {at: 上次全量同步时间 ISO, counts: {各表条数}}
    server_lost_guard: null,   // v2.0.18 服务器异常变空保险：生效时为 {at, local_total, pulled_total}，否则 null（见 applyFullPull）
    deletes: [],   // 墓碑：退出登录期间删掉的「已同步过的」行 {type:'record'|'advance'|'worker', server_id}，下次登录时同步删除到服务器
    settings: { company_name: '', overtime_multiplier: 1.5, monthly_standard_days: 26 } };
}
function ldb() {
  try { const o = JSON.parse(localStorage.getItem(LDB_KEY) || 'null'); if (o && o.version === 1 && o.seq && o.settings) {
    if (!Array.isArray(o.deletes)) o.deletes = [];
    if (!Array.isArray(o.settlements)) o.settlements = [];          // v2.0.14 前的老库补字段
    if (!Array.isArray(o.sig_queue)) o.sig_queue = [];              // v2.0.16 前的老库补字段
    if (!o.seq.settlement) o.seq.settlement = o.settlements.reduce((a, x) => Math.max(a, +x.id || 0), 0) + 1;
    if (!o.seq.settlement_local) o.seq.settlement_local = o.settlements.reduce((a, x) => Math.max(a, -(x.id || 0)), 0) + 1;
    if (!('mirror' in o)) o.mirror = null;
    if (!('server_lost_guard' in o)) o.server_lost_guard = null;   // v2.0.18 前的老库补字段
    return o;
  } } catch (e) {}
  const d = ldbDefault(); try { localStorage.setItem(LDB_KEY, JSON.stringify(d)); } catch (e) {}
  return d;
}
function saveLdb(db) { try { localStorage.setItem(LDB_KEY, JSON.stringify(db)); } catch (e) {} }
function newUuid() {
  try { if (crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
  return 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
}
function newLocalCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let s = '';
  try {
    const arr = new Uint8Array(16); crypto.getRandomValues(arr);
    arr.forEach(b => { s += chars[b % chars.length]; });
  } catch (e) {
    for (let i = 0; i < 16; i++) s += chars[Math.floor(Math.random() * chars.length)];
  }
  return s;
}
function localAmount(payType, qty, price) {
  /* 金额 = 数量 × 单价（加班已整体移除；历史记录的已存金额不重算） */
  return Math.round((qty || 0) * (price || 0) * 100) / 100;
}
function localBackupObject() {
  const db = ldb();
  // 本地备份 = 本机全部数据：七张业务表（含镜像结算单）+ 本地设置，一张都不能少
  return { version: 1, exported_at: new Date().toISOString(), workers: db.workers, sites: db.sites,
    teams: db.teams, piece_items: db.piece_items, records: db.records, advances: db.advances,
    settlements: db.settlements || [], sig_queue: db.sig_queue || [],
    settings: db.settings || {} };
}
function importLocalBackup(obj) {
  if (!obj || obj.version !== 1 || !Array.isArray(obj.records) || !Array.isArray(obj.workers)) throw new Error('备份文件格式不对，不是记工本地备份');
  const db = ldbDefault();
  db.workers = obj.workers || []; db.sites = obj.sites || []; db.teams = obj.teams || [];
  db.piece_items = obj.piece_items || []; db.records = obj.records || []; db.advances = obj.advances || [];
  db.settlements = obj.settlements || [];   // 老备份没有这张表就为空（结算单联网后会重新镜像下来）
  db.sig_queue = obj.sig_queue || [];       // 待补传签字也算业务数据，跟着备份走
  if (obj.settings && typeof obj.settings === 'object') db.settings = { ...db.settings, ...obj.settings }; // 老备份没 settings 就保持默认
  const mx = arr => arr.reduce((a, x) => Math.max(a, +x.id || 0), 0) + 1;
  db.seq = { worker: mx(db.workers), site: mx(db.sites), team: mx(db.teams), piece: mx(db.piece_items), record: mx(db.records), advance: mx(db.advances), settlement: mx(db.settlements),
    settlement_local: db.settlements.reduce((a, x) => Math.max(a, -(x.id || 0)), 0) + 1 };
  saveLdb(db);
  _guardFlag = undefined;   // 导入的库来自 ldbDefault（保险标记为 null）：缓存按新库重读
}
function countUnsyncedLocal() { return ldb().records.filter(r => !r.dup_conflict && (!r.server_id || r.dirty)).length; }
/* 待补传总数（记录未传/改后待更新 + 借支未传 + 墓碑待删 + 本地结算单待传 +
   待补传签字）：顶栏同步徽标与设置页的唯一事实来源（v2.0.16） */
function countPendingSync() {
  const db = ldb();
  return db.records.filter(r => !r.dup_conflict && (!r.server_id || r.dirty)).length
    + db.advances.filter(a => !a.server_id).length
    + (db.deletes || []).length
    + (db.settlements || []).filter(s => !s.server_id && s.local_pending && !s.sync_conflict).length
    + (db.sig_queue || []).length;
}
/* 同步冲突的本地结算单数（设置页单独提示，要工头去结算页核对处理） */
function countSyncConflicts() {
  try { return (ldb().settlements || []).filter(s => s.sync_conflict).length; } catch (e) { return 0; }
}
/* 本地保存钩子：v2.0.16 起保存不再自动补传（同步只在事件触发点发生），
   真正的定义在 pushLocalRecords 后面（空实现），这里不再重复定义。 */

/* 本地接口层：路径与服务器 API 一一对应，只实现本地模式用得到的接口 */
function apiLocal(path, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  let body = {};
  try { body = opts.body ? JSON.parse(opts.body) : {}; } catch (e) {}
  const [pathname, qs] = path.split('?');
  const q = new URLSearchParams(qs || '');
  const db = ldb();
  const nowISO = () => new Date().toISOString().slice(0, 19);
  const wName = id => { const w = db.workers.find(x => x.id === +id); return w ? w.name : ''; };
  const sName = id => { const s = db.sites.find(x => x.id === +id); return s ? s.name : null; };
  /* 工人身份参数换算（v2.0.14）：工人端传来的 worker_id 是服务器口径（state.workerId），
     本地行按 server_id 对上；工头端传来的本来就是本机 id。换算不到返回 -1（查无此人 = 空结果，不串到别人身上） */
  const ownLocalWid = () => { const w = db.workers.find(x => x.server_id && x.server_id === state.workerId); return w ? w.id : 0; };
  const widParam = v => {
    const n = +v || 0;
    if (!n) return 0;
    if (state.role === 'worker') { const w = db.workers.find(x => x.server_id === n); return w ? w.id : -1; }
    return n;
  };
  const joinRec = r => ({ ...r, worker_name: wName(r.worker_id), site_name: r.site_id ? sName(r.site_id) : null });
  const joinAdv = a => ({ ...a, worker_name: wName(a.worker_id) });
  const resolveTeam = (teamId, teamText) => {
    if (teamId) { const t = db.teams.find(x => x.id === +teamId); if (t) return [t.name, t.id]; }
    const name = (teamText || '').trim();
    if (name) { const t = db.teams.find(x => x.name === name); if (t) return [name, t.id]; return [name, null]; }
    return ['', null];
  };
  const piecePrice = pid => { const p = db.piece_items.find(x => x.id === +pid); return p ? p.unit_price : 0; };
  const pieceName = pid => { const p = db.piece_items.find(x => x.id === +pid); return p ? p.name : ''; };
  let m;

  /* 配置 */
  if (pathname === '/api/settings' && method === 'GET')
    return { company_name: db.settings.company_name || '', overtime_multiplier: db.settings.overtime_multiplier,
             monthly_standard_days: db.settings.monthly_standard_days, allow_register: false };

  /* 工人 */
  if (pathname === '/api/workers' && method === 'GET') return db.workers.map(w => ({ ...w, username: w.username || '' }));
  if (pathname === '/api/admin/workers' && method === 'POST') {
    const [tn, tid] = resolveTeam(body.team_id, body.team);
    const w = { id: db.seq.worker++, name: body.name, trade: body.trade || '', team: tn, team_id: tid,
      address: body.address || '',
      pay_type: body.pay_type || '按天', unit_price: body.unit_price || 0, phone: body.phone || '',
      pay_info: body.pay_info || '', active: 1, created_at: nowISO(), username: '' };
    db.workers.push(w); saveLdb(db); return { id: w.id };
  }
  if ((m = pathname.match(/^\/api\/admin\/workers\/(\d+)\/purge-preview$/)) && method === 'GET') {
    /* 删除确认框的家底（本地版）：从镜像现算，口径与服务器 purge-preview 一致
       （结算单金额按实发 net，另带已发放张数） */
    const w = db.workers.find(x => x.id === +m[1]);
    if (!w) throw new Error('工人不存在');
    const sumAmt = arr => Math.round(arr.reduce((a, r) => a + (r.amount || 0), 0) * 100) / 100;
    const recs = db.records.filter(r => r.worker_id === w.id);
    const advs = db.advances.filter(a => a.worker_id === w.id);
    const stls = (db.settlements || []).filter(s => s.worker_id === w.id);
    return { worker_id: w.id, name: w.name, username: w.username || '',
      records: recs.length, records_amount: sumAmt(recs),
      advances: advs.length, advances_amount: sumAmt(advs),
      settlements: stls.length,
      settlements_amount: Math.round(stls.reduce((a, s) => a + (s.net || 0), 0) * 100) / 100,
      paid_settlements: stls.filter(s => s.status === '已发放').length };
  }
  if ((m = pathname.match(/^\/api\/admin\/workers\/(\d+)\/purge$/)) && method === 'DELETE') {
    const w = db.workers.find(x => x.id === +m[1]);
    if (!w) throw new Error('工人不存在');
    /* v2.0.19 连带删（与服务器同口径）：他的记工/借支/结算单一起从镜像消失
       （本地结算单的明细快照在单据行里，随行删除）。已同步过的工人留一颗
       「整工删除」墓碑 {type:'worker_purge'}：下次补传时调服务器 purge 接口
       整工连带删，不用一条条删他的记录；没同步过的工人不留墓碑。
       补传前镜像拉取会跳过他和他的账（applyMirrorToDb 的 purgingSrv 过滤），
       不会删完又被拉回来；变空保险生效中墓碑同样先扣住（与其它墓碑同一道闸）。 */
    const nRec = db.records.filter(r => r.worker_id === w.id).length;
    const nAdv = db.advances.filter(a => a.worker_id === w.id).length;
    const nStl = (db.settlements || []).filter(s => s.worker_id === w.id).length;
    db.records = db.records.filter(r => r.worker_id !== w.id);
    db.advances = db.advances.filter(a => a.worker_id !== w.id);
    db.settlements = (db.settlements || []).filter(s => s.worker_id !== w.id);
    db.teams.forEach(t => { if (t.leader_worker_id === w.id) t.leader_worker_id = null; });
    db.workers = db.workers.filter(x => x.id !== w.id);
    if (w.server_id) (db.deletes = db.deletes || []).push({ type: 'worker_purge', server_id: w.server_id });
    saveLdb(db); _noteLocalSaved(); return { ok: true, records: nRec, advances: nAdv, settlements: nStl };
  }
  if ((m = pathname.match(/^\/api\/admin\/workers\/(\d+)$/))) {
    const w = db.workers.find(x => x.id === +m[1]);
    if (!w) throw new Error('工人不存在');
    if (method === 'PUT') {
      const [tn, tid] = resolveTeam(body.team_id, body.team);
      Object.assign(w, { name: body.name, trade: body.trade || '', team: tn, team_id: tid, address: body.address || '', pay_type: body.pay_type || '按天',
        unit_price: body.unit_price || 0, phone: body.phone || '', pay_info: body.pay_info || '' });
      saveLdb(db); return { ok: true };
    }
    if (method === 'DELETE') { w.active = w.active ? 0 : 1; saveLdb(db); return { ok: true }; }
  }

  /* 班组 */
  if (pathname === '/api/teams' && method === 'GET')
    return db.teams.map(t => ({ ...t, leader_name: t.leader_worker_id ? wName(t.leader_worker_id) : null,
      member_count: db.workers.filter(w => w.team_id === t.id).length }));
  if (pathname === '/api/admin/teams' && method === 'POST') {
    const name = (body.name || '').trim();
    if (!name) throw new Error('班组名称必填');
    if (db.teams.some(t => t.name === name)) throw new Error(`班组「${name}」已存在`);
    const t = { id: db.seq.team++, name, leader_worker_id: body.leader_worker_id || null, note: body.note || '', created_at: nowISO() };
    db.teams.push(t); saveLdb(db); return { id: t.id };
  }
  if ((m = pathname.match(/^\/api\/admin\/teams\/(\d+)$/))) {
    const t = db.teams.find(x => x.id === +m[1]);
    if (!t) throw new Error('班组不存在');
    if (method === 'PUT') {
      const name = (body.name || '').trim();
      if (!name) throw new Error('班组名称必填');
      if (db.teams.some(x => x.name === name && x.id !== t.id)) throw new Error(`班组「${name}」已存在`);
      Object.assign(t, { name, leader_worker_id: body.leader_worker_id || null, note: body.note || '' });
      db.workers.forEach(w => { if (w.team_id === t.id) w.team = name; });
      saveLdb(db); return { ok: true };
    }
    if (method === 'DELETE') {
      db.workers.forEach(w => { if (w.team_id === t.id) w.team_id = null; });
      db.teams = db.teams.filter(x => x.id !== t.id); saveLdb(db); return { ok: true };
    }
  }

  /* 工地 */
  if (pathname === '/api/sites' && method === 'GET') return db.sites.map(s => ({ ...s }));
  if (pathname === '/api/admin/sites' && method === 'POST') {
    const s = { id: db.seq.site++, name: body.name, address: body.address || '', client: body.client || '',
      start_date: body.start_date || '', active: 1, site_code: newLocalCode(), created_at: nowISO() };
    db.sites.push(s); saveLdb(db); return { id: s.id };
  }
  if ((m = pathname.match(/^\/api\/admin\/sites\/(\d+)\/regen-code$/)) && method === 'POST') {
    const s = db.sites.find(x => x.id === +m[1]);
    if (!s) throw new Error('工地不存在');
    s.site_code = newLocalCode(); saveLdb(db); return { site_code: s.site_code };
  }
  if ((m = pathname.match(/^\/api\/admin\/sites\/(\d+)$/))) {
    const s = db.sites.find(x => x.id === +m[1]);
    if (!s) throw new Error('工地不存在');
    if (method === 'PUT') { Object.assign(s, { name: body.name, address: body.address || '', client: body.client || '', start_date: body.start_date || '' }); saveLdb(db); return { ok: true }; }
    if (method === 'DELETE') { s.active = s.active ? 0 : 1; saveLdb(db); return { ok: true }; }
  }
  if ((m = pathname.match(/^\/api\/sites\/by-code\/(.+)$/)) && method === 'GET') {
    const s = db.sites.find(x => x.site_code === decodeURIComponent(m[1]));
    if (!s) throw new Error('二维码已失效或工地不存在');
    return { ...s };
  }

  /* 计件项目 */
  if (pathname === '/api/piece-items' && method === 'GET') return db.piece_items.map(p => ({ ...p }));
  if (pathname === '/api/admin/piece-items' && method === 'POST') {
    if (!(body.name || '').trim()) throw new Error('项目名称必填');
    const p = { id: db.seq.piece++, name: body.name.trim(), unit: body.unit || '件', unit_price: body.unit_price || 0, active: 1, created_at: nowISO() };
    db.piece_items.push(p); saveLdb(db); return { id: p.id };
  }
  if ((m = pathname.match(/^\/api\/admin\/piece-items\/(\d+)$/))) {
    const p = db.piece_items.find(x => x.id === +m[1]);
    if (!p) throw new Error('项目不存在');
    if (method === 'PUT') { Object.assign(p, { name: (body.name || '').trim(), unit: body.unit || '件', unit_price: body.unit_price || 0 }); saveLdb(db); return { ok: true }; }
    if (method === 'DELETE') { p.active = p.active ? 0 : 1; saveLdb(db); return { ok: true }; }
  }

  /* 记工记录 */
  /* 重复记工本地自查（v2.0.17）：与服务器同口径——同工人+同天+同工地+同计薪方式、
     状态不是已驳回，就算重复。pool 可传「库里已有 + 本批已暂存」实现批内自查。 */
  const findLocalDup = (wid, date, siteId, payType, pool) => (pool || db.records).find(r =>
    r.worker_id === +wid && r.date === date && (r.site_id || null) === (siteId || null)
    && r.pay_type === payType && r.status !== '已驳回') || null;
  const localDupInfo = r => ({ id: r.id, worker_id: r.worker_id, worker_name: wName(r.worker_id),
    date: r.date, site_id: r.site_id || null, site_name: r.site_id ? sName(r.site_id) : null,
    pay_type: r.pay_type, amount: r.amount });
  const dupError = dups => { const e = new Error('当天该工地已有记工'); e.dupList = dups; return e; };
  const mkRecord = (b, workerId) => {
    const price = b.unit_price ? b.unit_price : (b.piece_item_id ? piecePrice(b.piece_item_id) : 0);
    const amount = localAmount(b.pay_type || '按天', +b.quantity || 0, price);
    return { id: db.seq.record++, worker_id: workerId, site_id: b.site_id || null, date: b.date,
      pay_type: b.pay_type || '按天', quantity: +b.quantity || 0, unit_price: price,
      overtime_hours: 0,
      overtime_multiplier: db.settings.overtime_multiplier,
      amount, note: b.note || '', status: '已通过', submitted_by: null, settlement_id: null,
      piece_item_id: b.piece_item_id || null, piece_item_name: b.piece_item_id ? pieceName(b.piece_item_id) : (b.piece_item_name || ''),
      client_uuid: newUuid(), server_id: null, created_at: nowISO() };
  };
  if (pathname === '/api/records' && method === 'GET') {
    let list = db.records.slice();
    const wid = widParam(q.get('worker_id')), sid = +(q.get('site_id') || 0);
    const st = q.get('status') || '', mo = q.get('month') || '', dt = q.get('date') || '';
    if (q.get('mine')) list = list.filter(r => r.worker_id === ownLocalWid());
    if (wid) list = list.filter(r => r.worker_id === wid);
    if (sid) list = list.filter(r => r.site_id === sid);
    if (st) list = list.filter(r => r.status === st);
    if (dt) list = list.filter(r => r.date === dt);
    if (mo) list = list.filter(r => (r.date || '').slice(0, 7) === mo);
    list.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id - a.id);
    return list.slice(0, 500).map(joinRec);
  }
  if (pathname === '/api/records' && method === 'POST') {
    if (!body.worker_id) throw new Error('请选择工人');
    if (!body.force_dup) {
      const dup = findLocalDup(+body.worker_id, body.date, body.site_id || null, body.pay_type || '按天');
      if (dup) throw dupError([localDupInfo(dup)]);   // 表单层会接住 dupList 弹确认，取消就不存
    }
    const r = mkRecord(body, +body.worker_id);
    if (body.force_dup) r.dup_confirmed = true;   // 已当面确认过：补传时带上，服务器直接放行
    db.records.push(r); saveLdb(db);
    _noteLocalSaved();
    return { id: r.id, amount: r.amount, status: r.status };
  }
  if (pathname === '/api/admin/records/batch' && method === 'POST') {
    /* 先整批暂存再查重复（库内 + 批内都算），有重复未确认 → 整批不落，与服务器原子口径一致 */
    const staged = [], dupFlags = [];
    for (const it of (body.items || [])) {
      if (!it.worker_id || !it.quantity) continue;
      const r = mkRecord({ ...it, site_id: body.site_id, date: body.date }, +it.worker_id);
      dupFlags.push(findLocalDup(r.worker_id, r.date, r.site_id, r.pay_type, db.records.concat(staged)));
      staged.push(r);
    }
    const dups = dupFlags.filter(Boolean).map(localDupInfo);
    if (dups.length && !body.force_dup) throw dupError(dups);
    if (body.force_dup) staged.forEach((r, i) => { if (dupFlags[i]) r.dup_confirmed = true; });
    let total = 0;
    for (const r of staged) { db.records.push(r); total += r.amount; }
    saveLdb(db);
    if (staged.length) _noteLocalSaved();
    return { created: staged.length, total: Math.round(total * 100) / 100 };
  }
  if ((m = pathname.match(/^\/api\/admin\/records\/(\d+)$/))) {
    const r = db.records.find(x => x.id === +m[1]);
    if (!r) throw new Error('记录不存在');
    if (r.settlement_id) throw new Error('已结算的记录不能修改或删除');   // 结了账的记录在本机同样锁定（与服务器口径一致）
    if (method === 'PUT') {
      const nr = mkRecord(body, +body.worker_id || r.worker_id);
      Object.assign(r, { worker_id: nr.worker_id, site_id: nr.site_id, date: nr.date, pay_type: nr.pay_type,
        quantity: nr.quantity, unit_price: nr.unit_price, overtime_hours: nr.overtime_hours,
        overtime_multiplier: nr.overtime_multiplier, amount: nr.amount, note: nr.note,
        piece_item_id: nr.piece_item_id, piece_item_name: nr.piece_item_name });
      if (r.server_id) r.dirty = 1;   // 已上传过的记录改了内容：保留 server_id，下次补传走服务器更新（PUT），不再当新记录重传
      /* 补传时被判过重复冲突的行：工头重新打开改存 = 当面确认这条确实要记，
         清冲突标记并打上已确认，下一轮补传服务器直接放行 */
      if (r.dup_conflict) { delete r.dup_conflict; r.dup_confirmed = true; }
      saveLdb(db); _noteLocalSaved(); return { ok: true, amount: r.amount };
    }
    if (method === 'DELETE') {
      if (r.server_id) (db.deletes = db.deletes || []).push({ type: 'record', server_id: r.server_id });
      db.records = db.records.filter(x => x.id !== r.id); saveLdb(db); _noteLocalSaved(); return { ok: true };
    }
  }

  /* 借支 */
  const joinAdvFull = a => ({ ...a, worker_name: wName(a.worker_id),
    deducted_manual: a.deducted ? 1 : 0,
    deduct_status: (a.settlement_id || a.deducted) ? '已抵扣' : '未抵扣',
    sig_status: a.sig_status || '未开单' });   // 镜像行带服务器下发的状态；本地新建的借支没开过单据，恒为未开单（签字要双方在线）
  if (pathname === '/api/advances' && method === 'GET') {
    let advs = db.advances.slice();
    if (q.get('mine')) advs = advs.filter(a => a.worker_id === ownLocalWid());
    return advs.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id - a.id).slice(0, 500).map(joinAdvFull);
  }
  if (pathname === '/api/admin/advances' && method === 'POST') {
    // 借支默认已抵扣：出生就带「参与结算抵扣」标记（与服务端一致），界面无改标记的开关
    const pm = (body.payment_method || '').trim();   // 借支方式（v2.0.19，与服务端同口径）
    const a = { id: db.seq.advance++, worker_id: +body.worker_id, date: body.date, amount: +body.amount || 0,
      note: body.note || '', settlement_id: null, created_at: nowISO(),
      client_uuid: newUuid(), server_id: null, deducted: 1, deducted_at: nowISO(),
      payment_method: (pm === 'transfer' || pm === 'cash') ? pm : '' };
    db.advances.push(a); saveLdb(db); _noteLocalSaved(); return { id: a.id };
  }
  if ((m = pathname.match(/^\/api\/admin\/advances\/(\d+)$/)) && method === 'DELETE') {
    const a = db.advances.find(x => x.id === +m[1]);
    if (a && a.server_id) (db.deletes = db.deletes || []).push({ type: 'advance', server_id: a.server_id });
    db.advances = db.advances.filter(x => x.id !== +m[1]); saveLdb(db); _noteLocalSaved(); return { ok: true };
  }

  /* ---------- 本地结算与签字（v2.0.16） ----------
     结算单本地优先：工头离线也能生成结算单（口径与服务器 _settlement_preview
     逐项一致）、双方在本机签字、标记发放，整单先落本机，同步时上传服务器复核。
     本地单 id 用负数（与服务器 id 空间天然隔离），带 client_uuid 供上传去重；
     记录/借支被本地单锁定时 settlement_id 就记这个负数 id。
     签字分两种落点：本地单的签字直接落行上（随单上传）；服务器单据的签字进
     待补传队列 db.sig_queue（行上不落图，渲染时用 effSig 叠加），同步时补传。 */
  const sigStatusOf = (f, w) => f && w ? '双方已签' : w ? '待工头签字' : f ? '待工人签字' : '未开单';
  const findStl = pid => (db.settlements || []).find(s => (s.server_id || s.id) === +pid);
  const effSig = (kind, row) => {
    const out = { sig_foreman: row.sig_foreman || '', sig_foreman_at: row.sig_foreman_at || '',
      sig_worker: row.sig_worker || '', sig_worker_at: row.sig_worker_at || '',
      sig_worker_via: row.sig_worker_via || '' };
    if (row.sig_foreman_image && !out.sig_foreman) out.sig_foreman = row.sig_foreman_image;   // 工人待签单据：镜像里带的工头签字图
    if (row.sig_thumb_foreman && !out.sig_foreman) out.sig_foreman = row.sig_thumb_foreman;
    if (row.server_id) for (const q of (db.sig_queue || [])) {
      if (q.kind !== kind || q.server_id !== row.server_id) continue;
      if (q.role === 'foreman' && !out.sig_foreman) { out.sig_foreman = q.image; out.sig_foreman_at = q.at || out.sig_foreman_at; }
      if (q.role === 'worker' && !out.sig_worker) { out.sig_worker = q.image; out.sig_worker_at = q.at || out.sig_worker_at; out.sig_worker_via = q.via || out.sig_worker_via; }
    }
    return out;
  };
  const applyLocalSign = (kind, row, role, via, image) => {
    const now = nowISO();
    if (!row.server_id) {
      if (role === 'foreman') { row.sig_foreman = image; row.sig_foreman_at = now; }
      else { row.sig_worker = image; row.sig_worker_at = now; row.sig_worker_via = via || 'foreman_device'; }
    } else {
      db.sig_queue = (db.sig_queue || []).filter(q => !(q.kind === kind && q.server_id === row.server_id && q.role === role));
      db.sig_queue.push({ kind, server_id: row.server_id, role, via: role === 'worker' ? (via || 'own_device') : '', image, at: now });
    }
    const e = effSig(kind, row);
    row.sig_status = sigStatusOf(e.sig_foreman, e.sig_worker);
    row.sig_worker_via = e.sig_worker_via;
    saveLdb(db);
    _noteLocalSaved();
    return row.sig_status;
  };
  const signLocal = (kind, row, role, via, image) => {
    if (!row) throw new Error('单据不存在');
    if (!image) throw new Error('签字图片是空的，请重新签');
    const e = effSig(kind, row);
    if (role === 'foreman') {
      if (state.role !== 'admin') throw new Error('只有工头能签工头的名字');
      if (e.sig_foreman) throw new Error('工头已经签过了');
    } else if (via === 'foreman_device') {
      if (state.role !== 'admin') throw new Error('当面签字要由工头操作');
      if (e.sig_worker) throw new Error('工人已经签过了');
    } else {
      if (state.role !== 'worker') throw new Error('只能由工人本人签字');
      if (row.worker_id !== ownLocalWid()) throw new Error('这不是你的单据，不能代签');
      if (e.sig_worker) throw new Error('你已经签过了');
      if (!e.sig_foreman) throw new Error('工头还没签字，等工头先签');
    }
    return applyLocalSign(kind, row, role, via, image);
  };
  if ((m = pathname.match(/^\/api\/admin\/advances\/(\d+)\/sign$/)) && method === 'POST')
    return { ok: true, sig_status: signLocal('advance', db.advances.find(a => a.id === +m[1]), 'foreman', '', body.image) };
  if ((m = pathname.match(/^\/api\/advances\/(\d+)\/worker-sign$/)) && method === 'POST')
    return { ok: true, sig_status: signLocal('advance', db.advances.find(a => a.id === +m[1]), 'worker', 'own_device', body.image) };
  if ((m = pathname.match(/^\/api\/admin\/advances\/(\d+)\/sign-worker$/)) && method === 'POST')
    return { ok: true, sig_status: signLocal('advance', db.advances.find(a => a.id === +m[1]), 'worker', 'foreman_device', body.image) };
  if ((m = pathname.match(/^\/api\/admin\/settlements\/(-?\d+)\/sign$/)) && method === 'POST')
    return { ok: true, sig_status: signLocal('settlement', findStl(m[1]), 'foreman', '', body.image) };
  if ((m = pathname.match(/^\/api\/settlements\/(-?\d+)\/worker-sign$/)) && method === 'POST')
    return { ok: true, sig_status: signLocal('settlement', findStl(m[1]), 'worker', 'own_device', body.image) };
  if ((m = pathname.match(/^\/api\/admin\/settlements\/(-?\d+)\/sign-worker$/)) && method === 'POST')
    return { ok: true, sig_status: signLocal('settlement', findStl(m[1]), 'worker', 'foreman_device', body.image) };

  /* 单据全文（本地版）：本地单用生成时存的明细快照；服务器单用镜像里带
     settlement_id 的记录现拼（签字图本体服务器不下发，只有工人待签的那张带
     工头签字图；其余显示签字状态与时间，全文图片联网打开时看） */
  if ((m = pathname.match(/^\/api\/documents\/advance\/(\d+)$/)) && method === 'GET') {
    const a = db.advances.find(x => x.id === +m[1]);
    if (!a) throw new Error('预支单不存在');
    const e = effSig('advance', a);
    return { ...a, ...e, worker_name: wName(a.worker_id), sig_status: sigStatusOf(e.sig_foreman, e.sig_worker) };
  }
  if ((m = pathname.match(/^\/api\/documents\/settlement\/(-?\d+)$/)) && method === 'GET') {
    const s = findStl(m[1]);
    if (!s) throw new Error('结账证明不存在');
    let items;
    if (Array.isArray(s.items) && s.items.length) items = s.items;
    else {
      const key = s.server_id || s.id;
      items = db.records.filter(r => r.settlement_id === key).slice()
        .sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id - b.id).map(joinRec);
    }
    const groups = {};
    for (const i of items) {
      const key = (i.pay_type || '') + '|' + i.unit_price + '|' + (i.piece_item_name || '');
      const g = groups[key] = groups[key] || { pay_type: i.pay_type, piece_item_name: i.piece_item_name || '', unit_price: i.unit_price, qty: 0, amount: 0 };
      g.qty = Math.round((g.qty + (i.quantity || 0)) * 100) / 100;
      g.amount = Math.round((g.amount + (i.amount || 0)) * 100) / 100;
    }
    const advCount = Array.isArray(s.advance_ids) ? s.advance_ids.length
      : db.advances.filter(a => a.settlement_id === (s.server_id || s.id)).length;
    const e = effSig('settlement', s);
    return { ...s, ...e, id: s.server_id || s.id, worker_name: wName(s.worker_id), items,
      breakdown: Object.values(groups), days: new Set(items.map(i => i.date)).size,
      advances_count: advCount, sig_status: sigStatusOf(e.sig_foreman, e.sig_worker) };
  }

  /* 工人待签字清单（本地版）：工头已签（含镜像带下来的工头签字图/本机队列）、
     工人未签（含本机已排队待传的不再算待签） */
  if (pathname === '/api/my/pending-signatures' && method === 'GET') {
    const myWid = ownLocalWid();
    const pendA = db.advances.filter(a => a.worker_id === myWid)
      .filter(a => { const e = effSig('advance', a); return e.sig_foreman && !e.sig_worker; })
      .map(a => ({ id: a.id, date: a.date, amount: a.amount, note: a.note, sig_foreman_at: effSig('advance', a).sig_foreman_at }));
    const pendS = (db.settlements || []).filter(s => s.worker_id === myWid)
      .filter(s => { const e = effSig('settlement', s); return e.sig_foreman && !e.sig_worker; })
      .map(s => ({ id: s.server_id || s.id, period_start: s.period_start, period_end: s.period_end, net: s.net, sig_foreman_at: effSig('settlement', s).sig_foreman_at }));
    return { advances: pendA, settlements: pendS, count: pendA.length + pendS.length };
  }

  /* 结算预览（本地版，口径与服务器 _settlement_preview 逐项一致） */
  const localPreview = (wid, start, end) => {
    const recs = db.records.filter(r => r.worker_id === wid && r.status === '已通过' && !r.settlement_id && r.date >= start && r.date <= end)
      .slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id - b.id);
    const advs = db.advances.filter(a => a.worker_id === wid && !a.settlement_id && a.deducted && a.date <= end)
      .slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id - b.id);
    const r2 = n => Math.round(n * 100) / 100;
    const gross = r2(recs.reduce((x, r) => x + (r.amount || 0), 0));
    const ded = r2(advs.reduce((x, a) => x + (a.amount || 0), 0));
    const groups = {};
    for (const r of recs) {
      const key = (r.pay_type || '') + '|' + r.unit_price + '|' + (r.piece_item_name || '');
      const g = groups[key] = groups[key] || { pay_type: r.pay_type, unit_price: r.unit_price, piece_item_name: r.piece_item_name || '', qty: 0, amount: 0, overtime_hours: 0, count: 0 };
      g.qty = r2(g.qty + (r.quantity || 0)); g.amount = r2(g.amount + (r.amount || 0)); g.count++;
    }
    const order = { '按天': 0, '按时': 1, '计件': 2, '包月': 3 };
    return { records: recs.map(joinRec), advances: advs.map(joinAdvFull), gross, advance_deduction: ded,
      net: r2(gross - ded), days: new Set(recs.map(r => r.date)).size,
      breakdown: Object.values(groups).sort((a, b) => (((order[a.pay_type] === undefined) ? 9 : order[a.pay_type]) - ((order[b.pay_type] === undefined) ? 9 : order[b.pay_type])) || a.unit_price - b.unit_price),
      _recs: recs, _advs: advs };
  };
  if (pathname === '/api/admin/settlements/preview' && method === 'GET') {
    const p = localPreview(+q.get('worker_id') || 0, q.get('start') || '', q.get('end') || '');
    delete p._recs; delete p._advs;
    return p;
  }
  /* 生成结算单（本地版）：算池子 → 落本地单（负数 id）→ 记录/借支当场锁定 */
  if (pathname === '/api/admin/settlements' && method === 'POST') {
    const pm = (body.payment_method || '').trim();
    if (!['', 'transfer', 'cash'].includes(pm)) throw new Error('结账方式不对，只能是转账或现金');
    const wid = +body.worker_id || 0;
    if (!db.workers.some(w => w.id === wid)) throw new Error('工人不存在');
    const p = localPreview(wid, body.period_start || '', body.period_end || '');
    if (!p._recs.length) throw new Error('该时间段内没有可结算的已通过记录');
    const row = { id: -(db.seq.settlement_local++), server_id: null, client_uuid: newUuid(),
      worker_id: wid, period_start: body.period_start, period_end: body.period_end,
      gross: p.gross, advance_deduction: p.advance_deduction, net: p.net,
      status: '待发放', created_at: nowISO(), paid_at: '', payment_method: pm,
      items_count: p._recs.length, advances_count: p._advs.length,
      items: p._recs.map(r => ({ date: r.date, site_name: sName(r.site_id), pay_type: r.pay_type, quantity: r.quantity, unit_price: r.unit_price, piece_item_name: r.piece_item_name || '', amount: r.amount })),
      record_ids: p._recs.map(r => r.id), advance_ids: p._advs.map(a => a.id),
      sig_foreman: '', sig_foreman_at: '', sig_worker: '', sig_worker_at: '', sig_worker_via: '',
      sig_status: '未开单', local_pending: 1, sync_conflict: '' };
    (db.settlements = db.settlements || []).push(row);
    /* 已同步过的记录/借支被本地单锁定时打 dirty：镜像重建会保留 dirty 行，
       不让服务器的旧版本把本地锁定状态冲掉（上传成功后在 push 里清掉） */
    for (const r of p._recs) { r.status = '已结算'; r.settlement_id = row.id; if (r.server_id) r.dirty = 1; }
    for (const a of p._advs) { a.settlement_id = row.id; if (a.server_id) a.dirty = 1; }
    saveLdb(db);
    return { id: row.id, payment_method: pm, gross: row.gross, advance_deduction: row.advance_deduction, net: row.net };
  }
  /* 标记发放（本地版）：只对本地单；服务器单的发放状态联网后在服务器上改 */
  if ((m = pathname.match(/^\/api\/admin\/settlements\/(-?\d+)\/pay$/)) && method === 'POST') {
    const s = findStl(m[1]);
    if (!s) throw new Error('结算单不存在');
    if (s.server_id) throw new Error('这张单是服务器上的，发放状态请联网后确认');
    const pm = (body.payment_method || '').trim();
    if (!['', 'transfer', 'cash'].includes(pm)) throw new Error('发放方式不对，只能是转账或现金');
    if (pm) s.payment_method = pm;
    s.status = '已发放'; s.paid_at = nowISO();
    saveLdb(db);
    return { ok: true, payment_method: s.payment_method || '' };
  }
  /* 删除本地单（同步冲突后核对完服务器版本，工头手动删本地这张）：与页面按钮共用同一实现 */
  if ((m = pathname.match(/^\/api\/admin\/settlements\/(-?\d+)$/)) && method === 'DELETE') {
    const s = findStl(m[1]);
    if (!s) throw new Error('结算单不存在');
    if (s.server_id) throw new Error('服务器上的结算单不能在这里删');
    return deleteLocalSettlementById(s.id);
  }

  /* 结算单列表：镜像行（服务器汇总）+ 本地行（全套字段）同表呈现，
     本地待同步/冲突标记随行带出（local_pending / sync_conflict），页面据此打标。
     排序：新单在前（本地单按创建时间、服务器单按服务器 id），分页形态与服务器一致。 */
  if (pathname === '/api/settlements' && method === 'GET') {
    let list = (db.settlements || []).slice();
    if (q.get('mine')) list = list.filter(s => s.worker_id === ownLocalWid());
    const fwid = widParam(q.get('worker_id'));
    if (fwid) list = list.filter(s => s.worker_id === fwid);
    list.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '') || (b.server_id || b.id) - (a.server_id || a.id));
    const joinStl = s => ({ ...s, id: s.server_id || s.id, worker_name: wName(s.worker_id) });
    if (q.get('limit') !== null) {
      const lim = Math.max(1, Math.min(+q.get('limit') || 50, 200));
      const off = Math.max(0, +q.get('offset') || 0);
      return { items: list.slice(off, off + lim).map(joinStl), total: list.length };
    }
    return list.slice(0, 200).map(joinStl);
  }
  /* 未结账名单（与服务器同口径：已通过、从未进结算单的记录按工人汇总） */
  if (pathname === '/api/admin/settlements/unsettled' && method === 'GET') {
    const byW = {};
    for (const r of db.records) {
      if (r.status !== '已通过' || r.settlement_id) continue;
      const e = byW[r.worker_id] = byW[r.worker_id] || { worker_id: r.worker_id, worker_name: wName(r.worker_id),
        record_count: 0, total: 0, earliest: r.date, latest: r.date };
      e.record_count++; e.total = Math.round((e.total + (r.amount || 0)) * 100) / 100;
      if (r.date < e.earliest) e.earliest = r.date;
      if (r.date > e.latest) e.latest = r.date;
    }
    const list = Object.values(byW).sort((a, b) => b.total - a.total);
    return { workers: list, total: Math.round(list.reduce((a, x) => a + x.total, 0) * 100) / 100,
      record_count: list.reduce((a, x) => a + x.record_count, 0) };
  }

  /* 工作台 */
  if (pathname === '/api/admin/dashboard' && method === 'GET') {
    /* 口径与服务器 /api/admin/dashboard 逐项对齐（v2.0.14）：镜像里有全量记录、
       结算单状态和签字状态，离线算出来的数必须和在线一模一样，不能各算各的 */
    const mo = new Date().toISOString().slice(0, 7);
    const td = todayStr();
    const inMonth = r => (r.date || '').slice(0, 7) === mo;
    const isToday = r => (r.date || '') === td;
    const sum = arr => Math.round(arr.reduce((a, r) => a + (r.amount || 0), 0) * 100) / 100;
    const okStatus = r => r.status === '已通过' || r.status === '已结算';
    const monthPayable = sum(db.records.filter(r => inMonth(r) && okStatus(r)));
    const paidStl = new Set((db.settlements || []).filter(s => s.status === '已发放').map(s => s.server_id || s.id));
    const monthPaid = sum(db.records.filter(r => inMonth(r) && r.status === '已结算' && paidStl.has(r.settlement_id)));
    const unsettled = db.records.filter(r => r.status === '已通过' && !r.settlement_id);
    const todayRecs = db.records.filter(r => isToday(r) && okStatus(r));
    const pendAdv = db.advances.filter(a => a.sig_status === '待工人签字').length;
    const pendStl = (db.settlements || []).filter(s => s.sig_status === '待工人签字').length;
    return { month: mo,
      month_payable: monthPayable, month_records: db.records.filter(inMonth).length,
      month_paid: monthPaid, month_unpaid: Math.round((monthPayable - monthPaid) * 100) / 100,
      pending_review: db.records.filter(r => r.status === '待审核').length,
      pending_settlement_amount: sum(unsettled),
      pending_settlement_workers: new Set(unsettled.map(r => r.worker_id)).size,
      month_advances: sum(db.advances.filter(inMonth)),
      unpaid_settlements: (db.settlements || []).filter(s => s.status === '待发放').length,
      worker_count: db.workers.filter(w => w.active).length, site_count: db.sites.filter(s => s.active).length,
      /* 待签字数从镜像的签字状态里数（待工人签字 = 工头已签、工人未签），离线也是真数 */
      pending_signatures: pendAdv + pendStl, pending_sign_advances: pendAdv, pending_sign_settlements: pendStl,
      today: td,
      today_workers: new Set(todayRecs.map(r => r.worker_id)).size,
      today_records_amount: sum(todayRecs),
      today_advances: sum(db.advances.filter(isToday)) };
  }

  /* 统计（与服务器同口径：只算已通过/已结算） */
  if (pathname === '/api/admin/stats' && method === 'GET') {
    const byMonth = {}, byWorker = {}, bySite = {}, byType = {};
    const add = (o, k, amt) => { const e = o[k] = o[k] || { total: 0, cnt: 0 }; e.total += amt; e.cnt++; };
    for (const r of db.records) {
      if (r.status !== '已通过' && r.status !== '已结算') continue;
      add(byMonth, (r.date || '').slice(0, 7), r.amount);
      add(byWorker, wName(r.worker_id) || ('工人' + r.worker_id), r.amount);
      add(bySite, r.site_id ? (sName(r.site_id) || '未指定') : '未指定', r.amount);
      add(byType, r.pay_type, r.amount);
    }
    const round = o => { Object.values(o).forEach(e => e.total = Math.round(e.total * 100) / 100); };
    [byMonth, byWorker, bySite, byType].forEach(round);
    return {
      trend: Object.keys(byMonth).sort().slice(-6).map(k => ({ month: k, total: byMonth[k].total })),
      ranking: Object.entries(byWorker).map(([name, e]) => ({ name, total: e.total, cnt: e.cnt })).sort((a, b) => b.total - a.total).slice(0, 20),
      per_site: Object.entries(bySite).map(([name, e]) => ({ name, total: e.total, cnt: e.cnt })).sort((a, b) => b.total - a.total),
      by_type: Object.entries(byType).map(([pay_type, e]) => ({ pay_type, total: e.total, cnt: e.cnt })) };
  }

  /* 考勤 / 对工单（与服务器同口径：已驳回不计入；待审核单独统计、不混进已通过） */
  const attPayload = (workerId, start, end, siteId) => {
    const w = db.workers.find(x => x.id === +workerId);
    if (!w) throw new Error('工人不存在');
    let recs = db.records.filter(r => r.worker_id === +workerId && r.date >= start && r.date <= end
      && (r.status === '待审核' || r.status === '已通过' || r.status === '已结算'));
    if (siteId) recs = recs.filter(r => r.site_id === +siteId);
    recs = recs.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id - b.id).map(joinRec);
    const days = {}, byType = {};
    let amtOk = 0, amtPend = 0;
    for (const r of recs) {
      const d = days[r.date] = days[r.date] || { records: [], amount_approved: 0, amount_pending: 0 };
      d.records.push(r);
      if (r.status === '待审核') { d.amount_pending = Math.round((d.amount_pending + r.amount) * 100) / 100; amtPend += r.amount; }
      else { d.amount_approved = Math.round((d.amount_approved + r.amount) * 100) / 100; amtOk += r.amount; }
      const bt = byType[r.pay_type] = byType[r.pay_type] || { quantity: 0, count: 0 };
      bt.quantity = Math.round((bt.quantity + (r.quantity || 0)) * 100) / 100; bt.count++;
    }
    return { worker: { id: w.id, name: w.name, trade: w.trade, team: w.team, pay_type: w.pay_type, unit_price: w.unit_price },
      start, end, site_id: siteId || 0, days,
      stats: { attendance_days: Object.keys(days).length, by_type: byType,
        amount_approved: Math.round(amtOk * 100) / 100, amount_pending: Math.round(amtPend * 100) / 100, record_count: recs.length } };
  };
  /* 全班组考勤（本地版，与服务器 crew 口径一致：只算已通过/已结算，待审核不计入） */
  const crewPayload = (start, end, siteId) => {
    let recs = db.records.filter(r => r.date >= start && r.date <= end
      && (r.status === '已通过' || r.status === '已结算'));
    if (siteId) recs = recs.filter(r => r.site_id === +siteId);
    recs = recs.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id - b.id).map(joinRec);
    const days = {}, byDay = {};
    for (const r of recs) (byDay[r.date] = byDay[r.date] || []).push(r);
    let personDays = 0, amount = 0;
    const workers = new Set();
    for (const [ds, rs] of Object.entries(byDay)) {
      const hc = new Set(rs.map(r => r.worker_id)).size;
      const amt = Math.round(rs.reduce((a, r) => a + r.amount, 0) * 100) / 100;
      days[ds] = { headcount: hc, amount: amt, records: rs };
      personDays += hc; amount = Math.round((amount + amt) * 100) / 100;
      rs.forEach(r => workers.add(r.worker_id));
    }
    return { crew: true, start, end, site_id: siteId || 0, days,
      stats: { person_days: personDays, amount_approved: amount, worker_count: workers.size, record_count: recs.length } };
  };
  if (pathname === '/api/attendance/calendar' && method === 'GET') {
    const mo = q.get('month') || new Date().toISOString().slice(0, 7);
    const [yy, mm] = mo.split('-').map(Number);
    const last = new Date(yy, mm, 0).getDate();
    let wid = widParam(q.get('worker_id'));
    if (!wid && state.role === 'worker') wid = ownLocalWid();   // 工人永远只看自己，不落到全班组
    const siteId = +(q.get('site_id') || 0) || null;
    if (!wid) return { mode: 'month', month: mo, ...crewPayload(mo + '-01', `${mo}-${String(last).padStart(2, '0')}`, siteId) };
    const p = attPayload(wid, mo + '-01', `${mo}-${String(last).padStart(2, '0')}`, siteId);
    return { mode: 'month', month: mo, ...p };
  }
  if (pathname === '/api/attendance/range' && method === 'GET') {
    let wid = widParam(q.get('worker_id'));
    if (!wid && state.role === 'worker') wid = ownLocalWid();
    const siteId = +(q.get('site_id') || 0) || null;
    if (!wid) return { mode: 'range', ...crewPayload(q.get('start') || '', q.get('end') || '', siteId) };
    const p = attPayload(wid, q.get('start') || '', q.get('end') || '', siteId);
    return { mode: 'range', ...p };
  }
  /* 本地对工（与服务器同口径：本地记录均为已通过、无已结算拆分） */
  const reconLocal = (wid, start, end, siteId) => {
    const w = db.workers.find(x => x.id === wid);
    if (!w) throw new Error('工人不存在');
    let lines = db.records.filter(r => r.worker_id === wid && r.date >= start && r.date <= end);
    if (siteId) lines = lines.filter(r => r.site_id === siteId);
    lines = lines.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id - b.id)
      .map(r => ({ ...joinRec(r), piece_unit: (db.piece_items.find(p => p.id === r.piece_item_id) || {}).unit || null }));
    const gross = Math.round(lines.reduce((a, r) => a + r.amount, 0) * 100) / 100;
    const advs = db.advances.filter(a => a.worker_id === wid && !a.settlement_id && a.deducted && a.date <= end)
      .sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id - b.id).map(joinAdv);
    const advTotal = Math.round(advs.reduce((a, x) => a + x.amount, 0) * 100) / 100;
    const site = siteId ? (() => { const s = db.sites.find(x => x.id === siteId); return s ? { id: s.id, name: s.name } : null; })() : null;
    return { worker: { id: w.id, name: w.name, trade: w.trade, team: w.team }, period: { start, end }, site,
      lines, gross, settled_amount: 0, pending_payable: gross, advances: advs, advance_total: advTotal,
      net: Math.round((gross - advTotal) * 100) / 100, pending_records_count: 0, pending_records_amount: 0,
      generated_at: nowISO() };
  };
  if (pathname === '/api/reconcile' && method === 'GET') {
    let wid = widParam(q.get('worker_id'));
    if (!wid && state.role === 'worker') wid = ownLocalWid();
    return reconLocal(wid, q.get('start') || '', q.get('end') || '', +(q.get('site_id') || 0));
  }
  if (pathname === '/api/reconcile/all' && method === 'GET') {
    const start = q.get('start') || '', end = q.get('end') || '', siteId = +(q.get('site_id') || 0);
    const site = siteId ? (() => { const s = db.sites.find(x => x.id === siteId); return s ? { id: s.id, name: s.name } : null; })() : null;
    const workers = [], totals = { gross: 0, settled_amount: 0, pending_payable: 0, advance_total: 0, net: 0, pending_records_count: 0, pending_records_amount: 0 };
    const r2 = n => Math.round(n * 100) / 100;
    for (const w of db.workers.slice().sort((a, b) => a.id - b.id)) {
      const p = reconLocal(w.id, start, end, siteId);
      if (!p.lines.length && !p.advance_total) continue;
      workers.push(p);
      for (const k of ['gross', 'settled_amount', 'pending_payable', 'advance_total', 'net', 'pending_records_amount']) totals[k] = r2(totals[k] + p[k]);
      totals.pending_records_count += p.pending_records_count;
    }
    return { period: { start, end }, site, workers, totals, generated_at: nowISO() };
  }

  throw new Error('本地模式下不可用，连接服务器后可用');
}

/* 把本地记录上传到服务器（登录成功后调用）：按 client_uuid 去重，传过的不会重复。
   工头：本地的工人/工地/计件项目先在服务器上建好（同名复用）再传记录；
   工人：记录上传后直接已通过，工地/项目按名字对上服务器的，对不上的写进备注。
   已上传过的记录若在本地改过（dirty 标记），工头走 PUT 更新服务器那条，不当新记录重传；
   借支只传没传过的（工头接口，同样按 client_uuid 去重）。
   传输一律走 apiServer（直连 + 令牌），与当前 state.local 无关：本地模式下只要存有
   有效令牌就能补传；服务器侧名单在本地变量里对名字，不污染界面正在用的状态。 */
let _pushing = false;
async function pushLocalRecords() {
  if (_pushing) return { pushed: 0, failed: 0, skipped: 0, created: 0, updated: 0, deleted: 0, conflicts: 0, busy: true };
  _pushing = true;
  try { return await _pushLocalRecordsImpl(); }
  finally { _pushing = false; }
}

async function _pushLocalRecordsImpl() {
  const db = ldb();
  let pushed = 0, failed = 0, skipped = 0;
  let created = 0, updated = 0, deleted = 0, conflicts = 0;
  let wMap = {}, sMap = {}, pMap = {};
  /* 冲突处理（服务器为准）：离线改的那条在服务器上已被结账锁定 → 把服务器版本拉回来
     覆盖本地行，本地改动丢弃，计入 conflicts，登录同步汇总里会告诉用户。 */
  const overwriteRecordFromServer = async (r) => {
    delete r.dirty;
    try {
      const wid = wMap[r.worker_id];
      if (!wid) return;
      const list = await apiServer('/api/records?worker_id=' + wid);
      const s = (list || []).find(x => x.id === r.server_id);
      if (!s) return;
      const lw = db.workers.find(w => w.server_id === s.worker_id);
      const ls2 = db.sites.find(x => x.server_id === s.site_id);
      const lp = db.piece_items.find(x => x.server_id === s.piece_item_id);
      Object.assign(r, { worker_id: lw ? lw.id : r.worker_id, site_id: ls2 ? ls2.id : null,
        date: s.date, pay_type: s.pay_type, quantity: s.quantity, unit_price: s.unit_price,
        overtime_hours: s.overtime_hours || 0, amount: s.amount, note: s.note || '',
        status: s.status, settlement_id: s.settlement_id,
        piece_item_id: lp ? lp.id : null, piece_item_name: s.piece_item_name || '' });
    } catch (e) { /* 拉不回来就只清 dirty，行会在下次退出登录重新播种时对齐 */ }
  };
  try {
    const role = state.local ? (lsGet('jg_role') || 'admin') : (state.role || 'admin');
    const lists = await Promise.all([
      apiServer('/api/workers'), apiServer('/api/sites'), apiServer('/api/piece-items')]);
    const srvWorkers = lists[0] || [], srvSites = lists[1] || [], srvPieces = lists[2] || [];
    if (role === 'admin') {
      for (const w of db.workers) {
        if (w.server_id) { wMap[w.id] = w.server_id; continue; }
        const found = srvWorkers.find(x => x.name === w.name);
        if (found) w.server_id = found.id;
        else {
          const r = await apiServer('/api/admin/workers', { method: 'POST', body: JSON.stringify({ name: w.name, trade: w.trade, team: w.team || '', address: w.address || '', pay_type: w.pay_type, unit_price: w.unit_price, phone: w.phone, pay_info: w.pay_info }) });
          w.server_id = r.id;
        }
        wMap[w.id] = w.server_id;
      }
      for (const s of db.sites) {
        if (s.server_id) { sMap[s.id] = s.server_id; continue; }
        const found = srvSites.find(x => x.name === s.name);
        if (found) s.server_id = found.id;
        else {
          const r = await apiServer('/api/admin/sites', { method: 'POST', body: JSON.stringify({ name: s.name, address: s.address, client: s.client, start_date: s.start_date }) });
          s.server_id = r.id;
        }
        sMap[s.id] = s.server_id;
      }
      for (const p of db.piece_items) {
        if (p.server_id) { pMap[p.id] = p.server_id; continue; }
        const found = srvPieces.find(x => x.name === p.name);
        if (found) p.server_id = found.id;
        else {
          const r = await apiServer('/api/admin/piece-items', { method: 'POST', body: JSON.stringify({ name: p.name, unit: p.unit, unit_price: p.unit_price }) });
          p.server_id = r.id;
        }
        pMap[p.id] = p.server_id;
      }
    } else {
      for (const s of db.sites) { const f = srvSites.find(x => x.name === s.name); if (f) sMap[s.id] = f.id; }
      for (const p of db.piece_items) { const f = srvPieces.find(x => x.name === p.name); if (f) pMap[p.id] = f.id; }
    }
    const pending = db.records.filter(r => !r.dup_conflict && (!r.server_id || r.dirty));
    for (const r of pending) {
      const body = { date: r.date, pay_type: r.pay_type, quantity: r.quantity, unit_price: r.unit_price,
        overtime_hours: r.overtime_hours, overtime_multiplier: r.overtime_multiplier, note: r.note || '',
        dup_confirmed: !!r.dup_confirmed,
        client_uuid: r.client_uuid || (r.client_uuid = newUuid()) };
      if (role === 'admin') {
        body.worker_id = wMap[r.worker_id];
        if (!body.worker_id) { failed++; continue; }
      }
      body.site_id = sMap[r.site_id] || null;
      if (r.site_id && !body.site_id) {
        const sn = (db.sites.find(s => s.id === r.site_id) || {}).name;
        if (sn && !body.note.includes(sn)) body.note = (body.note ? body.note + ' ' : '') + `（本地工地：${sn}）`;
      }
      body.piece_item_id = pMap[r.piece_item_id] || null;
      if (r.piece_item_id && !body.piece_item_id && r.piece_item_name) {
        body.piece_item_name = r.piece_item_name;
        if (!body.note.includes(r.piece_item_name)) body.note = (body.note ? body.note + ' ' : '') + `（本地项目：${r.piece_item_name}）`;
      }
      try {
        if (!r.server_id) {
          const resp = await apiServer('/api/records', { method: 'POST', body: JSON.stringify(body) });
          r.server_id = resp.id; delete r.dirty; delete r.dup_conflict; pushed++; created++;
        } else if (role === 'admin') {
          const resp = await apiServer('/api/admin/records/' + r.server_id, { method: 'PUT', body: JSON.stringify(body) });
          if (resp && resp.amount !== null && resp.amount !== undefined) r.amount = resp.amount;
          delete r.dirty; pushed++; updated++;
        } else {
          skipped++;  // 工人端没有「改服务器记录」的接口，改动先留在本地（工头端登录后可更新）
        }
      } catch (e) {
        if (e && e.auth) throw e;
        if (r.server_id && e.message && e.message.includes('已结算')) { conflicts++; await overwriteRecordFromServer(r); }
        /* 服务器那头已有同天同工地同计薪的记工、这条本地又没确认过 → 判重复冲突：
           不重记、不丢弃，行上挂冲突原因留在本机（记工列表里标红），工头打开这条
           重新保存（=当面确认）或删掉，二选一处理，不无限重试 */
        else if (!r.server_id && e.detailObj && e.detailObj.code === 'DUP_RECORD') { r.dup_conflict = '当天该工地已有记工'; conflicts++; }
        else failed++;
      }
    }
    if (role === 'admin') {
      for (const a of db.advances.filter(a => !a.server_id)) {
        const wid = wMap[a.worker_id];
        if (!wid) { failed++; continue; }
        try {
          const resp = await apiServer('/api/admin/advances', { method: 'POST', body: JSON.stringify({ worker_id: wid, date: a.date, amount: a.amount, note: a.note || '', payment_method: a.payment_method || '', client_uuid: a.client_uuid || (a.client_uuid = newUuid()) }) });
          a.server_id = resp.id; pushed++; created++;
          // 服务器新建借支默认也是已抵扣，与本地口径一致，不用再动
          /* 这笔借支若在本机签过字（签字落在本地行上），把签字转进待补传队列，
             紧接着的 pushQueuedSignatures 会把它们补传到服务器那张预支单上 */
          if (a.sig_foreman || a.sig_worker) {
            const q = db.sig_queue = db.sig_queue || [];
            if (a.sig_foreman) q.push({ kind: 'advance', server_id: resp.id, role: 'foreman', via: '', image: a.sig_foreman, at: a.sig_foreman_at || '' });
            if (a.sig_worker) q.push({ kind: 'advance', server_id: resp.id, role: 'worker', via: a.sig_worker_via || 'foreman_device', image: a.sig_worker, at: a.sig_worker_at || '' });
          }
        } catch (e) { if (e && e.auth) throw e; failed++; }
      }
      /* 墓碑：退出登录期间删掉的已同步记录/借支 → 在服务器上真删。
         服务器已结账锁定的删不动（冲突）：删除作罢，以服务器为准。
         变空保险生效中（guardInfo 非空）：墓碑先扣在本机不发——不往一台可能
         异常变空的服务器发删除，等保险解除后的下一次推送再处理（见保险说明）。 */
      if (!guardInfo() && Array.isArray(db.deletes) && db.deletes.length) {
        const keep = [];
        for (const t of db.deletes) {
          const url = t.type === 'advance' ? '/api/admin/advances/' + t.server_id
            : t.type === 'worker_purge' ? '/api/admin/workers/' + t.server_id + '/purge'
            : '/api/admin/records/' + t.server_id;
          try { await apiServer(url, { method: 'DELETE' }); deleted++; pushed++; }
          catch (e) {
            if (e && e.auth) throw e;
            if (e.message && e.message.includes('已结算')) conflicts++;
            else if (e.message && e.message.includes('不存在')) { /* 服务器上本来就没有了，目的已达到 */ deleted++; }
            else keep.push(t);
          }
        }
        db.deletes = keep;
      }
    } else if (!guardInfo() && Array.isArray(db.deletes) && db.deletes.length) {
      /* 工人角色没有删除接口：本地删掉的自报记录墓碑直接作废（服务器那条由工头处理）。
         变空保险生效中同样先扣住不作废，等保险解除再处理。 */
      skipped += db.deletes.length; db.deletes = [];
    }
  } finally {
    try { saveLdb(db); } catch (e) {}
    try { updateSyncUI(); } catch (e) {}
  }
  if (!state.local) { try { await loadBase(); } catch (e) {} }
  return { pushed, failed, skipped, created, updated, deleted, conflicts };
}

/* ---------- 本地结算单 + 待补传签字上传（v2.0.16） ----------
   顺序有讲究：先 pushLocalRecords（记录/借支先落服务器、本地行回填 server_id），
   再整单上传结算单——服务器按引用（server_id 优先、client_uuid 兜底）找到记录，
   自己重算金额复核：对不上、或记录已被别的设备结算过 → 判冲突，绝不重复结算。
   冲突单不重试、不删除：留在本机标「同步冲突」+ 原因，工头核对服务器版本后
   可在结算页手动删掉本地这张。成功后本地行换上 server_id、清待同步标记，
   签字图按存储治理缩成缩略图（见 sigThumb）。 */
function sigThumb(dataUrl) {
  /* 签字图缩略：原图是 ≤600px 宽的 PNG data URL。上传确认后本机只留一张
     120px 宽的小图（状态与时间另存字段，不受影响）；生成失败就只留状态。
     没上传确认的签字图一律原样保留，绝不许缩——那是唯一的凭据。 */
  return new Promise(resolve => {
    if (!dataUrl) return resolve('');
    let done = false;
    const fin = v => { if (!done) { done = true; resolve(v || ''); } };
    const timer = setTimeout(() => fin(''), 1500);
    try {
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, 120 / (img.width || 600));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round((img.width || 600) * scale));
          c.height = Math.max(1, Math.round((img.height || 200) * scale));
          const ctx = c.getContext ? c.getContext('2d') : null;
          if (!ctx || !ctx.drawImage) { clearTimeout(timer); return fin(''); }
          ctx.drawImage(img, 0, 0, c.width, c.height);
          clearTimeout(timer);
          fin(c.toDataURL('image/png'));
        } catch (e) { clearTimeout(timer); fin(''); }
      };
      img.onerror = () => { clearTimeout(timer); fin(''); };
      img.src = dataUrl;
    } catch (e) { clearTimeout(timer); fin(''); }
  });
}

let _pushingStl = false;
async function pushLocalSettlements() {
  const res = { uploaded: 0, conflicts: 0, failed: 0 };
  if (_pushingStl || !state.token) return res;
  const db0 = ldb();
  const pending = (db0.settlements || []).filter(s => !s.server_id && s.local_pending && !s.sync_conflict);
  if (!pending.length) return res;
  _pushingStl = true;
  try {
    const payload = { settlements: [], signatures: [] };
    const sendable = [];
    for (const s of pending) {
      const w = db0.workers.find(x => x.id === s.worker_id);
      if (!w || !w.server_id) { res.failed++; continue; }   // 工人还没上服务器：这轮先跳过，下个触发点再试
      const recRefs = [], advRefs = [];
      let missing = false;
      for (const rid of (s.record_ids || [])) {
        const r = db0.records.find(x => x.id === rid);
        if (!r) { missing = true; break; }
        recRefs.push(r.server_id ? { server_id: r.server_id } : { client_uuid: r.client_uuid });
      }
      if (missing) { res.failed++; continue; }
      for (const aid of (s.advance_ids || [])) {
        const a = db0.advances.find(x => x.id === aid);
        if (!a) { missing = true; break; }
        advRefs.push(a.server_id ? { server_id: a.server_id } : { client_uuid: a.client_uuid });
      }
      if (missing) { res.failed++; continue; }
      sendable.push(s);
      payload.settlements.push({
        client_uuid: s.client_uuid, worker_id: w.server_id,
        period_start: s.period_start, period_end: s.period_end,
        payment_method: s.payment_method || '', paid: s.status === '已发放',
        gross: s.gross, advance_deduction: s.advance_deduction, net: s.net,
        record_refs: recRefs, advance_refs: advRefs,
        sig_foreman: s.sig_foreman || '', sig_worker: s.sig_worker || '',
        sig_worker_via: s.sig_worker_via || '',
      });
    }
    if (!payload.settlements.length) return res;
    const resp = await apiServer('/api/sync/push-local', { method: 'POST', body: JSON.stringify(payload) });
    const byUuid = {};
    ((resp && resp.settlements) || []).forEach(x => { byUuid[x.client_uuid] = x; });
    const db = ldb();
    for (const s of sendable) {
      const row = (db.settlements || []).find(x => x.client_uuid === s.client_uuid);
      const r = byUuid[s.client_uuid];
      if (!row || !r) { res.failed++; continue; }
      if (r.status === 'created' || r.status === 'exists') {
        row.server_id = r.server_id;
        row.local_pending = 0;
        /* 上传已确认：被这张单锁住的记录/借支不再需要 dirty 保护（服务器已是结算态） */
        for (const rid of (row.record_ids || [])) { const lr = db.records.find(x => x.id === rid); if (lr) delete lr.dirty; }
        for (const aid of (row.advance_ids || [])) { const la = db.advances.find(x => x.id === aid); if (la) delete la.dirty; }
        /* 签字图缩成缩略图、明细快照删掉（服务器都有了），给 localStorage 瘦身 */
        if (row.sig_foreman) row.sig_foreman = await sigThumb(row.sig_foreman);
        if (row.sig_worker) row.sig_worker = await sigThumb(row.sig_worker);
        row.sig_pruned = 1;
        delete row.items; delete row.record_ids; delete row.advance_ids;
        res.uploaded++;
      } else {
        row.sync_conflict = r.reason || '和服务器对不上';
        res.conflicts++;
      }
    }
    saveLdb(db);
    return res;
  } catch (e) {
    if (e && e.auth) throw e;
    res.failed += pending.length;
    return res;
  } finally { _pushingStl = false; }
}

async function pushQueuedSignatures() {
  const res = { applied: 0, dropped: 0 };
  if (!state.token) return res;
  const db0 = ldb();
  const queue = (db0.sig_queue || []).slice();
  if (!queue.length) return res;
  const resp = await apiServer('/api/sync/push-local', {
    method: 'POST',
    body: JSON.stringify({ settlements: [], signatures: queue.map(q => ({
      kind: q.kind, server_id: q.server_id, role: q.role, via: q.via || '', image: q.image })) }),
  });
  const results = (resp && resp.signatures) || [];
  const db = ldb();
  const keep = [];
  queue.forEach((q, i) => {
    const r = results[i];
    if (r && (r.status === 'applied' || r.status === 'already')) { res.applied++; return; }   // 已确认：出队，本地不再留这张签字图
    if (r && r.status === 'rejected' && String(r.reason || '').includes('找不到')) { res.dropped++; return; }   // 单据在服务器上没了：留着也永远传不上，弃掉并计数
    keep.push(q);   // 其余（含暂时性的拒绝，如工头还没先签）：留在队列，下个触发点再传
  });
  db.sig_queue = keep;
  saveLdb(db);
  return res;
}

/* 一次「全部待传」冲刷：记录/借支/墓碑 → 本地结算单 → 待补传签字，顺序不能反
   （结算单引用记录，记录必须先落服务器）。登录、手动同步、镜像恢复共用这一条。 */
async function flushLocalPushes() {
  const out = { pushed: 0, failed: 0, created: 0, updated: 0, deleted: 0, conflicts: 0,
    settlementsUploaded: 0, settlementsConflict: 0, signaturesApplied: 0, signaturesDropped: 0 };
  const r = await pushLocalRecords();
  for (const k of ['pushed', 'failed', 'created', 'updated', 'deleted', 'conflicts']) out[k] += (r && r[k]) || 0;
  if (state.token) {
    const s = await pushLocalSettlements();
    out.settlementsUploaded += s.uploaded; out.settlementsConflict += s.conflicts;
    out.failed += s.failed; out.pushed += s.uploaded;
    const g = await pushQueuedSignatures();
    out.signaturesApplied += g.applied; out.signaturesDropped += g.dropped; out.pushed += g.applied;
  }
  try { updateSyncUI(); } catch (e) {}
  return out;
}

/* ---------- 保存后自动补传（v2.0.16 已下线） ----------
   旧模型是「本地一保存就后台补传」；新模型（用户定版）只有五个事件触发点
   （见同步引擎处的 triggerSync 说明），保存动作本身不再触发任何网络请求，
   记工/批量保存的界面层会显式调 triggerSync('record')。这里只留一个空钩子，
   兼容 apiLocal 里还在调它的老位置。 */
function _noteLocalSaved() {}

/* ---------- 登录 / 连接服务器（账号 + 密码；地址内置，不用填） ---------- */
function showApp() { $('#app-view').classList.remove('hidden'); }
function applyIdentity(me) {
  state.role = me.role; state.username = me.username;
  state.displayName = me.display_name || '';
  state.workerId = me.worker_id || 0; state.workerName = me.worker_name || '';
  localStorage.setItem('jg_role', state.role); localStorage.setItem('jg_username', state.username);
  localStorage.setItem('jg_display_name', state.displayName);
  localStorage.setItem('jg_worker_id', state.workerId);
  localStorage.setItem('jg_worker_name', state.workerName);
}
function clearIdentity() {
  _authEpoch++;   // 身份代次 +1：在途同步/拉镜像的迟到结果一律作废（v2.0.15）
  encClear();   // 身份清掉时加密通道的会话密钥一并清掉
  state.offlineAuto = false;   // 身份都没了就不存在「等联网恢复」一说
  state.token = ''; state.role = ''; state.username = ''; state.displayName = ''; state.workerId = 0; state.workerName = '';
  state.pendingCount = 0;
  /* 身份没了（退出/被顶/过期）结账拦截一并解除：拦截只对「服务器模式 + 本人会话」成立 */
  try { sigGate = null; sigPopQueue = []; sigPopPresenting = false; } catch (e) {}
  ['jg_token', 'jg_role', 'jg_username', 'jg_display_name', 'jg_worker_id', 'jg_worker_name'].forEach(k => localStorage.removeItem(k));
}
/* 带超时的中断控制器（老 WebView 没有 AbortController 时降级为无超时） */
function abortAfter(ms) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    return { signal: ctl.signal, done: () => clearTimeout(t) };
  } catch (e) { return { signal: undefined, done: () => {} }; }
}
/* 直接调服务器（不走本地数据层）：登录、令牌校验、注册用 */
async function serverFetch(path, opts = {}, timeoutMs = 10000) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  const ab = abortAfter(timeoutMs);
  try {
    return await encAwareFetch(apiBase() + path, { ...opts, headers, signal: ab.signal });
  } finally { ab.done(); }
}
async function fetchMe() {
  const resp = await serverFetch('/api/me', { headers: { Authorization: 'Bearer ' + state.token } }, 8000);
  if (resp.status === 401) {
    const e = new Error('登录已过期'); e.auth = true;
    throw e;
  }
  if (!resp.ok) throw new Error('服务器无响应(' + resp.status + ')');
  return resp.json();
}
async function doLogin(username, password) {
  /* 先走加密登录（v2.0.13）：支持 WebCrypto 的设备默认全程密文；
     通道建不起来（老服务器/老设备）才回退明文登录，认证类错误不回退。 */
  let r = null;
  if (JGEnc.supported) {
    try { r = await encLogin(username, password); }
    catch (e) { if (e && e.status) throw e; r = null; }
  }
  if (!r) {
    let resp;
    try { resp = await serverFetch('/api/login', { method: 'POST', body: JSON.stringify({ username, password }) }); }
    catch (e) { throw new Error('连不上服务器，检查网络后再试'); }
    if (!resp.ok) {
      let msg = '登录失败(' + resp.status + ')';
      try { msg = (await resp.json()).detail || msg; } catch (e) {}
      throw new Error(msg);
    }
    encClear();   // 明文登录：清掉可能残留的上一次会话密钥，状态如实显示未开启
    r = await resp.json();
  }
  state.token = r.token; state.role = r.role; state.username = r.username;
  state.displayName = r.display_name || '';
  state.workerId = r.worker_id || 0; state.workerName = r.worker_name || '';
  localStorage.setItem('jg_token', r.token); localStorage.setItem('jg_role', r.role);
  localStorage.setItem('jg_username', r.username); localStorage.setItem('jg_display_name', state.displayName);
  localStorage.setItem('jg_worker_id', state.workerId);
  localStorage.setItem('jg_worker_name', state.workerName);
  state.local = false;
  try { localStorage.removeItem('jg_offline_work'); } catch (e) {}
  await enterApp();
  /* 登录 = 向云端对一次账（v2.0.16 触发点 4）：把本机的改动全部推上服务器——
     记录/借支新建按 client_uuid 去重、改过的按 server_id 更新、删掉的按墓碑真删；
     本地结算单整单上传（服务器重算复核，对不上判冲突）；本地签好的签字一并补传。
     个别条目在服务器上已被结账锁定的，按服务器版本为准（本地改动丢弃）。
     同步完给一句汇总，让用户心里有数。 */
  try {
    const r = await flushLocalPushes();
    const parts = [];
    if (r.created) parts.push(`上传 ${r.created} 条`);
    if (r.updated) parts.push(`更新 ${r.updated} 条`);
    if (r.deleted) parts.push(`删除 ${r.deleted} 条`);
    if (r.settlementsUploaded) parts.push(`结算单 ${r.settlementsUploaded} 张`);
    if (r.signaturesApplied) parts.push(`签字 ${r.signaturesApplied} 份`);
    if (r.conflicts) parts.push(`${r.conflicts} 条已在服务器结账锁定，按服务器版本为准`);
    if (r.settlementsConflict) parts.push(`${r.settlementsConflict} 张结算单和服务器对不上，已标「同步冲突」`);
    if (parts.length) toast('已同步：' + parts.join('，'), 4200);
    else if (r.failed) toast(`有 ${r.failed} 条没同步成功，下次记工或签字时再传`, 3200);
    if (parts.length || r.failed) { try { await go(state.page, true); } catch (e) {} }
  } catch (e) { /* 同步失败不挡登录，下个触发点会再试 */ }
  /* 推送完再拉一份全量镜像：退出/断网时看到、改到的就是这份完整副本 */
  try { if (await pullMirror()) { await loadBase(); try { await go(state.page, true); } catch (e) {} } } catch (e) {}
  maybeOfferUpload();
}
/* ================= 全量镜像（v2.0.14） =================
   本机镜像 = 服务器数据的完整副本（工人/工地/班组/计件/全部记工/借支/结算单汇总），
   登录、启动、数据变化时从 /api/sync/full 整份拉回。退出登录看的是它、断网用的也是它，
   所以「退出后数据都没了」不会再发生——除非用户在设置里亲手「清除本机数据」。
   替换不是无脑覆盖：本机还没同步的改动必须保住——
   · 本地新建（无 server_id）的行原样保留；
   · 本地改过（dirty）的记录保留本地版本，等推送时按冲突规则（服务器已结账的以服务器为准）处理；
   · 本地删掉的（墓碑）不让服务器版本把行「复活」，墓碑留到推送时在服务器上真删；
   其余纯镜像行以服务器为准：服务器上删了的剪掉、改了的更新。
   基础表里被未同步记录引用着的行（工人/工地/计件）即使服务器上没了也先留着，
   不然本地记录会指着一个不存在的人。prune=false 时只合并、不剪枝（缓存播种用，
   缓存可能只有部分数据，剪枝会误删）。 */

/* ---------- 服务器异常变空保险（v2.0.18） ----------
   镜像的口径是「服务器为准」：服务器上没了的行，剪枝时会从本机镜像里删掉。
   万一 NAS 上的数据库丢了、服务器带着空库回来，一次正常同步就会把手机里的
   完整镜像剪个精光——数据就真没了。这道保险专门防这一种情况：
   · 触发（保险未生效时，每次全量拉取先评估）：本机四表（工人+记工+借支+结算单）
     合计 localTotal ≥ 10 条（本机确有数据），且拉回来的 pulledTotal == 0，
     或 pulledTotal 不到本机的 10% 且记工一条都没有（pulledRecords == 0）
     → 判定服务器异常变空：置位 db.server_lost_guard，本次拉取改走
     prune=false 只合并、不剪枝，本机一条都不删；横幅 + 设置页红字常驻提醒。
   · 生效期间：后续每次拉取仍只合并、不剪枝；本机新记的工/新结的账照常推送
     （只往服务器加数据，不受影响）；唯独「墓碑删除」先扣住不发——不往一台
     可能不对劲的服务器发删除，等保险解除后的下一次推送再处理。
   · 解除（保险生效时，每次拉取评估）：拉回来的数据重新成规模——
     pulledTotal ≥ 本机合计的一半，或记工 > 0 且 pulledTotal ≥ 10
     → 清除标记，本次拉取恢复 prune=true 正常剪枝（服务器上真删掉的行
     这时才同步删掉），并 toast 告知已恢复。
   · 全新安装（本机也是空的）不会触发：localTotal ≥ 10 是前置条件。
   保险状态存在本地库里（server_lost_guard），重启 App 不失效；内存里缓存一份
   （_guardFlag），避免每次刷同步徽标都解析整份本地库。 */
let _guardFlag = undefined;   // undefined=还没读过；null=未生效；对象=生效中
function guardInfo() {
  if (_guardFlag === undefined) {
    try { _guardFlag = ldb().server_lost_guard || null; } catch (e) { _guardFlag = null; }
  }
  return _guardFlag;
}
function setGuardFlag(v) {
  _guardFlag = v;
  try { const db = ldb(); db.server_lost_guard = v; saveLdb(db); } catch (e) {}
  updateGuardUI();
}
function updateGuardUI() {
  const on = !!guardInfo();
  const b = $('#guard-banner');
  if (b) b.classList.toggle('hidden', !on);
  const el = $('#pf-guard-status');
  if (el) el.classList.toggle('hidden', !on);
}
/* 全量拉取的统一入口：先评估变空保险，再决定这次是剪枝还是只合并。
   pullMirror、seedLocalFromServer 都走这里。 */
function applyFullPull(full) {
  const db = ldb();
  const count = a => (Array.isArray(a) ? a.length : 0);
  const localTotal = count(db.workers) + count(db.records) + count(db.advances) + count(db.settlements);
  const pulledTotal = count(full.workers) + count(full.records) + count(full.advances) + count(full.settlements);
  const pulledRecords = count(full.records);
  let prune = true;
  if (guardInfo()) {
    if (pulledTotal >= localTotal * 0.5 || (pulledRecords > 0 && pulledTotal >= 10)) {
      setGuardFlag(null);   // 服务器数据回来了：解除保险，本次恢复正常剪枝
      toast('服务器数据已恢复，同步恢复正常', 3600);
    } else {
      prune = false;        // 保险生效中：只合并、不剪枝
    }
  } else if (localTotal >= 10 && (pulledTotal === 0 || (pulledTotal < localTotal * 0.1 && pulledRecords === 0))) {
    setGuardFlag({ at: new Date().toISOString(), local_total: localTotal, pulled_total: pulledTotal });
    prune = false;
    toast('服务器数据异常变空，已暂停同步覆盖，本机数据完好无损', 4200);
  }
  if (!prune) {
    /* 保险状态下别让空服务器的计数把镜像元信息冲成 0：设置页显示的仍是
       上一次健康同步的规模，和「本机数据完好」对得上 */
    const keepMeta = { ...full };
    delete keepMeta.counts;
    applyMirrorToDb(keepMeta, false);
  } else {
    applyMirrorToDb(full, true);
  }
  updateGuardUI();
}

function applyMirrorToDb(full, prune = true) {
  const db = ldb();
  const tomb = new Set((db.deletes || []).map(t => t.type + ':' + t.server_id));
  /* 待补传的「整工删除」墓碑：服务器那边还没删掉之前，整份拉取里跳过他和他的
     全部账，免得本地刚连带删完、一次拉取又把人和账一起拉回来（墓碑补传成功后
     服务器自然不再下发） */
  const purgingSrv = new Set((db.deletes || []).filter(t => t.type === 'worker_purge').map(t => t.server_id));
  if (purgingSrv.size) {
    full = { ...full,
      workers: (full.workers || []).filter(w => !purgingSrv.has(w.id)),
      records: (full.records || []).filter(r => !purgingSrv.has(r.worker_id)),
      advances: (full.advances || []).filter(a => !purgingSrv.has(a.worker_id)),
      settlements: (full.settlements || []).filter(s => !purgingSrv.has(s.worker_id)) };
  }
  const keepBase = { workers: new Set(), sites: new Set(), piece_items: new Set() };
  for (const r of db.records) if (!r.server_id || r.dirty) {
    keepBase.workers.add(r.worker_id);
    if (r.site_id) keepBase.sites.add(r.site_id);
    if (r.piece_item_id) keepBase.piece_items.add(r.piece_item_id);
  }
  for (const a of db.advances) if (!a.server_id) keepBase.workers.add(a.worker_id);

  const rebuildBase = (arr, srvRows, fields, seqKey, keepSet) => {
    const bySrv = new Map(arr.filter(x => x.server_id).map(x => [x.server_id, x]));
    const out = [];
    const seen = new Set();
    for (const s of srvRows || []) {
      let row = bySrv.get(s.id);
      if (!row) row = { id: db.seq[seqKey]++, server_id: s.id };
      for (const f of fields) row[f] = s[f];
      out.push(row); seen.add(row.id);
    }
    for (const row of arr) {
      if (seen.has(row.id)) continue;
      if (!row.server_id || !prune || (keepSet && keepSet.has(row.id))) { out.push(row); seen.add(row.id); }
    }
    return out;
  };
  db.workers = rebuildBase(db.workers, full.workers,
    ['name', 'trade', 'team', 'team_id', 'address', 'pay_type', 'unit_price', 'phone', 'pay_info', 'active', 'username', 'created_at'],
    'worker', keepBase.workers);
  db.sites = rebuildBase(db.sites, full.sites,
    ['name', 'address', 'client', 'start_date', 'active', 'site_code'], 'site', keepBase.sites);
  db.teams = rebuildBase(db.teams, full.teams, ['name', 'note'], 'team', null);
  db.piece_items = rebuildBase(db.piece_items, full.piece_items,
    ['name', 'unit', 'unit_price', 'active'], 'piece', keepBase.piece_items);
  const idMap = arr => { const m = {}; for (const x of arr) if (x.server_id) m[x.server_id] = x.id; return m; };
  const wMap = idMap(db.workers), sMap = idMap(db.sites), tMap = idMap(db.teams), pMap = idMap(db.piece_items);
  (full.teams || []).forEach(s => {
    const row = db.teams.find(x => x.server_id === s.id);
    if (row) row.leader_worker_id = s.leader_worker_id ? (wMap[s.leader_worker_id] || null) : null;
  });
  (full.workers || []).forEach(s => {
    const row = db.workers.find(x => x.server_id === s.id);
    if (row) row.team_id = s.team_id ? (tMap[s.team_id] || null) : null;
  });

  const rebuildRows = (arr, srvRows, seqKey, type, fields) => {
    const bySrv = new Map(arr.filter(x => x.server_id).map(x => [x.server_id, x]));
    const srvIds = new Set((srvRows || []).map(s => s.id));
    const out = [];
    for (const s of srvRows || []) {
      if (tomb.has(type + ':' + s.id)) continue;                 // 本地已删：不复活
      let row = bySrv.get(s.id);
      if (row && row.dirty) { out.push(row); continue; }         // 本地改动未推送：保留本地版
      if (!row) row = { id: db.seq[seqKey]++, server_id: s.id };
      for (const f of fields) row[f] = s[f];
      row.worker_id = wMap[s.worker_id] || row.worker_id;
      if ('site_id' in s) row.site_id = s.site_id ? (sMap[s.site_id] || null) : null;
      if ('piece_item_id' in s) row.piece_item_id = s.piece_item_id ? (pMap[s.piece_item_id] || null) : null;
      if (!row.client_uuid) row.client_uuid = s.client_uuid || newUuid();
      out.push(row);
    }
    for (const row of arr) {
      if (!row.server_id) { out.push(row); continue; }           // 本地新建
      if (srvIds.has(row.server_id)) continue;                   // 上面已处理
      if (tomb.has(type + ':' + row.server_id)) continue;        // 已删待推送
      if (row.dirty || !prune) out.push(row);                    // 未推送改动 / 不剪枝时保留
    }
    return out;
  };
  db.records = rebuildRows(db.records, full.records, 'record', 'record',
    ['date', 'pay_type', 'quantity', 'unit_price', 'overtime_hours', 'overtime_multiplier',
     'amount', 'note', 'status', 'submitted_by', 'settlement_id', 'piece_item_name', 'created_at']);
  db.advances = rebuildRows(db.advances, full.advances, 'advance', 'advance',
    ['date', 'amount', 'note', 'settlement_id', 'deducted', 'deducted_at', 'created_at',
     'payment_method', 'sig_status', 'sig_foreman_at', 'sig_worker_at', 'sig_worker_via']);

  /* 结算单：服务器行以服务器为准；本地行（server_id 为空：待同步/冲突）永远保留，
     不许被整表替换冲掉（v2.0.16 本地结算的前提）。本地行靠负数 id 与服务器行隔离。
     拉取时顺带做冲突侦测：本地待同步单锁住的记工若在服务器上已被结算（别的设备
     先结了账），这单上传时必然冲突——提前标出来，不等上传才发现，更不许静默丢弃。 */
  if (Array.isArray(full.settlements)) {
    const oldBySrv = new Map((db.settlements || []).filter(x => x.server_id).map(x => [x.server_id, x]));
    const out = (db.settlements || []).filter(x => !x.server_id);   // 本地单先全部保留
    if (!prune) for (const row of (db.settlements || [])) {
      if (row.server_id && !(full.settlements || []).some(s => s.id === row.server_id)) out.push(row);
    }
    for (const s of full.settlements) {
      const wid = wMap[s.worker_id];
      if (!wid) continue;
      let row = oldBySrv.get(s.id);
      if (!row) row = { id: db.seq.settlement++, server_id: s.id };
      Object.assign(row, { worker_id: wid, period_start: s.period_start, period_end: s.period_end,
        gross: s.gross, advance_deduction: s.advance_deduction, net: s.net, status: s.status,
        created_at: s.created_at, paid_at: s.paid_at || '', payment_method: s.payment_method || '',
        items_count: s.items_count || 0, advances_count: s.advances_count || 0,
        sig_status: s.sig_status || '未开单', sig_foreman_at: s.sig_foreman_at || '',
        sig_worker_at: s.sig_worker_at || '', sig_worker_via: s.sig_worker_via || '',
        sig_foreman_image: s.sig_foreman_image || '' });
      out.push(row);
    }
    const srvSettledRecs = new Set((full.records || []).filter(r => r.settlement_id).map(r => r.id));
    const srvSettledAdvs = new Set((full.advances || []).filter(a => a.settlement_id).map(a => a.id));
    for (const row of out) {
      if (row.server_id || !row.local_pending || row.sync_conflict) continue;
      const recHit = (row.record_ids || []).some(rid => {
        const lr = db.records.find(x => x.id === rid);
        return lr && lr.server_id && srvSettledRecs.has(lr.server_id);
      });
      const advHit = (row.advance_ids || []).some(aid => {
        const la = db.advances.find(x => x.id === aid);
        return la && la.server_id && srvSettledAdvs.has(la.server_id);
      });
      if (recHit || advHit) row.sync_conflict = '有记工已经在服务器上被结算过了（可能是在另一台设备上结的账），这张本地单传不上去';
    }
    db.settlements = out;
  }
  if (full.counts) { db.mirror = { at: new Date().toISOString(), counts: full.counts }; _mirrorMeta = db.mirror; }
  saveLdb(db);
}

let _pullingMirror = false;
async function pullMirror(timeoutMs) {
  if (!state.token || _pullingMirror) return false;
  _pullingMirror = true;
  const epoch = _authEpoch;
  try {
    /* 大包给足 JG_TIMEOUTS.mirror（60 秒）但必须有上限：卡死就放弃，
       本机保留上一次的好镜像，下个同步触发点再试，绝不无限期挂着 */
    const full = await apiServer('/api/sync/full', { timeoutMs: timeoutMs || JG_TIMEOUTS.mirror });
    if (_authEpoch !== epoch) return false;   // 拉取期间已退出/换身份：这份结果作废，不落库
    if (!full || !Array.isArray(full.records)) return false;
    applyFullPull(full);   // 先过变空保险（v2.0.18）：异常变空时只合并、不剪枝
    updateSyncUI();
    return true;
  } catch (e) {
    if (e && e.auth) throw e;   // 令牌失效要让上层走退出/被顶流程，不能装作没事
    return false;
  } finally { _pullingMirror = false; }
}

/* 月份筛选回到本月：退出登录 / 断网切镜像时，各月份页面的默认落点必须是本月，
   不能停留在用户上次翻到的旧月份（截图里的「2025 年 2 月」就是这么来的） */
function resetMonthFilters() {
  try { recFilter.month = monthStr(); } catch (e) {}
  try {
    attSel.month = monthStr();
    attSel.start = monthStr() + '-01';
    attSel.end = todayStr();
  } catch (e) {}
}

/* ---------- 镜像模式进出（有令牌但网络不通时） ---------- */
let _flippingMirror = false;
async function enterMirrorMode() {
  if (state.local) return true;
  if (!state.token) return false;
  if (_flippingMirror) return true;
  _flippingMirror = true;
  try {
    state.local = true;
    state.offlineAuto = true;
    try { closeModal(); } catch (e) {}
    resetMonthFilters();
    updateOfflineBanner();
    renderNav();
    await loadBase();
    await loadSettings();
    toast('网络不通 · 已切换到本机数据，可继续记工、结算、签字，下次记工或签字时自动同步', 3400);
    if (state.page) { try { await go(state.page, true); } catch (e) {} }
    return true;
  } finally { _flippingMirror = false; }
}
async function exitMirrorMode() {
  /* 先推后拉：离线改动按既有规则推上服务器（冲突以服务器为准、汇总在案），
     再拉一份新镜像对齐，最后切回服务器模式 */
  const epoch = _authEpoch;
  let r;
  try { r = await flushLocalPushes(); }
  catch (e) { if (e && e.auth) throw e; return false; }
  if (_authEpoch !== epoch) return false;   // 推送期间已退出登录：绝不能把模式翻回服务器
  if (r && r.failed > 0 && !r.pushed) return false;   // 一条都没推上去 = 还是没网，留在镜像模式
  state.local = false;
  state.offlineAuto = false;
  try { localStorage.removeItem('jg_offline_work'); } catch (e) {}
  updateOfflineBanner();
  await pullMirror();
  if (_authEpoch !== epoch) return false;   // 拉镜像期间已退出：别再往下走（syncNow 那边会按代次收尾）
  await loadBase();
  await loadSettings();
  renderNav();
  if (state.page) { try { await go(state.page, true); } catch (e) {} }
  return true;
}

/* 把服务器数据「播种」进本地数据集：工头就在这份数据上接着记工，
   看到的就是刚才服务器上的全部内容，一条不落。每行都记下 server_id，之后本地的
   改动（改=dirty、删=墓碑、新建=client_uuid）能在重新登录时对号入座同步回去。
   v2.0.14 起播种 = 拉全量镜像（/api/sync/full，含结算单汇总）；老服务器没有这个
   接口时退回逐表播种（记录只取最近 500 条，是降级兜底）。
   v2.0.15 起退出登录不再调用它：镜像由 pullMirror 在登录期间持续保鲜，
   退出时用现成的那份即可——退出流程不许再等任何网络请求（见 logout）。 */
async function seedLocalFromServer() {
  try {
    const full = await api('/api/sync/full', { timeoutMs: JG_TIMEOUTS.mirror });
    if (full && Array.isArray(full.records)) { applyFullPull(full); return; }
  } catch (e) { /* 落到下面的逐表兜底 */ }
  const [workers, sites, teams, pieces, records, advances] = await Promise.all([
    api('/api/workers'), api('/api/sites'), api('/api/teams'), api('/api/piece-items'),
    api('/api/records'), api('/api/advances')]);
  applySeedToDb({ workers, sites, teams, pieces, records, advances });
}

function applySeedToDb({ workers, sites, teams, pieces, records, advances }) {
  const db = ldb();
  const upsert = (arr, srv, fields, seqKey) => {
    const map = {};
    for (const s of srv || []) {
      let row = arr.find(x => x.server_id === s.id);
      if (!row) { row = { id: db.seq[seqKey]++, server_id: s.id }; arr.push(row); }
      for (const f of fields) row[f] = s[f];
      map[s.id] = row.id;
    }
    return map;
  };
  const wMap = upsert(db.workers, workers, ['name', 'trade', 'team', 'team_id', 'address', 'pay_type', 'unit_price', 'phone', 'pay_info', 'active', 'username', 'created_at'], 'worker');
  const sMap = upsert(db.sites, sites, ['name', 'address', 'client', 'start_date', 'active', 'site_code'], 'site');
  const tMap = upsert(db.teams, teams, ['name', 'note'], 'team');
  const pMap = upsert(db.piece_items, pieces, ['name', 'unit', 'unit_price', 'active'], 'piece');
  /* 班组组长、工人的班组归属用服务器 id 引用，换算成本地 id */
  (teams || []).forEach(s => {
    const row = db.teams.find(x => x.server_id === s.id);
    if (row) row.leader_worker_id = s.leader_worker_id ? (wMap[s.leader_worker_id] || null) : null;
  });
  (workers || []).forEach(s => {
    const row = db.workers.find(x => x.server_id === s.id);
    if (row) row.team_id = s.team_id ? (tMap[s.team_id] || null) : null;
  });
  for (const s of records || []) {
    const wid = wMap[s.worker_id];
    if (!wid) continue;   // 工人不在名单里的记录没法安放，跳过（服务器上仍在）
    let r = db.records.find(x => x.server_id === s.id);
    if (r && r.dirty) continue;   // 本地有未同步改动：保留本地版，登录时按冲突规则处理
    if (!r) { r = { id: db.seq.record++, server_id: s.id, client_uuid: s.client_uuid || newUuid() }; db.records.push(r); }
    Object.assign(r, { worker_id: wid, site_id: s.site_id ? (sMap[s.site_id] || null) : null,
      date: s.date, pay_type: s.pay_type, quantity: s.quantity, unit_price: s.unit_price,
      overtime_hours: s.overtime_hours || 0, overtime_multiplier: s.overtime_multiplier || db.settings.overtime_multiplier,
      amount: s.amount, note: s.note || '', status: s.status, submitted_by: s.submitted_by,
      settlement_id: s.settlement_id, piece_item_id: s.piece_item_id ? (pMap[s.piece_item_id] || null) : null,
      piece_item_name: s.piece_item_name || '', created_at: s.created_at });
  }
  for (const s of advances || []) {
    const wid = wMap[s.worker_id];
    if (!wid) continue;
    let a = db.advances.find(x => x.server_id === s.id);
    if (!a) { a = { id: db.seq.advance++, server_id: s.id, client_uuid: s.client_uuid || newUuid() }; db.advances.push(a); }
    Object.assign(a, { worker_id: wid, date: s.date, amount: s.amount, note: s.note || '',
      settlement_id: s.settlement_id, deducted: s.deducted ? 1 : 0, deducted_at: s.deducted_at,
      created_at: s.created_at });
  }
  saveLdb(db);
}

/* 退出登录：先确认，然后立刻断开——不等同步、不等拉镜像、不等任何网络请求。
   退出后不是空本子——本机镜像在登录期间由 pullMirror 持续保鲜，退出后工头
   就在这份数据上照常记工（新建/改/删都行），没推完的改动留在队列里，
   重新登录时自动续传（见 doLogin 的同步汇总）。
   v2.0.15 教训：旧实现先 await syncNow() 再 await seedLocalFromServer() 才清
   身份，两步都走当时毫无超时的 api()——链路中途卡死时退出永远完不成，
   用户点退出毫无反应（实报 bug）。现在：在途请求一把掐掉、服务器注销
   发出去就不等、身份代次 +1 让在途同步的迟到结果作废，清身份立刻落地。 */
/* 清除本机数据（v2.0.14）：设置里唯一的清空入口，二次确认。
   清的是这台设备：镜像 + 本地记工本 + 缓存 + 待同步改动；服务器数据不动。
   登录身份保留（不清令牌）——清完还是当前模式，只是数据回到空状态，
   服务器模式下次同步会把镜像重新拉回来。 */
function wipeLocalData() {
  const pending = countPendingSync();
  openModal('清除本机数据', `
    <p class="small">这会把<b>这台设备</b>上的全部本机数据清掉：服务器镜像、本地记工本、页面缓存。${pending ? `<br><span class="err">还有 ${pending} 条改动没同步，清掉就永久丢失了。</span>` : ''}</p>
    <p class="small muted">服务器上的数据不受影响；重新登录 / 下次同步会再镜像一份回来。</p>
    <div class="btn-row">
      <button class="btn danger" id="wipe-yes">确认清除</button>
      <button class="btn" id="wipe-no">取消</button>
    </div>`);
  $('#wipe-no').onclick = () => closeModal();
  $('#wipe-yes').onclick = async () => {
    closeModal();
    try {
      localStorage.removeItem(LDB_KEY);
      const kill = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.indexOf('jg_cache_') === 0 || k === 'jg_outbox' || k === 'jg_last_sync')) kill.push(k);
      }
      kill.forEach(k => localStorage.removeItem(k));
    } catch (e) {}
    state.lastSync = 0;
    _mirrorMeta = null;
    _guardFlag = undefined;   // 本地库已换新：变空保险缓存作废，下次按新库重读（新库里是 null）
    ldb();   // 立刻重建一个空库，后续读写不至于拿到 undefined
    state.workers = []; state.sites = []; state.teams = []; state.pieceItems = [];
    toast('本机数据已清除', 3000);
    await loadBase();
    go('settings');
  };
}

function logout() {
  openModal('退出登录', `
    <p>退出后可以继续记工，数据先存本机，重新登录会自动同步到服务器。</p>
    <p class="muted small">服务器上的数据不会丢；本机留着登录期间同步下来的完整数据，退出后看到、改到的就是这份；还没同步完的改动留在本机，下次登录自动续传。</p>
    <div class="toolbar" style="margin-top:14px">
      <button class="btn danger" id="lo-yes">退出登录</button>
      <span class="sp"></span>
      <button class="btn" id="lo-no">取消</button>
    </div>`);
  $('#lo-no').onclick = () => closeModal();
  $('#lo-yes').onclick = () => {
    closeModal();
    const t = state.token;
    /* 无条件、即时退出：掐掉全部在途请求（卡死的 sync/full 就在这里了结），
       清掉「同步中」状态；服务器注销请求发出去就不等结果
       （它自带 4 秒超时，成败都不影响本机退出）；clearIdentity 内部代次 +1，
       在途同步/拉镜像就算之后回来也会被代次校验挡下，不会复活身份。 */
    abortAllRequests();
    state.syncing = false;
    if (t) {
      try {
        const p = serverFetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + t }, body: '{}' }, 4000);
        if (p && p.catch) p.catch(() => {});
      } catch (e) {}
    }
    clearIdentity();
    state.local = true;
    state.offlineAuto = false;
    resetMonthFilters();   // 退出后各月份页面默认落在本月，不停留在旧月份
    try { localStorage.setItem('jg_offline_work', '1'); } catch (e) {}
    updateSyncUI();
    toast('已退出登录 · 现在记的先存在本机，登录后自动同步', 3200);
    enterApp();
  };
}
function onAuthLost() {
  if (state.local) return;
  clearIdentity();
  state.local = true;
  state.offlineAuto = false;
  resetMonthFilters();
  toast('登录已过期，已切回本地模式（在「设置」里可重新登录）', 3200);
  enterApp();
}
/* （v2.1.1 起）服务器支持多设备共存，不再有「被顶下线」：旧版的 SESSION_REPLACED
   专属处理已整体移除，任何 401 都走上面的 onAuthLost（普通登录失效）。 */
$('#logout-btn').addEventListener('click', () => { if (sigGateRefuseNav()) return; logout(); });
$('#btn-profile').addEventListener('click', () => go('settings'));
const _obLogin = $('#offline-login');
if (_obLogin) _obLogin.addEventListener('click', () => go('settings'));

/* 登录后若有未上传的本地记录，弹一次一键上传 */
function maybeOfferUpload() {
  const n = countUnsyncedLocal();
  if (!n) return;
  openModal('上传本地记录', `
    <p>这台设备上有 <b>${n} 条</b> 本地记录还没同步到服务器。</p>
    <p class="muted small">${state.role === 'admin'
      ? '上传后会成为正式记录（已通过）；本地没有的工人、工地、计件项目会先在服务器上建好，同名的直接复用。'
      : '上传后会直接成为正式记录（已通过）。'}</p>
    <button class="btn primary big" id="up-now">立即上传</button>
    <button class="btn ghost big" id="up-later" style="margin-top:8px">以后再说</button>
    <p class="muted small">以后也可以在「设置 → 服务器连接」里随时上传；重复上传不会产生重复记录。</p>`);
  $('#up-now').onclick = async () => {
    try {
      const r = await pushLocalRecords();
      closeModal();
      toast(r.failed ? `已上传 ${r.pushed} 条，${r.failed} 条失败（多半是网络问题，稍后再试）` : `已上传 ${r.pushed} 条本地记录`, 3200);
      if (state.page === 'settings') go('settings');
    } catch (e) { toast(e.message); }
  };
  $('#up-later').onclick = closeModal;
}

/* 自助注册（系统配置开启后，设置页登录区才显示入口） */
function openRegister() {
  openModal('工人自助注册', `
    <label>姓名（真实姓名）<input id="rg-name" placeholder="如：王小明"></label>
    <label>登录账号<input id="rg-user" placeholder="以后登录用，如 wang"></label>
    <label>登录密码（至少 6 位）<input id="rg-pass" type="password"></label>
    <label>手机号（可选）<input id="rg-phone"></label>
    <p class="muted small">注册后账号先是停用状态，工头在「用户管理」里启用后才能登录。</p>
    <button class="btn primary big" id="rg-save">提交注册</button>`);
  $('#rg-save').onclick = async () => {
    try {
      const resp = await serverFetch('/api/register', { method: 'POST', body: JSON.stringify({ name: $('#rg-name').value.trim(), username: $('#rg-user').value.trim(), password: $('#rg-pass').value, phone: $('#rg-phone').value.trim() }) });
      const j = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(j.detail || '注册失败');
      closeModal(); toast(j.msg || '注册成功，等工头启用', 3200);
    } catch (err) { toast(err.message); }
  };
}

/* ---------- 安装到桌面（PWA） ---------- */
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; });
function isStandalone() {
  return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
}
function installHelpHTML() {
  if (isStandalone()) return '<p class="small">✅ 已经装到手机桌面了，从桌面「记工」图标打开就是全屏客户端。</p>';
  const ua = navigator.userAgent || '';
  let steps;
  if (/iphone|ipad|ipod/i.test(ua)) steps = '用 <b>Safari</b> 打开本页 → 点底部中间的<b>分享</b>按钮（方框带向上箭头）→ 选<b>「添加到主屏幕」</b> → 回到桌面点「记工」图标打开。';
  else if (/android/i.test(ua)) steps = '用 <b>Chrome</b> 打开本页 → 点右上角 <b>⋮</b> 菜单 → 选<b>「安装应用」</b>（或「添加到主屏幕」）→ 回到桌面点「记工」图标打开。';
  else steps = '在电脑 Chrome / Edge 里打开本页，点地址栏右侧的<b>安装图标</b>，就能装成桌面应用。';
  return `${deferredInstall ? '<button class="btn primary" id="btn-install">一键安装到桌面</button>' : ''}
    <p class="small" style="margin-top:8px">${steps}</p>
    <p class="muted small">装好后和普通 App 一样全屏打开；没网时能看已同步的数据，报工会先存手机、联网自动同步。</p>`;
}

/* 公开配置：是否开放自助注册（品牌名走 loadSettings） */
async function loadPublicConfig() {
  const ab = abortAfter(5000);
  try {
    const c = await fetch(apiBase() + '/api/config', { signal: ab.signal }).then(r => r.json());
    window._allowRegister = !!c.allow_register;
  } catch (e) { /* 离线时忽略 */ }
  finally { ab.done(); }
}

/* ---------- 弹窗 ---------- */
/* modalLock：为 true 时用户手势（✕ / 点遮罩）关不掉弹窗，只能由代码 closeModal 关。
   现金结账录像提醒用它：必须看满 3 秒、亲手点「知道了」才关（用户原话：「提示不要自动退出」）。 */
let modalLock = false;
function openModal(title, html) {
  $('#modal-title').textContent = title; $('#modal-body').innerHTML = html;
  $('#modal-mask').classList.remove('hidden');
}
function closeModal() { $('#modal-mask').classList.add('hidden'); }
$('#modal-close').addEventListener('click', () => { if (!modalLock) closeModal(); });

/* ---------- 重复记工确认（v2.0.17） ----------
   同一工人 + 同一天 + 同一工地 + 同一种计薪方式已经有一条记工时，保存先被
   拦下来（服务器 409 DUP_RECORD / 本地镜像自查），把已有那条摆出来问一句：
   点「再记一条」才带 force_dup 重提落库；点「取消」什么都不存。
   一天两趟活是正当场景，所以只确认、不硬拦。 */
function dupListFromErr(e) {
  if (!e) return null;
  if (Array.isArray(e.dupList) && e.dupList.length) return e.dupList;      // 本地镜像自查
  const d = e.detailObj;                                                    // 服务器 409
  if (d && d.code === 'DUP_RECORD') return (d.duplicates && d.duplicates.length) ? d.duplicates : (d.existing ? [d.existing] : null);
  return null;
}
function confirmDupModal(dups) {
  return new Promise(resolve => {
    const lines = dups.map(d => `<p style="margin:6px 0"><b>${esc(d.worker_name || '')}</b> 在 ${esc(d.date || '')} 的 <b>${esc(d.site_name || '未指定工地')}</b> 已有一条记工（${esc(d.pay_type || '')} ${money(d.amount)}），还要再记一条吗？</p>`).join('');
    openModal('可能重复记工', `
      ${lines}
      <p class="muted small">同一天、同一个工地、同一种计薪方式已经记过一次了，多半是重复记的。确实是两趟活，再记一条没问题。</p>
      <div style="display:flex;gap:10px;margin-top:12px">
        <button class="btn" id="dup-no" style="flex:1">取消</button>
        <button class="btn primary" id="dup-yes" style="flex:1">再记一条</button>
      </div>`);
    $('#dup-no').onclick = () => { closeModal(); resolve(false); };
    $('#dup-yes').onclick = () => { closeModal(); resolve(true); };
  });
}

/* 应用内确认框（v2.0.19）：全 App 的删除/恢复确认统一走这里，不再用系统原生弹窗——
   平板 WebView 的原生框带着「网址为 file:// 的网页显示」字样，又粗又怪（用户实报）。
   样式与重复记工确认框同款（毛玻璃弹窗 + 一行后果说明 + 取消 / 红色确认键），
   返回 Promise<boolean>：点确认 → true；点取消、✕、遮罩关掉 → false（看门狗轮询
   遮罩是否被关，✕/遮罩走的是全局 closeModal、没有回调，靠它兜底判取消）。 */
function confirmAction({ title, body, okText = '确认删除', danger = true }) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => {
      if (done) return;
      done = true;
      clearInterval(watch);
      closeModal();
      resolve(v);
    };
    openModal(title, `
      <p style="line-height:1.65">${body}</p>
      <div style="display:flex;gap:10px;margin-top:14px">
        <button class="btn" id="cf-no" style="flex:1">取消</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" id="cf-yes" style="flex:1">${okText}</button>
      </div>`);
    const watch = setInterval(() => {
      const mask = $('#modal-mask');
      if (mask && mask.classList.contains('hidden')) { done = true; clearInterval(watch); resolve(false); }
    }, 250);
    $('#cf-no').onclick = () => finish(false);
    $('#cf-yes').onclick = () => finish(true);
  });
}
$('#modal-mask').addEventListener('click', e => { if (e.target.id === 'modal-mask' && !modalLock) closeModal(); });

/* ---------- 图标（自绘 SVG 线条图标：24 网格、1.8 描边、圆头圆角、currentColor） ---------- */
const ICON_PATHS = {
  dashboard: '<path d="M4 11.5 12 4l8 7.5"/><path d="M6 9.8V20h12V9.8"/><path d="M10 20v-5h4v5"/>',
  records: '<rect x="5.5" y="3.5" width="13" height="17" rx="2"/><path d="M9 8.5h6M9 12h6M9 15.5h3.5"/>',
  advances: '<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10.2h18"/><circle cx="16.6" cy="14.8" r="1.15" fill="currentColor" stroke="none"/>',
  workers: '<circle cx="9" cy="8" r="3.4"/><path d="M3.5 19.5c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><path d="M15.6 5.1a3.4 3.4 0 0 1-.1 5.9M17.9 14.9c1.5.9 2.4 2.4 2.7 4.6"/>',
  attendance: '<rect x="4" y="5" width="16" height="15.5" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/><path d="m9.2 15.6 2 2 3.8-4"/>',
  more: '<rect x="4" y="4" width="7" height="7" rx="1.8"/><rect x="13" y="4" width="7" height="7" rx="1.8"/><rect x="4" y="13" width="7" height="7" rx="1.8"/><rect x="13" y="13" width="7" height="7" rx="1.8"/>',
  review: '<circle cx="12" cy="12" r="8.5"/><path d="m8.4 12.4 2.5 2.5 4.8-5.2"/>',
  batch: '<path d="m12 3.5 9 4.8-9 4.8-9-4.8z"/><path d="m3.6 13.2 8.4 4.5 8.4-4.5"/>',
  settlements: '<path d="M6 3.5h12V21l-2-1.4L14 21l-2-1.4L10 21l-2-1.4L6 21z"/><path d="M9 8h6M9 12h6"/>',
  settleStatus: '<path d="M6 3.5h12V21l-2-1.4L14 21l-2-1.4L10 21l-2-1.4L6 21z"/><path d="M9 8h6M9 12h6"/><path d="M9.5 16.2l1.8 1.8 3.4-3.6"/>',
  stats: '<path d="M4 4v15.5h16"/><path d="M8.5 16v-4.5M12.5 16V8M16.5 16v-7"/>',
  sites: '<path d="M5 21V5.5A1.5 1.5 0 0 1 6.5 4h7A1.5 1.5 0 0 1 15 5.5V21"/><path d="M15 10h3.5A1.5 1.5 0 0 1 20 11.5V21"/><path d="M3 21h18"/><path d="M8.5 8h3M8.5 12h3M8.5 16h3"/>',
  pieces: '<path d="M12 3.5 20 7.8v8.4L12 20.5 4 16.2V7.8z"/><path d="M4 7.8 12 12l8-4.2M12 12v8.5"/>',
  teams: '<circle cx="8" cy="9" r="3"/><path d="M2.8 19c.5-2.8 2.5-4.4 5.2-4.4s4.7 1.6 5.2 4.4"/><circle cx="17" cy="10" r="2.4"/><path d="M16.6 14.7c2.2.3 3.7 1.8 4.1 4.3"/>',
  users: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="11" r="2"/><path d="M5.8 16.6c.4-1.7 1.4-2.5 2.7-2.5s2.3.8 2.7 2.5M14.5 9.5H18M14.5 13.5H18"/>',
  backup: '<rect x="3.5" y="4.5" width="17" height="4" rx="1"/><path d="M5 8.5V19a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V8.5"/><path d="M10 12.8h4"/>',
  sysconfig: '<path d="M4 6.5h9M17.5 6.5H20"/><circle cx="15.2" cy="6.5" r="2.2"/><path d="M4 12h3M11.5 12H20"/><circle cx="9.2" cy="12" r="2.2"/><path d="M4 17.5h11M19.5 17.5H20"/><circle cx="17.2" cy="17.5" r="2.2"/>',
  auditlog: '<path d="M8.5 6H20M8.5 12H20M8.5 18H20"/><circle cx="4.6" cy="6" r="1.05" fill="currentColor" stroke="none"/><circle cx="4.6" cy="12" r="1.05" fill="currentColor" stroke="none"/><circle cx="4.6" cy="18" r="1.05" fill="currentColor" stroke="none"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1"/>',
  submit: '<path d="M4 20l1-4L16.5 4.5a2.12 2.12 0 0 1 3 3L8 19z"/><path d="M14.5 6.5l3 3"/>',
  signatures: '<path d="M4 20l1-4L16.5 4.5a2.12 2.12 0 0 1 3 3L8 19z"/><path d="M14.5 6.5l3 3"/>',
  myrecords: '<rect x="5.5" y="3.5" width="13" height="17" rx="2"/><path d="M9 9h6M9 13h6M9 17h4"/>',
  myadvances: '<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10.2h18"/><circle cx="16.6" cy="14.8" r="1.15" fill="currentColor" stroke="none"/>',
  myattendance: '<rect x="4" y="5" width="16" height="15.5" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/><path d="m9.2 15.6 2 2 3.8-4"/>',
  mysettlements: '<path d="M6 3.5h12V21l-2-1.4L14 21l-2-1.4L10 21l-2-1.4L6 21z"/><path d="M9 8h6M9 12h6"/>',
  sync: '<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 3.5V8h-4.5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  download: '<path d="M12 4v10.5M7.2 10.8 12 15.5l4.8-4.7"/><path d="M4.5 20h15"/>',
  upload: '<path d="M12 14.5V4M7.2 8.2 12 3.5l4.8 4.7"/><path d="M4.5 20h15"/>',
  cloud: '<path d="M7 18.5h9.3a4.2 4.2 0 0 0 .9-8.3A5.6 5.6 0 0 0 6.4 11.6 3.6 3.6 0 0 0 7 18.5z"/>',
  logout: '<path d="M14 4H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7"/><path d="M10 12h10.5M17 8.5 20.5 12 17 15.5"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/><circle cx="12" cy="15.3" r="1.1" fill="currentColor" stroke="none"/>',
  user: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-3.8 3.5-5.8 7-5.8s6.2 2 7 5.8"/>',
};
function icon(name, size) {
  const s = size || 22;
  return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
}

/* ---------- 导航 ----------
   桌面侧栏：完整列表（顺序与底部栏逻辑一致）。
   移动底部栏：前 5 个主入口 + 「个人中心」，其余功能进个人中心页（列表式）。
   审核页已下线（v2.0.8）：工人自助报工早在 v2.0.3 就关了，待审核队列没有来源，
   页面从导航删除；服务端审核接口保留但无入口。 */
const ADMIN_NAV = [
  ['dashboard', '工作台'], ['records', '记工'], ['advances', '借支'], ['workers', '工人'], ['attendance', '考勤表'],
  ['batch', '批量报工'], ['settlements', '结算'], ['settleStatus', '结算情况'], ['stats', '统计'],
  ['sites', '工地'], ['pieces', '计件项目'], ['teams', '班组'],
  ['users', '用户管理'], ['backup', '备份恢复'], ['sysconfig', '系统配置'], ['auditlog', '操作日志'], ['settings', '设置'],
];
const WORKER_NAV = [
  ['myrecords', '我的记录'], ['myadvances', '我的借支'], ['myattendance', '我的考勤'], ['mysettlements', '我的结算'],
  ['signatures', '待签字'],
  ['settings', '设置'],
];
const LOCAL_NAV = [
  ['dashboard', '工作台'], ['records', '记工'], ['advances', '借支'], ['workers', '工人'], ['attendance', '考勤表'],
  ['batch', '批量报工'], ['stats', '统计'],
  ['sites', '工地'], ['pieces', '计件项目'], ['teams', '班组'], ['settings', '设置'],
];
/* 本地模式下需要服务器的入口（放进个人中心，带锁提示）。
   v2.0.16 起结算/结算情况已本地化（本地生成、签字、发放，云端只存数据），不在此列。 */
const LOCAL_LOCKED = [['users', '用户管理'], ['backup', '备份恢复'], ['auditlog', '操作日志']];
const TAB_MAIN = {
  admin: ['dashboard', 'records', 'advances', 'workers', 'attendance'],
  worker: ['myrecords', 'myattendance', 'myadvances'],
  local: ['dashboard', 'records', 'advances', 'workers', 'attendance'],
};
const PAGE_LABELS = {};
[...ADMIN_NAV, ...WORKER_NAV, ...LOCAL_NAV, ...LOCAL_LOCKED].forEach(([k, l]) => { PAGE_LABELS[k] = l; });
PAGE_LABELS.me = '个人中心';
PAGE_LABELS.profile = '个人资料';

/* 镜像模式（offlineAuto）身份没变，导航按角色走；纯本地模式才是本地记工本导航 */
function navItems() { return state.local && !state.offlineAuto ? LOCAL_NAV : (state.role === 'admin' ? ADMIN_NAV : WORKER_NAV); }
function tabKeys() { return state.local && !state.offlineAuto ? TAB_MAIN.local : (TAB_MAIN[state.role] || []); }
function renderNav() {
  const items = navItems();
  $('#nav').innerHTML = items.map(([k, label]) =>
    `<button data-page="${k}" class="${state.page === k ? 'active' : ''}"><span class="nav-ic">${icon(k, 20)}</span>${label}${k === 'signatures' && state.signPending ? `<span class="badge-dot">${state.signPending}</span>` : ''}</button>`).join('');
  $$('#nav button').forEach(b => b.onclick = () => go(b.dataset.page));
  const byKey = {}; items.forEach(([k, l]) => { byKey[k] = l; });
  const tabs = tabKeys().filter(k => byKey[k]);
  const tabDefs = [...tabs.map(k => [k, byKey[k]]), ['me', '个人中心']];
  $('#tabbar').innerHTML = tabDefs.map(([k, label]) =>
    `<button data-page="${k}" class="${state.page === k ? 'active' : ''}"><span class="ic">${icon(k === 'me' ? 'user' : k, 23)}</span>${label}</button>`).join('');
  $$('#tabbar button').forEach(b => b.onclick = () => go(b.dataset.page));
  $('#logout-btn').style.display = state.local && !state.offlineAuto ? 'none' : '';
  /* 界面主显示名：工人优先显示档案里的真实姓名（工头备注他叫什么就显示什么），
     显示名只是可选昵称；工头没有工人档案，用显示名/账号名。 */
  const primaryName = state.role === 'worker'
    ? (state.workerName || state.displayName || state.username)
    : (state.displayName || state.username);
  $('#user-info').textContent = state.local && !state.offlineAuto
    ? '本地模式 · 未登录'
    : `${primaryName}（${state.role === 'admin' ? '工头' : '工人'}）${state.offlineAuto ? ' · 离线' : ''}`;
  const tn = $('#top-name');
  if (tn) tn.textContent = state.local && !state.offlineAuto ? '' : primaryName;
  updateOfflineBanner();
}
/* 渲染代数：每次导航 +1。多段渲染的页面（考勤/结算等先出壳、数据回来再填子元素）
   靠它认出「我这一趟已经过时」——用户中途切走后，迟到的回填一律不许再碰页面。
   v2.0.15 实报 bug 就是它：考勤的慢响应在用户切到个人中心后才回来，往已不存在的
   #att-body 写 innerHTML 抛错，错误又被过期那趟 go() 的 catch 写进 #content，
   把好好的个人中心整页冲掉（顶部横幅 Cannot set properties of null）。 */
let _viewGen = 0;

async function go(page, quiet) {
  if (sigGateRefuseNav()) return;   // 结账拦截中：任何页面跳转都不放行，签完字才解锁
  docViewOpen = false;               // 任何真正的页面跳转都意味着单据页已离开
  const fn = VIEWS[page];
  if (!fn) {
    /* 已下线的页面（如工人自助报工 submit）：不报错，直接回角色首页 */
    const home = state.local || state.role === 'admin' ? 'dashboard' : 'myrecords';
    if (page !== home) return go(home);
    return;
  }
  const gen = ++_viewGen;
  state.page = page;
  closeSignaturePad();          // 签字板开着时切页：收起并恢复屏幕方向，别把横屏留在别的页面
  sigPopPresenting = false;     // 导航离开 = 队列单子已不在展示中
  $('#page-title').textContent = PAGE_LABELS[page] || '';
  renderNav();
  $('#content').innerHTML = '<p class="muted">加载中…</p>';
  try { await fn(); } catch (e) {
    /* 只有「当前这一页自己渲染失败」才把错误写上屏；过期页面的迟到错误直接丢弃，
       绝不许冲掉用户已经打开的新页面 */
    if (gen === _viewGen) $('#content').innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
  /* v2.1.0 入场动效：只有真导航才播（同步引起的原地重渲染都传 quiet —— 不闪烁、
     不动滚动位置）；纯 transform/opacity，系统开了「减少动态效果」时 CSS 里自动关掉 */
  if (gen === _viewGen && !quiet) {
    try { const c = $('#content'); c.classList.remove('view-in'); void c.offsetWidth; c.classList.add('view-in'); } catch (e) {}
  }
  setTimeout(() => { try { presentNextSig(); } catch (e) {} }, 600);   // 待签队列还有单子且当前没遮挡：接着弹
}

async function refreshPending() {
  if (state.local || state.role !== 'admin') return;
  try { const d = await api('/api/admin/dashboard'); state.pendingCount = d.pending_review; } catch (e) {}
}
/* 工人待签字数量（预支单/结账证明等工人签字的）：导航「待签字」入口的角标用 */
async function refreshSignPending() {
  if (state.role !== 'worker') { state.signPending = 0; return; }
  /* 走 api() 路由：服务器模式问服务器，镜像模式数本机镜像——离线角标也是真数 */
  try { const d = await api('/api/my/pending-signatures'); state.signPending = d.count || 0; } catch (e) {}
}

/* ---------- 通用小组件 ---------- */
function statusTag(s) {
  return { '待审核': '<span class="tag pend">待审核</span>', '已通过': '<span class="tag ok">已通过</span>',
           '已驳回': '<span class="tag bad">已驳回</span>', '已结算': '<span class="tag done">已结算</span>' }[s] || s;
}
function workerOptions(sel, includeEmpty) {
  return (includeEmpty ? '<option value="">全部工人</option>' : '') +
    state.workers.filter(w => w.active).map(w => `<option value="${w.id}" ${+sel === w.id ? 'selected' : ''}>${esc(w.name)}${w.trade ? '（' + esc(w.trade) + '）' : ''}</option>`).join('');
}
function siteOptions(sel, includeEmpty) {
  return `<option value="">${includeEmpty ? '全部工地' : '未指定'}</option>` +
    state.sites.filter(s => s.active).map(s => `<option value="${s.id}" ${+sel === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
}
async function loadBase() {
  try {
    const [w, s, t, p] = await Promise.all([api('/api/workers'), api('/api/sites'), api('/api/teams'), api('/api/piece-items')]);
    state.workers = w; state.sites = s; state.teams = t; state.pieceItems = p;
    cacheSet('workers', w); cacheSet('sites', s); cacheSet('teams', t); cacheSet('pieces', p);
  } catch (e) {
    state.workers = cacheGet('workers') || []; state.sites = cacheGet('sites') || [];
    state.teams = cacheGet('teams') || []; state.pieceItems = cacheGet('pieces') || [];
  }
}
async function loadSettings() {
  try { state.settings = await api('/api/settings'); cacheSet('settings', state.settings); }
  catch (e) { state.settings = state.settings || cacheGet('settings'); }
  applyBrand();
}
function paySegHTML(cur) {
  return `<div class="seg" id="f-payseg">${PAY_TYPES.map(t => `<button type="button" data-t="${t}" class="${t === cur ? 'on' : ''}">${t}</button>`).join('')}</div>`;
}
function pieceOptions(sel) {
  const items = state.pieceItems.filter(p => p.active || p.id === +sel);
  return '<option value="">选择计件项目（可选）</option>' +
    items.map(p => `<option value="${p.id}" ${+sel === p.id ? 'selected' : ''}>${esc(p.name)}（${esc(p.unit)} · ${p.unit_price} 元/${esc(p.unit)}）</option>`).join('');
}
function pieceNameOf(r) { return r.piece_item_name ? '·' + esc(r.piece_item_name) : ''; }
function teamOptions(sel, emptyLabel) {
  return `<option value="">${emptyLabel || '无班组'}</option>` +
    state.teams.map(t => `<option value="${t.id}" ${+sel === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
}
function bindPaySeg(onChange) {
  $$('#f-payseg button').forEach(b => b.onclick = () => {
    $$('#f-payseg button').forEach(x => x.classList.remove('on')); b.classList.add('on'); onChange(b.dataset.t);
  });
}
function computePreview(payType, qty, price) {
  return Math.round((qty || 0) * (price || 0) * 100) / 100;
}


/* ================= 工头端 ================= */
const VIEWS = {};

/* ---- 工作台 ---- */
VIEWS.dashboard = async () => {
  /* 渐进渲染（v2.0.10）：有上次缓存先把它画出来，新鲜数据回来再重画，
     不再整页停在「加载中…」等请求（隧道链路慢时最明显） */
  const renderDash = d => {
  state.pendingCount = d.pending_review; renderNav();
  /* v2.0.9：老缓存里没有新字段，一律兜底，别让 undefined 上屏。
     pending_signatures 在本地模式由本地层按镜像签字状态算（v2.0.14 起是真数）。 */
  const paid = d.month_paid || 0;
  const unpaid = (d.month_unpaid === undefined || d.month_unpaid === null)
    ? Math.round(((d.month_payable || 0) - paid) * 100) / 100 : d.month_unpaid;
  const signN = d.pending_signatures;   // null = 本地模式（服务器功能）
  const signSettleN = d.pending_sign_settlements || 0;
  const signAdvN = d.pending_sign_advances || 0;
  const todayWorkers = d.today_workers || 0, todayRecAmt = d.today_records_amount || 0, todayAdv = d.today_advances || 0;
  /* v2.0.19 按用户要求：六张统计卡合并成一个面板，格子做成按钮样式点一下就跳，
     id 与去向（下面的 onclick 绑定）跟 v2.0.9 一模一样，只是换了容器。 */
  const cell = (id, inner) => `<button type="button" class="stat-cell" id="${id}">${inner}<span class="chev">›</span></button>`;
  $('#content').innerHTML = `
    <div class="card hero"><div class="k">晚上好，工头 · ${esc(d.month)} 记工月报</div>
      <div class="v">${money(d.month_payable)}</div><div class="k">本月应付工资 · ${d.month_records} 条记工</div>
      <div class="hero-split"><span>本月已发 <b>${money(paid)}</b></span><span class="hs-dot">·</span><span>本月未结 <b>${money(unpaid)}</b></span></div></div>
    <div class="today-strip" id="d-today"><span class="t-k">今日</span><span>上工 <b>${todayWorkers} 人</b></span><span class="t-dot">·</span><span>记工 <b>${calMoney(todayRecAmt)}</b></span><span class="t-dot">·</span><span>借支 <b>${calMoney(todayAdv)}</b></span><span class="chev">›</span></div>
    <div class="stat-panel">
      ${cell('d-c-sign', `<div class="k">待工人签字</div><div class="v orange">${signN || 0} 份</div><div class="k">${signN ? `结账证明 ${signSettleN} · 预支单 ${signAdvN}` : '暂无待签单据'}</div>`)}
      ${cell('d-c-unsettled', `<div class="k">待结算工资</div><div class="v">${money(d.pending_settlement_amount)}</div><div class="k">${d.pending_settlement_workers} 名工人未结算</div>`)}
      ${cell('d-c-adv', `<div class="k">本月借支</div><div class="v">${money(d.month_advances)}</div>`)}
      ${cell('d-c-unpaid', `<div class="k">待发放结算单</div><div class="v">${d.unpaid_settlements} 张</div>`)}
      ${cell('d-c-workers', `<div class="k">在册工人</div><div class="v">${d.worker_count} 人</div>`)}
      ${cell('d-c-sites', `<div class="k">在建工地</div><div class="v">${d.site_count} 个</div>`)}
    </div>
    <div class="qa-bar">
      <button class="qa-tile qa-primary" id="q-record"><span class="qa-ic">${icon('plus', 26)}</span><span class="qa-label">记工</span></button>
      <button class="qa-tile" id="q-batch"><span class="qa-ic tint-blue">${icon('batch', 26)}</span><span class="qa-label">批量报工</span></button>
      <button class="qa-tile" id="q-advance"><span class="qa-ic tint-amber">${icon('advances', 26)}</span><span class="qa-label">记借支</span></button>
      ${!state.local && signN ? `<button class="qa-tile" id="q-sign"><span class="qa-ic tint-red">${icon('signatures', 26)}<span class="qa-badge">${signN}</span></span><span class="qa-label">待签字</span></button>` : ''}
      <button class="qa-tile" id="q-settle-status"><span class="qa-ic tint-green">${icon('settleStatus', 26)}</span><span class="qa-label">结算情况</span></button>
    </div>`;
  /* 还留在 LOCAL_LOCKED 里的页面（用户管理/备份/操作日志）在纯本地模式提示先登录；
     结算/结算情况 v2.0.16 起已本地化，任何模式都照常进 */
  const lockedGo = (page, label) => {
    if (state.local && !state.offlineAuto && LOCAL_LOCKED.some(([k]) => k === page)) { toast(`${label}需要连接服务器，在「设置」里登录后可用`, 2600); go('settings'); return; }
    go(page);
  };
  /* 待签字去向：有待签结账证明先去结算页（历史里有「工人签字」钮），只有预支单待签才去借支页。
     本地模式下单据照样能开、能当面签（签字落本机，同步时上传） */
  const goSign = () => {
    go(signSettleN > 0 || !signAdvN ? 'settlements' : 'advances');
  };
  $('#d-c-sign').onclick = goSign;
  $('#d-c-unsettled').onclick = () => lockedGo('settleStatus', '结算情况');
  $('#d-c-adv').onclick = () => go('advances');
  $('#d-c-unpaid').onclick = () => lockedGo('settlements', '结算单');
  $('#d-c-workers').onclick = () => go('workers');
  $('#d-c-sites').onclick = () => go('sites');
  $('#d-today').onclick = () => { recFilter.month = monthStr(); go('records'); };
  $('#q-record').onclick = () => recordForm();
  $('#q-batch').onclick = () => go('batch');
  $('#q-advance').onclick = () => advanceForm();
  if ($('#q-sign')) $('#q-sign').onclick = goSign;
  $('#q-settle-status').onclick = () => lockedGo('settleStatus', '结算情况');
  };
  const cached = cacheGet('dashboard');
  if (cached && state.page === 'dashboard') renderDash(cached);
  let d;
  try { d = await api('/api/admin/dashboard'); cacheSet('dashboard', d); }
  catch (e) {
    if (cached) { toast('离线：显示上次同步的工作台'); return; }
    throw e;
  }
  if (state.page === 'dashboard') renderDash(d);
};

/* ---- 记工列表 ---- */
/* v2.0.19 按用户要求简化筛选：只留「全部工人」一个下拉（点开选人），
   工地/状态筛选已撤下——列表口径回到全部工地、全部状态，只按月份 + 工人过滤。 */
let recFilter = { month: monthStr(), worker_id: '' };
VIEWS.records = async () => {
  /* 渐进渲染（v2.0.10）：工具条先上屏，合计与列表等数据回来再填，不整页等请求 */
  $('#content').innerHTML = `
    <div class="toolbar">
      ${monthPickerHTML('rec-month', recFilter.month)}
      <select id="f-w">${workerOptions(recFilter.worker_id, true)}</select>
      <span class="sp"></span>
      ${state.local ? '' : `<a class="btn" href="/api/admin/records/export?month=${recFilter.month}" onclick="return dlExport(this)">导出</a>`}
      <button class="btn primary" id="btn-add">＋ 记工</button>
    </div>
    <div class="card hero">
      <div class="k">本月合计（不含已驳回）</div>
      <div class="v" id="rec-total">加载中…</div>
      <div class="rec-chips" id="rec-chips"></div>
    </div>
    <div id="rec-list"><p class="muted">加载中…</p></div>`;
  const reload = () => go('records');
  /* v2.0.19 按用户要求：月份步进的 ‹ › 按钮全 App 撤掉，只留年月下拉选月份 */
  monthPickerBind('rec-month', v => { recFilter.month = v; reload(); });
  $('#f-w').onchange = e => { recFilter.worker_id = e.target.value; reload(); };
  $('#btn-add').onclick = () => recordForm();
  const renderRecords = list => {
    const total = list.filter(r => r.status !== '已驳回').reduce((a, r) => a + r.amount, 0);
    const settledAmt = list.filter(r => r.status === '已结算').reduce((a, r) => a + r.amount, 0);
    /* 按天分组（新的一天在前）：一天一张卡，卡头 = 日期星期 + 上工人数 + 当天合计（口径同本月合计：不含已驳回），
       卡里一人一行，不再用宽表格——手机上不用横着拖。 */
    const byDate = {};
    list.forEach(r => { (byDate[r.date] = byDate[r.date] || []).push(r); });
    const dayCards = Object.keys(byDate).sort().reverse().map(d => {
      const recs = byDate[d];
      const dp = d.split('-');
      const wk = '日一二三四五六'[new Date(+dp[0], +dp[1] - 1, +dp[2]).getDay()];
      const dTotal = recs.filter(r => r.status !== '已驳回').reduce((a, r) => a + r.amount, 0);
      const people = new Set(recs.map(r => r.worker_id)).size;
      return `<div class="card day-card">
        <div class="day-head"><span class="d-title">${+dp[1]}月${+dp[2]}日 · 星期${wk}</span><span class="d-meta">${people} 人上工</span><span class="d-total money">${money(dTotal)}</span></div>
        ${recs.map(r => `<div class="rec-row">
          <div class="rec-l1"><b>${esc(r.worker_name)}</b><span class="rec-site">${esc(r.site_name || '未指定工地')}</span><span class="sp"></span><span class="rec-amt money">${money(r.amount)}</span></div>
          <div class="rec-l2"><span class="rec-sub">${r.pay_type}${pieceNameOf(r)} ${fmtQty(r.quantity)}×${fmtQty(r.unit_price)}</span><span class="sp"></span>${r.dup_conflict ? `<span class="tag bad">同步冲突：${esc(r.dup_conflict)}</span>` : ''}${statusTag(r.status)}${r.status !== '已结算'
            ? `<span class="row-actions"><button class="btn sm" data-edit="${r.id}">改</button><button class="btn sm danger" data-del="${r.id}">删</button></span>`
            : '<span class="muted small">已锁定</span>'}</div>
        </div>`).join('')}
      </div>`;
    }).join('');
    const tEl = $('#rec-total'); if (!tEl) return;   // 已切走页面就不回填
    tEl.textContent = money(total);
    $('#rec-chips').innerHTML = `
        <span class="rchip">共 ${list.length} 条</span>
        <span class="rchip">已结算 ${money(settledAmt)}</span>`;
    $('#rec-list').innerHTML = dayCards || '<div class="card muted">暂无记录</div>';
    $$('#rec-list [data-edit]').forEach(b => b.onclick = () => recordForm(list.find(r => r.id === +b.dataset.edit)));
    $$('#rec-list [data-del]').forEach(b => b.onclick = async () => {
      if (!await confirmAction({ title: '删除记工', body: '确定删除这条记工吗？删除后不能恢复。' })) return;
      try { await api('/api/admin/records/' + b.dataset.del, { method: 'DELETE' }); toast('已删除'); triggerSync('record'); reload(); } catch (e) { toast(e.message); }
    });
  };
  const qs = new URLSearchParams({ month: recFilter.month });
  if (recFilter.worker_id) qs.set('worker_id', recFilter.worker_id);
  try {
    const list = await api('/api/records?' + qs);
    cacheSet('records_admin', list);
    renderRecords(list);
  } catch (e) {
    const cached = cacheGet('records_admin');
    if (cached) { renderRecords(cached); toast('离线：显示上次同步的记工'); }
    else { const el = $('#rec-list'); if (el) el.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  }
};
function dlExport(a) { // 带令牌下载导出
  fetch(apiBase() + a.pathname + a.search, { headers: authHeaders() })
    .then(r => { if (!r.ok) throw new Error('导出失败'); return r.blob(); })
    .then(b => downloadBlob(b, '记工导出.csv'))
    .catch(() => toast('导出失败'));
  return false;
}

/* ---- 记工表单（新增/编辑，工头用） ---- */
function recordForm(rec) {
  const isEdit = !!rec;
  rec = rec || { worker_id: '', site_id: '', date: todayStr(), pay_type: '按天', quantity: 1, unit_price: '', note: '', piece_item_id: '' };
  openModal(isEdit ? '修改记工' : '记工', `
    <div class="form-grid">
      <label>工人<select id="rf-worker">${workerOptions(rec.worker_id)}</select></label>
      <label>工地<select id="rf-site">${siteOptions(rec.site_id)}</select></label>
    </div>
    <label>日期<input id="rf-date" type="date" value="${rec.date}"></label>
    <label style="margin-bottom:2px">计薪方式</label>${paySegHTML(rec.pay_type)}
    <label id="rf-piece-row" class="${rec.pay_type === '计件' ? '' : 'hidden'}">计件项目<select id="rf-piece">${pieceOptions(rec.piece_item_id)}</select></label>
    <div class="form-grid">
      <label><span id="rf-qty-label">${QTY_LABEL[rec.pay_type]}</span><input id="rf-qty" type="number" step="0.5" min="0" value="${rec.quantity}"></label>
      <label><span id="rf-price-label">单价（${UNIT_LABEL[rec.pay_type]}）</span><input id="rf-price" type="number" step="0.01" min="0" value="${rec.unit_price}"></label>
    </div>
    <label>备注（可选）<input id="rf-note" value="${esc(rec.note)}" placeholder="如：二层浇筑、夜班"></label>
    <p class="muted">应发金额：<b class="money" id="rf-amount">${money(rec.amount || 0)}</b></p>
    <button class="btn primary big" id="rf-save">${isEdit ? '保存修改' : '保存记工'}</button>`);
  let payType = rec.pay_type;
  /* 单价是不是「自动带出」的：工人登记价、计件项目价都算自动带出，用户手敲过就不是。
     手动切计薪方式时靠它判断旧价能不能留（规则在 bindPaySeg 处，一处定义处处一致）。 */
  let priceAuto = false;
  const upd = () => {
    $('#rf-qty-label').textContent = QTY_LABEL[payType];
    $('#rf-price-label').textContent = '单价（' + UNIT_LABEL[payType] + '）';
    $('#rf-piece-row').classList.toggle('hidden', payType !== '计件');
    $('#rf-amount').textContent = money(computePreview(payType, +$('#rf-qty').value || 0, +$('#rf-price').value || 0));
  };
  const setPrice = (v, auto) => { $('#rf-price').value = (v === null || v === undefined) ? '' : v; priceAuto = !!auto; };
  const curWorker = () => state.workers.find(x => x.id === +$('#rf-worker').value);
  const syncSeg = () => $$('#f-payseg button').forEach(x => x.classList.toggle('on', x.dataset.t === payType));
  /* 带出当前工人的登记默认：计薪方式跟他走、单价填登记价，金额随 upd 立刻重算 */
  const applyWorkerDefaults = () => {
    const w = curWorker();
    if (!w) return;
    if (w.pay_type) payType = w.pay_type;
    syncSeg();
    setPrice(w.unit_price || '', true);
    upd();
  };
  bindPaySeg(t => {
    payType = t;
    const w = curWorker();
    if (!isEdit && w && t === w.pay_type) setPrice(w.unit_price || '', true);  // 切回这个工人的默认计薪方式：带出登记单价
    else if (priceAuto) setPrice('', false);   // 切到别的方式：上一个自动价是给旧方式定的，清掉，免得被误当成新方式的价；手敲的价不动
    upd();
  });
  $('#rf-piece').onchange = e => {
    const it = state.pieceItems.find(p => p.id === +e.target.value);
    if (it) { setPrice(it.unit_price, true); upd(); }
  };
  $('#rf-qty').addEventListener('input', upd);
  $('#rf-price').addEventListener('input', () => { priceAuto = false; upd(); });
  $('#rf-worker').onchange = () => { if (!isEdit) applyWorkerDefaults(); };
  /* 打开表单时下拉里已经预选了工人（新建默认第一个），change 不会自己触发——
     必须主动带一次默认价，否则单价空着、应发金额 ¥0.00（v2.0.19 修用户实报） */
  if (!isEdit) applyWorkerDefaults();
  upd();
  $('#rf-save').onclick = async () => {
    const body = { worker_id: +$('#rf-worker').value, site_id: +$('#rf-site').value || null, date: $('#rf-date').value,
      pay_type: payType, quantity: +$('#rf-qty').value || 0, unit_price: +$('#rf-price').value || 0,
      overtime_hours: 0, note: $('#rf-note').value,
      piece_item_id: payType === '计件' ? (+$('#rf-piece').value || null) : null };
    const done = () => {
      closeModal(); toast('已保存');
      triggerSync('record');   // 同步触发点 1：记工保存后同步一次（即发即忘，不挡界面）
      go(state.page === 'records' ? 'records' : 'dashboard');
    };
    try {
      if (isEdit) { await api('/api/admin/records/' + rec.id, { method: 'PUT', body: JSON.stringify(body) }); return done(); }
      await api('/api/records', { method: 'POST', body: JSON.stringify(body) });
      done();
    } catch (e) {
      /* 重复记工：把已有那条摆出来确认，确认了带 force_dup 重提（本地模式下
         这一提会在本地行上打 dup_confirmed，之后补传服务器直接放行）；
         取消就回到表单，什么都不存。 */
      const dups = isEdit ? null : dupListFromErr(e);
      if (!dups) return toast(e.message);
      if (!await confirmDupModal(dups)) return;
      try { await api('/api/records', { method: 'POST', body: JSON.stringify({ ...body, force_dup: true }) }); done(); }
      catch (e2) { toast(e2.message); }
    }
  };
}

/* ---- 批量报工 ---- */
VIEWS.batch = async () => {
  const ws = state.workers.filter(w => w.active);
  /* 窄屏（手机）不用宽表格：一人一张堆叠卡，字段带标签全宽排列，不会横向溢出；
     宽屏保留表格。两种排版共用同一套字段类名与 data-wid 容器，保存逻辑不分叉。 */
  let narrow = false;
  try { narrow = window.matchMedia('(max-width: 640px)').matches; }
  catch (e) { narrow = (window.innerWidth || 999) <= 640; }
  const typeOpts = w => PAY_TYPES.map(t => `<option ${t === w.pay_type ? 'selected' : ''}>${t}</option>`).join('');
  /* 一行只留：工人 / 计薪方式 / 单价 + 删除本行（不删档案）。没有数量——名单里有谁就是谁上工，
     保存时每行按数量 1 记（金额 = 1 × 单价，服务器照常算）；不记加班、不显示金额。 */
  const rowHTML = w => narrow
    ? `<div class="batch-card" data-wid="${w.id}">
        <div class="bc-head"><b>${esc(w.name)}</b><span class="muted small">${esc(w.trade)}</span><span class="sp"></span><button class="btn sm danger" data-bdel="1">删除</button></div>
        <div class="bc-row"><span class="bc-lab">计薪方式</span><select class="b-type">${typeOpts(w)}</select></div>
        <div class="bc-row"><span class="bc-lab">单价</span><input class="b-price" type="number" step="0.01" min="0" value="${w.unit_price || ''}"></div>
      </div>`
    : `<tr data-wid="${w.id}">
        <td>${esc(w.name)}<div class="muted small">${esc(w.trade)}</div></td>
        <td><select class="b-type">${typeOpts(w)}</select></td>
        <td><input class="b-price" type="number" step="0.01" min="0" value="${w.unit_price || ''}"></td>
        <td><button class="btn sm danger" data-bdel="1">删除</button></td></tr>`;
  const rowsHtml = narrow
    ? `<div id="b-rows">${ws.map(rowHTML).join('') || '<p class="muted" id="b-empty">暂无在册工人，点下面「＋ 添加工人」新建。</p>'}</div>`
    : `<div class="table-wrap"><table class="batch-table">
        <tr><th>工人</th><th>计薪方式</th><th>单价</th><th></th></tr>
        <tbody id="b-rows">${ws.map(rowHTML).join('')}</tbody>
      </table></div>`;
  $('#content').innerHTML = `
    <div class="card"><h3>批量报工（一次记完）</h3>
      <div class="form-grid">
        <label>日期<input id="b-date" type="date" value="${todayStr()}"></label>
        <label>工地<select id="b-site">${siteOptions('')}</select></label>
      </div>
      ${rowsHtml}
      <div class="toolbar" style="margin-top:10px"><button class="btn" id="b-add">＋ 添加工人</button></div>
      <button class="btn primary big" id="b-save">保存批量报工</button>
    </div>`;
  const bindRow = el => { const b = $('[data-bdel]', el); if (b) b.onclick = () => el.remove(); };
  $$('#content [data-wid]').forEach(bindRow);
  const appendRow = w => {
    const empty = $('#b-empty'); if (empty) empty.remove();
    const host = $('#b-rows'); if (!host) return;
    host.insertAdjacentHTML('beforeend', rowHTML(w));
    bindRow(host.lastElementChild);
  };
  $('#b-add').onclick = () => {
    const inBatch = new Set($$('#content [data-wid]').map(el => +el.dataset.wid));
    const avail = state.workers.filter(w => w.active && !inBatch.has(w.id));
    openModal('添加工人到本批', `
      ${avail.length ? avail.map(w => `<button class="btn pick-row" data-pick="${w.id}">${esc(w.name)}<span class="muted small"> · ${esc(w.trade)} · ${w.pay_type} ${money(w.unit_price)}</span></button>`).join('') : '<p class="muted">在册工人都在本批名单里了。</p>'}
      <button class="btn primary big" id="b-neww" style="margin-top:10px">＋ 新建工人</button>`);
    $$('#modal [data-pick]').forEach(b => b.onclick = () => {
      const w = state.workers.find(x => x.id === +b.dataset.pick);
      if (w) appendRow(w);
      closeModal();
    });
    $('#b-neww').onclick = () => workerForm(null, nw => { if (nw && nw.id) { state.workers.push(nw); appendRow(nw); } });
  };
  $('#b-save').onclick = async () => {
    /* 在场即上工：名单里的每一行都记一条，数量固定为 1；不想记谁就删他的行。 */
    const items = $$('#content [data-wid]').map(tr => ({
      worker_id: +tr.dataset.wid, pay_type: $('.b-type', tr).value, quantity: 1,
      unit_price: +$('.b-price', tr).value || 0, overtime_hours: 0,
    }));
    if (!items.length) return toast('名单里没有工人，先点「＋ 添加工人」把人加进来');
    const payload = { site_id: +$('#b-site').value || null, date: $('#b-date').value, items };
    const done = r => {
      toast(`已记 ${r.created} 条`);
      triggerSync('record');   // 同步触发点 1：批量保存整批只算一次触发
      go('records');
    };
    try {
      done(await api('/api/admin/records/batch', { method: 'POST', body: JSON.stringify(payload) }));
    } catch (e) {
      /* 整批里有重复行：服务器一行都没写（原子）。把重复的都列出来确认，
         确认了整批带 force_dup 重提；取消就留在本页，名单不丢。 */
      const dups = dupListFromErr(e);
      if (!dups) return toast(e.message);
      if (!await confirmDupModal(dups)) return;
      try { done(await api('/api/admin/records/batch', { method: 'POST', body: JSON.stringify({ ...payload, force_dup: true }) })); }
      catch (e2) { toast(e2.message); }
    }
  };
};


/* ---- 考勤表（日历版，工头端/工人端共用） ---- */
/* view: 工头端考勤表的落点 —— 'crew' 全班组日历（v2.0.10 起的默认）；
   'person' 某个工人的个人日历（从当天总览点人下钻、或个人视图里用工人选择器进入） */
let attSel = { mode: 'month', month: monthStr(), workerId: 0, view: 'crew', siteId: '', start: monthStr() + '-01', end: todayStr() };

function attStatsHTML(d) {
  const bt = d.stats.by_type;
  const parts = [];
  if (bt['按天']) parts.push(`按天 ${fmtQty(bt['按天'].quantity)} 天`);
  if (bt['按时']) parts.push(`按时 ${fmtQty(bt['按时'].quantity)} 小时`);
  if (bt['计件']) parts.push(`计件 ${fmtQty(bt['计件'].quantity)} 件`);
  if (bt['包月']) parts.push(`包月出勤 ${bt['包月'].count} 次`);
  return `<div class="cards att-cards">
    <div class="stat-card"><div class="k">出勤天数</div><div class="v">${d.stats.attendance_days} 天</div></div>
    <div class="stat-card"><div class="k">上工合计</div><div class="v v-sm">${parts.join(' · ') || '—'}</div></div>
    <div class="stat-card"><div class="k">应发合计（已通过）</div><div class="v">${money(d.stats.amount_approved)}</div>
      ${d.stats.amount_pending ? `<div class="k">另有待审核 ${money(d.stats.amount_pending)}</div>` : ''}</div>
  </div>`;
}

function attDayAgg(info) {
  const agg = {};
  info.records.forEach(r => {
    const a = agg[r.pay_type] = agg[r.pay_type] || { qty: 0, pieces: new Set(), pend: false };
    a.qty += r.quantity;
    if (r.piece_item_name) a.pieces.add(r.piece_item_name);
    if (r.status === '待审核') a.pend = true;
  });
  return Object.entries(agg).map(([t, a]) => {
    let txt;
    if (t === '按天') txt = `${fmtQty(a.qty)} 个工`;
    else if (t === '按时') txt = `${fmtQty(a.qty)} 小时`;
    else if (t === '计件') txt = `${fmtQty(a.qty)} 件${a.pieces.size ? '·' + [...a.pieces].join('/') : ''}`;
    else txt = '出勤';
    return { txt, pend: a.pend };
  });
}

function attCalendarHTML(d) {
  const [y, m] = d.month.split('-').map(Number);
  const startDow = new Date(y, m - 1, 1).getDay(); // 0 = 周日
  const nDays = new Date(y, m, 0).getDate();
  const today = todayStr();
  let cells = '';
  for (let i = 0; i < startDow; i++) cells += '<div class="cal-cell empty"></div>';
  for (let day = 1; day <= nDays; day++) {
    const ds = `${d.month}-${String(day).padStart(2, '0')}`;
    const info = d.days[ds];
    let inner = `<div class="cal-d">${day}</div>`;
    if (info) {
      inner += attDayAgg(info).map(l => `<div class="cal-line${l.pend ? ' pend' : ''}">${esc(l.txt)}${l.pend ? '（待审）' : ''}</div>`).join('');
      if (info.amount_approved) inner += `<div class="cal-amt">${calMoney(info.amount_approved)}</div>`;
      if (info.amount_pending) inner += `<div class="cal-amt pend">待审 ${calMoney(info.amount_pending)}</div>`;
    }
    const cls = ['cal-cell', info ? 'has' : '', ds === today ? 'today' : '',
                 info && info.amount_pending ? 'has-pend' : ''].filter(Boolean).join(' ');
    cells += `<div class="${cls}" ${info ? `data-day="${ds}"` : ''}>${inner}</div>`;
  }
  return `<div class="cal-head">${['日', '一', '二', '三', '四', '五', '六'].map(x => `<div>周${x}</div>`).join('')}</div>
    <div class="cal-grid">${cells}</div>
    ${state.role === 'worker'
      ? '<p class="muted small">点有记录的日期，看你这天干了哪些活、多少钱；虚线边框 = 有待审核的记录还没算进应发。</p>'
      : '<p class="muted small">点有记录的日期看当天总览：全班组这天谁在哪干活、干了多少；虚线边框 = 有待审核的报工还没算进应发。</p>'}`;
}

function attRangeListHTML(d) {
  const dates = Object.keys(d.days).sort();
  if (!dates.length) return '<div class="card muted">这段时间没有考勤记录</div>';
  return `<div class="card table-wrap"><table>
    <tr><th>日期</th><th>工地</th><th>方式</th><th>数量</th><th>金额</th><th>状态</th></tr>
    ${dates.map(ds => d.days[ds].records.map(r => `<tr>
      <td>${ds.slice(5)}</td><td>${esc(r.site_name || '—')}</td><td>${r.pay_type}${pieceNameOf(r)}</td>
      <td>${fmtQty(r.quantity)}</td>
      <td class="money">${money(r.amount)}</td><td>${statusTag(r.status)}</td></tr>`).join('')).join('')}
  </table></div>`;
}

/* ---- 全班组考勤（v2.0.10）：工头端落点。不挑人，日历格子 = 这天上工人数 + 当天总额；
   汇总卡 = 上工总人次 / 应发合计（已通过）/ 出勤工人数。点日期进当天总览看人员列表。 ---- */
/* 窄屏判断（手机 ≤640px）：与批量报工、工人页卡片化用同一个断点 */
function isNarrowScreen() {
  try { return window.matchMedia('(max-width: 640px)').matches; }
  catch (e) { return (window.innerWidth || 999) <= 640; }
}

function attCrewStatsHTML(d) {
  return `<div class="cards att-cards">
    <div class="stat-card"><div class="k">上工总人次</div><div class="v">${d.stats.person_days} 人次</div></div>
    <div class="stat-card"><div class="k">${attSel.mode === 'month' ? '本月应发合计（已通过）' : '应发合计（已通过）'}</div><div class="v">${calMoney(d.stats.amount_approved)}</div></div>
    <div class="stat-card"><div class="k">出勤工人数</div><div class="v">${d.stats.worker_count} 人</div></div>
  </div>`;
}

function attCrewCalendarHTML(d) {
  const [y, m] = d.month.split('-').map(Number);
  const startDow = new Date(y, m - 1, 1).getDay(); // 0 = 周日
  const nDays = new Date(y, m, 0).getDate();
  const today = todayStr();
  let cells = '';
  for (let i = 0; i < startDow; i++) cells += '<div class="cal-cell empty"></div>';
  for (let day = 1; day <= nDays; day++) {
    const ds = `${d.month}-${String(day).padStart(2, '0')}`;
    const info = d.days[ds];
    let inner = `<div class="cal-d">${day}</div>`;
    if (info) {
      inner += `<div class="cal-line"><span class="cal-hc-pre">上工 </span>${info.headcount} 人</div>`;
      if (info.amount) inner += `<div class="cal-amt">${calMoney(info.amount)}</div>`;
    }
    const cls = ['cal-cell', info ? 'has' : '', ds === today ? 'today' : ''].filter(Boolean).join(' ');
    cells += `<div class="${cls}" ${info ? `data-day="${ds}"` : ''}>${inner}</div>`;
  }
  return `<div class="cal-head">${['日', '一', '二', '三', '四', '五', '六'].map(x => `<div>周${x}</div>`).join('')}</div>
    <div class="cal-grid">${cells}</div>
    <p class="muted small">点有记录的日期看当天人员列表；再点某个人，看他自己的考勤日历。</p>`;
}

function attCrewRangeListHTML(d) {
  const dates = Object.keys(d.days).sort();
  if (!dates.length) return '<div class="card muted">这段时间没有考勤记录</div>';
  return `<div class="card table-wrap"><table>
    <tr><th>日期</th><th>工人</th><th>工地</th><th>方式</th><th>数量×单价</th><th>金额</th><th>状态</th></tr>
    ${dates.map(ds => d.days[ds].records.map(r => `<tr>
      <td>${ds.slice(5)}</td><td class="c-name"><b>${esc(r.worker_name)}</b></td><td>${esc(r.site_name || '—')}</td><td class="c-nowrap">${r.pay_type}${pieceNameOf(r)}</td>
      <td>${fmtQty(r.quantity)}×${r.unit_price}</td>
      <td class="money">${money(r.amount)}</td><td>${statusTag(r.status)}</td></tr>`).join('')).join('')}
  </table></div>`;
}

function attDayDetail(ds, info, workerName, backFn) {
  /* 窄屏（手机）不用表格：一行一条卡，工地名单行、方式·数量×单价·状态次行，
     不再把字竖着挤断（与当天总览同款，v2.0.19） */
  const rows = isNarrowScreen()
    ? info.records.map(r => `<div class="dov-row">
        <div class="dov-l1"><b class="dov-name">${esc(r.site_name || '—')}</b><span class="sp"></span><span class="money">${money(r.amount)}</span></div>
        <div class="dov-l2"><span>${r.pay_type}${pieceNameOf(r)} · ${fmtQty(r.quantity)}×${r.unit_price}</span><span class="sp"></span>${statusTag(r.status)}</div>
      </div>`).join('')
    : `<div class="table-wrap"><table>
      <tr><th>工地</th><th>方式</th><th>数量×单价</th><th>金额</th><th>状态</th></tr>
      ${info.records.map(r => `<tr>
        <td>${esc(r.site_name || '—')}</td><td class="c-nowrap">${r.pay_type}${pieceNameOf(r)}</td>
        <td>${fmtQty(r.quantity)}×${r.unit_price}</td>
        <td class="money">${money(r.amount)}</td><td>${statusTag(r.status)}</td></tr>`).join('')}
    </table></div>`;
  openModal(`${workerName} · ${ds} 考勤明细`, `
    ${backFn ? '<button class="btn sm" id="att-back" style="margin-bottom:10px">‹ 回到当天总览</button>' : ''}
    ${rows}
    ${info.records.some(r => r.note) ? `<p class="small muted">备注：${info.records.filter(r => r.note).map(r => esc(r.note)).join('；')}</p>` : ''}
    <p>当天合计：已通过 <b class="money">${money(info.amount_approved)}</b>${info.amount_pending ? ` · 待审核 <b class="money">${money(info.amount_pending)}</b>` : ''}</p>`);
  if (backFn) $('#att-back').onclick = backFn;
}

/* 当天总览：点日历某天 → 看全班组这天谁在哪干活（人员列表）；
   设了工地筛选时按工地过滤。按工地分组，点某个人跳到他的个人考勤日历。
   数据走 /api/records?date= 单日查询：服务器模式按权限返回（工头看全班组，
   工人只能看自己），本地模式查本地记录。已驳回不计入（与考勤口径一致）。 */
async function attDayOverview(ds) {
  let list;
  try {
    const site = attSel.siteId ? `&site_id=${attSel.siteId}` : '';
    list = await api(`/api/records?date=${ds}${site}`);
  } catch (e) { toast(e.message); return; }
  list = (list || []).filter(r => r.status !== '已驳回');
  const sum = arr => Math.round(arr.reduce((a, r) => a + (r.amount || 0), 0) * 100) / 100;
  const groups = new Map();
  for (const r of list) {
    const k = r.site_id || 0;
    if (!groups.has(k)) groups.set(k, { name: r.site_name || '未指定工地', records: [] });
    groups.get(k).records.push(r);
  }
  const nWorkers = new Set(list.map(r => r.worker_id)).size;
  const amtOk = sum(list.filter(r => r.status !== '待审核'));
  const amtPend = sum(list.filter(r => r.status === '待审核'));
  /* 窄屏（手机）不用表格：一人一条卡——名字单行不许断字，方式·数量×单价·状态作次行，
     「看他的考勤」整行横排按钮；宽屏保留表格，名字/方式列同样不许断字（v2.0.19 修用户实报：
     旧表格在手机上把「传保」「按天」竖着挤断、按钮压成竖条） */
  const narrow = isNarrowScreen();
  const recRow = r => narrow
    ? `<div class="dov-row">
        <div class="dov-l1"><b class="dov-name">${esc(r.worker_name)}</b><span class="sp"></span><span class="money">${money(r.amount)}</span></div>
        <div class="dov-l2"><span>${r.pay_type}${pieceNameOf(r)} · ${fmtQty(r.quantity)}×${r.unit_price}</span><span class="sp"></span>${statusTag(r.status)}</div>
        <button class="btn sm dov-btn" data-drill="${r.worker_id}">看他的考勤</button>
      </div>`
    : `<tr>
        <td class="c-name"><b>${esc(r.worker_name)}</b></td><td class="c-nowrap">${r.pay_type}${pieceNameOf(r)}</td>
        <td>${fmtQty(r.quantity)}×${r.unit_price}</td>
        <td class="money">${money(r.amount)}</td><td>${statusTag(r.status)}</td>
        <td class="c-btn"><button class="btn sm" data-drill="${r.worker_id}">看他的考勤</button></td></tr>`;
  const groupHTML = g => `
      <h4 style="margin:14px 0 6px">${esc(g.name)} <span class="muted small">小计 ${money(sum(g.records))}</span></h4>
      ${narrow ? g.records.map(recRow).join('') : `<div class="table-wrap"><table>
        <tr><th>工人</th><th>方式</th><th>数量×单价</th><th>金额</th><th>状态</th><th></th></tr>
        ${g.records.map(recRow).join('')}
      </table></div>`}`;
  openModal(`${ds} 当天总览`, `
    <p>当天上工 <b>${nWorkers} 人</b> · 共 <b>${list.length}</b> 条记录 · 已通过 <b class="money">${money(amtOk)}</b>${amtPend ? ` · 待审核 <b class="money">${money(amtPend)}</b>` : ''}</p>
    ${list.length ? [...groups.values()].map(groupHTML).join('') : '<p class="muted">这天没有符合条件的记录</p>'}`);
  $$('#modal-body [data-drill]').forEach(b => b.onclick = () => {
    /* 点人 → 跳到他的个人考勤日历（考勤表从全班组下钻到个人） */
    attSel.workerId = +b.dataset.drill;
    attSel.view = 'person';
    closeModal();
    go('attendance');
  });
}

/* 工人点日历某天：直接看自己这天的明细（没有当天总览、没有「只看他」——
   工人本来就只能看自己的数据，总览是工头看全班组用的）。 */
async function attOwnDayDetail(ds) {
  let list;
  try {
    const site = attSel.siteId ? `&site_id=${attSel.siteId}` : '';
    list = await api(`/api/records?date=${ds}${site}`);
  } catch (e) { toast(e.message); return; }
  list = (list || []).filter(r => r.status !== '已驳回');
  const sum = arr => Math.round(arr.reduce((a, r) => a + (r.amount || 0), 0) * 100) / 100;
  attDayDetail(ds, {
    records: list,
    amount_approved: sum(list.filter(r => r.status !== '待审核')),
    amount_pending: sum(list.filter(r => r.status === '待审核')),
  }, (list[0] && list[0].worker_name) || state.workerName || '', null);
}

async function attendanceView(mine) {
  const gen = _viewGen;                    // 本趟渲染的代数：切走后迟到的回填全部作废
  const alive = () => gen === _viewGen;
  const isAdmin = state.role === 'admin';
  /* 工头端落点 = 全班组（crew）；个人日历（person）只从当天总览点人下钻进入。
     工人端永远是自己的个人日历，逻辑不变。 */
  const crew = !mine && isAdmin && attSel.view !== 'person';
  if (isAdmin && !mine && !crew) {
    const act = state.workers.filter(w => w.active);
    if (!attSel.workerId && act.length) attSel.workerId = act[0].id;
  }
  const workerId = mine ? state.workerId : (crew ? 0 : attSel.workerId);
  $('#content').innerHTML = `
    <div class="toolbar">
      ${mine ? '' : crew
        ? '<span class="att-crew-title">全班组考勤</span>'
        : `<button class="btn" id="att-crew-back">‹ 全班组</button><select id="att-w">${workerOptions(attSel.workerId)}</select>`}
      <select id="att-s">${siteOptions(attSel.siteId, true)}</select>
      <span class="sp"></span>
      <button class="btn primary" id="att-recon">🧾 一键对工</button>
    </div>
    <div class="seg" id="att-seg" style="max-width:340px">
      <button type="button" data-m="month" class="${attSel.mode === 'month' ? 'on' : ''}">月度日历</button>
      <button type="button" data-m="range" class="${attSel.mode === 'range' ? 'on' : ''}">自定义时间段</button>
    </div>
    <div id="att-period" class="toolbar"></div>
    <div id="att-stats"></div>
    <div id="att-body"><p class="muted">加载中…</p></div>`;
  if (!crew && !workerId) { $('#att-body').innerHTML = '<div class="card muted">暂无工人档案</div>'; return; }

  const periodBar = () => {
    if (!alive() || !$('#att-period')) return;
    if (attSel.mode === 'month') {
      /* v2.0.19 按用户要求：‹ › 步进按钮撤掉，只剩年月下拉占满整行
         （.att-period-bar 让两个下拉 flex 平分、不换行） */
      $('#att-period').className = 'toolbar att-period-bar';
      $('#att-period').innerHTML = monthPickerHTML('att-month', attSel.month);
      monthPickerBind('att-month', v => { attSel.month = v; load(); });
    } else {
      $('#att-period').className = 'toolbar';
      $('#att-period').innerHTML = `
        <label style="margin:0">从<input id="att-start" type="date" value="${attSel.start}"></label>
        <label style="margin:0">到<input id="att-end" type="date" value="${attSel.end}"></label>
        <button class="btn primary" id="att-q">查询</button>`;
      $('#att-q').onclick = () => { attSel.start = $('#att-start').value; attSel.end = $('#att-end').value; load(); };
    }
  };

  const renderAtt = d => {
    if (!alive() || !$('#att-body')) return;   // 页面已切走：子元素不在了，写了必抛错，直接作废
    if (crew) {
      $('#att-stats').innerHTML = attCrewStatsHTML(d);
      $('#att-body').innerHTML = attSel.mode === 'month' ? attCrewCalendarHTML(d) : attCrewRangeListHTML(d);
      if (attSel.mode === 'month') {
        /* 全班组日历点日期 → 当天总览（人员列表） */
        $$('#att-body [data-day]').forEach(c => c.onclick = () => attDayOverview(c.dataset.day));
      }
      return;
    }
    $('#att-stats').innerHTML = attStatsHTML(d);
    $('#att-body').innerHTML = attSel.mode === 'month' ? attCalendarHTML(d) : attRangeListHTML(d);
    if (attSel.mode === 'month') {
      /* 点日期按角色分流：工头看当天总览（全班组），工人直接看自己这天的明细 */
      $$('#att-body [data-day]').forEach(c => c.onclick = () =>
        state.role === 'worker' ? attOwnDayDetail(c.dataset.day) : attDayOverview(c.dataset.day));
    }
  };
  const load = async () => {
    periodBar();
    const site = attSel.siteId ? `&site_id=${attSel.siteId}` : '';
    try {
      const d = attSel.mode === 'month'
        ? await api(crew ? `/api/attendance/calendar?month=${attSel.month}${site}` : `/api/attendance/calendar?worker_id=${workerId}&month=${attSel.month}${site}`)
        : await api(crew ? `/api/attendance/range?start=${attSel.start}&end=${attSel.end}${site}` : `/api/attendance/range?worker_id=${workerId}&start=${attSel.start}&end=${attSel.end}${site}`);
      cacheSet(mine ? 'myattendance' : 'attendance', d);
      renderAtt(d);
    } catch (e) {
      const cached = cacheGet(mine ? 'myattendance' : 'attendance');
      /* 全班组与个人缓存不能串味：形状对上（crew 标记 / 本人 id）才用 */
      const shapeOk = cached && (crew ? cached.crew === true
        : !cached.crew && cached.worker && cached.worker.id === +workerId);
      const match = shapeOk && !attSel.siteId && ((attSel.mode === 'month' && cached.month === attSel.month) ||
        (attSel.mode === 'range' && cached.start === attSel.start && cached.end === attSel.end));
      if (match) { renderAtt(cached); toast('离线：显示上次同步的考勤'); }
      else { const b = $('#att-body'); if (b && alive()) b.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    }
  };

  $$('#att-seg button').forEach(b => b.onclick = () => {
    attSel.mode = b.dataset.m;
    $$('#att-seg button').forEach(x => x.classList.toggle('on', x === b));
    load();
  });
  if (!mine && !crew) $('#att-w').onchange = e => { attSel.workerId = +e.target.value; go('attendance'); };
  const crewBack = $('#att-crew-back');
  if (crewBack) crewBack.onclick = () => { attSel.view = 'crew'; go('attendance'); };
  $('#att-s').onchange = e => { attSel.siteId = e.target.value; load(); };
  $('#att-recon').onclick = () => openReconcile(mine, workerId);
  await load();
}
VIEWS.attendance = () => attendanceView(false);
VIEWS.myattendance = async () => { await pullFirst(); return attendanceView(true); };   // 同步触发点 3：工人看考勤先拉新数据再渲染

/* ---- 一键对工：对工单（可打印） ---- */
/* 对工的数字口径（与正式对工单、/api/reconcile 完全一致，别另算一套）：
   天数 = 明细里不重复的日期数；应发 = 已通过+已结算；已发 = 其中已结算部分；
   借支抵扣 = 未进结算单且带抵扣标记、期间截止前的借支；未结清 = 应发 − 已发 − 借支抵扣。 */
function reconcileSummary(d) {
  const days = new Set(((d && d.lines) || []).map(l => l.date)).size;
  return { days, gross: (d && d.gross) || 0, settled: (d && d.settled_amount) || 0,
           advances: (d && d.advance_total) || 0, net: (d && d.net) || 0 };
}

function reconcileSummaryHTML(d, lc) {
  const s = reconcileSummary(d);
  const lines = (d && d.lines) || [];
  return `
  <div class="card st-sum recon-sum">
    <div class="st-sum-head"><b>${esc(d.worker.name)}</b><span class="muted">${d.period.start} ~ ${d.period.end}</span></div>
    <div class="st-days">共干 <b>${s.days}</b> 天</div>
    <div class="st-line"><span>应发合计</span><b>${money(s.gross)}</b></div>
    <div class="st-line"><span>已发（已结算）</span><b>${money(s.settled)}</b></div>
    <div class="st-line"><span>借支抵扣</span><b>− ${money(s.advances)}</b></div>
    <div class="st-line st-net"><span>未结清</span><b>${money(s.net)}</b></div>
    ${d.pending_records_count ? `<p class="small muted" style="margin:8px 0 0">另有待审核记录 ${d.pending_records_count} 条（${money(d.pending_records_amount)}）还没算进来，审核通过后计入。</p>` : ''}
    <button type="button" class="btn recon-toggle" id="rc-detail-btn">查看每天明细 ▾</button>
    <div id="rc-detail" hidden>
      <div class="table-wrap"><table>
        <tr><th>日期</th><th>工地</th><th>内容</th><th>金额</th><th>状态</th></tr>
        ${lines.map(l => `<tr><td>${l.date}</td><td>${esc(l.site_name || '—')}</td><td>${lc(l)}</td><td class="money">${money(l.amount)}</td><td>${l.status}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">期间内没有已通过的记工</td></tr>'}
      </table></div>
    </div>
  </div>`;
}

function reconLineContent(l) {
  const unit = { '按天': '天', '按时': '小时', '计件': l.piece_unit || '件', '包月': '月' }[l.pay_type] || '';
  return `${l.pay_type}${l.piece_item_name ? '·' + esc(l.piece_item_name) : ''} ${fmtQty(l.quantity)}${unit} × ${l.unit_price}`;
}

/* 正式对工单里单个工人的段落（工头全员单与工人打印单共用）：
   抬头（姓名/工种/班组/天数）+ 逐日明细表 + 本人小计。
   纸质签字栏已去掉——签字走应用内双方签字（预支单/结账证明），单上不再留空栏。 */
function reconWorkerSectionHTML(d) {
  const s = reconcileSummary(d);
  return `
    <div class="recon-worker">
      <div class="recon-whead"><span>工人：<b>${esc(d.worker.name)}</b></span><span>工种：${esc(d.worker.trade || '—')}</span><span>班组：${esc(d.worker.team || '—')}</span><span class="recon-wdays">共 ${s.days} 天</span></div>
      <table class="recon-lines">
        <tr><th>日期</th><th>工地</th><th>内容</th><th>金额</th><th>状态</th></tr>
        ${d.lines.map(l => `<tr><td>${l.date}</td><td>${esc(l.site_name || '—')}</td><td>${reconLineContent(l)}</td>
          <td class="money">${money(l.amount)}</td><td>${l.status}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">期间内没有已通过的记工</td></tr>'}
      </table>
      <div class="recon-totals">
        <p>应发合计：<b>${money(d.gross)}</b>${d.settled_amount ? `（其中已结算 ${money(d.settled_amount)}，待结算 ${money(d.pending_payable)}）` : ''}</p>
        ${d.advances.length ? `<p>借支（已抵扣，结算时扣）：${d.advances.map(a => `${a.date} ${money(a.amount)}${a.note ? '（' + esc(a.note) + '）' : ''}`).join('；')}，合计 <b>${money(d.advance_total)}</b></p>` : '<p>借支（已抵扣）：无</p>'}
        <p class="recon-net">未结清金额（待结算应发 − 借支抵扣）：<b>${money(d.net)}</b></p>
        ${d.pending_records_count ? `<p class="small muted">另有待审核记录 ${d.pending_records_count} 条（${money(d.pending_records_amount)}）未计入本单，审核通过后计入。</p>` : ''}
      </div>
    </div>`;
}

/* 正式对工单整单：标题 + 公司 + 期间/工地，然后逐个工人段落；
   传 totals 时在末尾加全员合计块（工头全员单）。屏幕与打印共用这一份排版。 */
function reconSheetHTML(payloads, opts) {
  const o = opts || {};
  const period = o.period || (payloads[0] && payloads[0].period) || { start: '', end: '' };
  const site = o.site !== undefined ? o.site : (payloads[0] && payloads[0].site);
  const gen = (o.generated_at || (payloads[0] && payloads[0].generated_at) || '').replace('T', ' ');
  const t = o.totals;
  return `
    <div id="recon-sheet" class="card recon">
      <h2 class="recon-title">对 工 单</h2>
      ${companyName() ? `<div class="recon-sub">${esc(companyName())}</div>` : ''}
      <table class="recon-meta"><tr>
        <td>工地：${site ? esc(site.name) : '全部工地'}</td>
        <td>期间：${period.start} ~ ${period.end}</td></tr>
      </table>
      ${payloads.map(reconWorkerSectionHTML).join('') || '<p class="muted">期间内没有可对工的记录。</p>'}
      ${t ? `<div class="recon-grand">
        <p>全员应发合计：<b>${money(t.gross)}</b>（其中已结算 ${money(t.settled_amount)}，待结算 ${money(t.pending_payable)}）</p>
        <p>全员借支抵扣合计：<b>${money(t.advance_total)}</b></p>
        <p class="recon-net">全员未结清合计：<b>${money(t.net)}</b></p>
        ${t.pending_records_count ? `<p class="small muted">另有待审核记录共 ${t.pending_records_count} 条（${money(t.pending_records_amount)}）未计入本单，审核通过后计入。</p>` : ''}
      </div>` : ''}
      <p class="small muted">本单由记工系统于 ${esc(gen)} 生成，金额以已审核通过的记工为准。</p>
    </div>`;
}

async function openReconcile(mine, workerId) {
  let start, end;
  if (attSel.mode === 'month') {
    const [y, m] = attSel.month.split('-').map(Number);
    start = attSel.month + '-01';
    end = attSel.month + '-' + String(new Date(y, m, 0).getDate()).padStart(2, '0');
  } else { start = attSel.start; end = attSel.end; }
  const toolbar = `
    <div class="toolbar no-print">
      <button class="btn" id="rc-back">← 返回考勤</button><span class="sp"></span>
      <button class="btn primary" id="rc-print">🖨 打印 / 另存 PDF</button>
    </div>`;
  if (mine) {
    /* 工人端：屏幕上先看简版汇总（v2.0.4 不变），打印仍走正式对工单（只打本人这一段） */
    const qs = new URLSearchParams({ worker_id: workerId, start, end });
    if (attSel.siteId) qs.set('site_id', attSel.siteId);
    let d;
    try { d = await api('/api/reconcile?' + qs); } catch (e) { toast(e.message); return; }
    if (state.page !== 'myattendance' && state.page !== 'attendance') return;   // 等待期间已切走
    $('#content').innerHTML = toolbar + `
    <div class="no-print">${reconcileSummaryHTML(d, reconLineContent)}</div>
    <div class="print-only">${reconSheetHTML([d])}</div>`;
    const rdb = $('#rc-detail-btn');
    if (rdb) rdb.onclick = () => {
      const box = $('#rc-detail');
      const open = box.hasAttribute('hidden');
      if (open) box.removeAttribute('hidden'); else box.setAttribute('hidden', '');
      rdb.textContent = open ? '收起每天明细 ▴' : '查看每天明细 ▾';
    };
  } else {
    /* 工头端（v2.0.10）：先选人再对工 —— 全员一张单 33 个人太长。
       先拉全员数据出「选人页」：每人带本期应发，点谁出谁的正式对工单
       （数据已在手不再发请求；本期没记录的人点开现拉一张空单）；
       顶部「全部工人」保留 v2.0.5 的全员单原样。单上「换人」回选人页，逐个对下去。 */
    const qs = new URLSearchParams({ start, end });
    if (attSel.siteId) qs.set('site_id', attSel.siteId);
    let d;
    try { d = await api('/api/reconcile/all?' + qs); } catch (e) { toast(e.message); return; }
    if (state.page !== 'myattendance' && state.page !== 'attendance') return;   // 等待期间已切走
    const byWid = {};
    (d.workers || []).forEach(w => { byWid[w.worker.id] = w; });
    const siteName = attSel.siteId ? ((state.sites.find(s => s.id === +attSel.siteId) || {}).name || '') : '';
    const sheetBar = `
    <div class="toolbar no-print">
      <button class="btn" id="rc-back">← 返回考勤</button>
      <button class="btn" id="rc-picker">⇄ 换人</button><span class="sp"></span>
      <button class="btn primary" id="rc-print">🖨 打印 / 另存 PDF</button>
    </div>`;
    const bindSheet = () => {
      $('#rc-back').onclick = () => go('attendance');
      $('#rc-picker').onclick = showPicker;
      $('#rc-print').onclick = () => printDoc();
    };
    const showAll = () => { $('#content').innerHTML = sheetBar + reconSheetHTML(d.workers, d); bindSheet(); };
    const showOne = async wid => {
      let p = byWid[wid];
      if (!p) {
        const q1 = new URLSearchParams({ worker_id: wid, start, end });
        if (attSel.siteId) q1.set('site_id', attSel.siteId);
        try { p = await api('/api/reconcile?' + q1); } catch (e) { toast(e.message); return; }
      }
      $('#content').innerHTML = sheetBar + reconSheetHTML([p], { period: d.period, site: d.site, generated_at: d.generated_at });
      bindSheet();
    };
    function showPicker() {
      $('#content').innerHTML = `
    <div class="toolbar no-print">
      <button class="btn" id="rc-back">← 返回考勤</button>
    </div>
    <div class="card">
      <h3>一键对工 · 先选工人</h3>
      <p class="muted small" style="margin-top:-6px">期间 ${start} ~ ${end}${siteName ? ' · 工地：' + esc(siteName) : ' · 全部工地'}。点谁就出谁的对工单；要全员一张单点最上面。</p>
      <div class="rc-pick-list">
        <button type="button" class="rc-pick rc-pick-all" id="rc-pick-all">
          <span class="rc-pick-name">全部工人</span>
          <span class="rc-pick-meta">全员一张单 · 应发合计 ${money((d.totals || {}).gross || 0)}</span>
        </button>
        ${state.workers.filter(w => w.active).map(w => {
          const p = byWid[w.id];
          const meta = p ? `${esc(w.trade || '—')}${w.team ? ' · ' + esc(w.team) : ''} · 共 ${reconcileSummary(p).days} 天 · 应发 ${money(p.gross)}` : '本期暂无记录';
          return `
        <button type="button" class="rc-pick" data-rcpick="${w.id}">
          <span class="rc-pick-name">${esc(w.name)}</span>
          <span class="rc-pick-meta">${meta}</span>
        </button>`;
        }).join('')}
      </div>
    </div>`;
      $('#rc-back').onclick = () => go('attendance');
      $('#rc-pick-all').onclick = showAll;
      $$('#content [data-rcpick]').forEach(b => b.onclick = () => showOne(+b.dataset.rcpick));
    }
    showPicker();
    return;
  }
  $('#rc-back').onclick = () => go(mine ? 'myattendance' : 'attendance');
  $('#rc-print').onclick = () => printDoc();
}

/* ---- 借支 ---- */
VIEWS.advances = async () => {
  const gen = _viewGen;
  const list = await api('/api/advances');
  if (gen !== _viewGen) return;   // 等待期间已切走：别拿旧页面的整页 HTML 盖新页面
  if (!state.local) cacheSet('advances_admin', list);
  /* 抵扣口径：deducted 是「参与结算抵扣」标记，新建借支默认带标记（出生已抵扣），
     借支一律参与结算抵扣（v2.0.10 起界面不再提供改这个标记的开关）；
     未抵扣只可能是极老的历史数据（标记为 0 且未进结算单） */
  const isDed = a => !!(a.deducted_manual || a.deducted);
  const total = list.filter(a => !a.settlement_id && !isDed(a)).reduce((a, x) => a + x.amount, 0);
  const canAdmin = state.local || state.role === 'admin';
  $('#content').innerHTML = `
    <div class="toolbar"><b>未抵扣借支合计 ${money(total)}</b><span class="sp"></span><button class="btn primary" id="btn-adv">＋ 记借支</button></div>
    <div class="card table-wrap"><table>
      <tr><th>日期</th><th>工人</th><th>金额</th><th>备注</th><th>状态</th><th></th></tr>
      ${list.map(a => `<tr><td>${a.date}</td><td>${esc(a.worker_name)}</td><td class="money">${money(a.amount)}</td>
        <td>${esc(a.note)}</td><td>${a.settlement_id ? '<span class="tag done">已抵扣</span>' : isDed(a) ? '<span class="tag done">已抵扣</span>' : '<span class="tag pend">未抵扣</span>'} ${sigTag(a.sig_status)}${payMethodLabel(a.payment_method) ? `<span class="small muted"> · ${payMethodLabel(a.payment_method)}</span>` : ''}</td>
        <td><div class="row-actions"><button class="btn sm" data-adoc="${a.id}">预支单</button>${canAdmin && a.sig_status === '待工人签字' ? `<button class="btn sm primary" data-wsign="${a.id}">工人签字</button>` : ''}${a.settlement_id ? '' : `<button class="btn sm danger" data-del="${a.id}">删</button>`}</div></td></tr>`).join('') || '<tr><td colspan="6" class="muted">暂无借支</td></tr>'}
    </table></div>`;
  $('#btn-adv').onclick = () => advanceForm();
  $$('#content [data-adoc]').forEach(b => b.onclick = () => openAdvanceDoc(+b.dataset.adoc, 'advances'));
  $$('#content [data-wsign]').forEach(b => b.onclick = () => openAdvanceDoc(+b.dataset.wsign, 'advances', { mediateSign: true }));
  $$('#content [data-del]').forEach(b => b.onclick = async () => {
    if (!await confirmAction({ title: '删除借支', body: '确定删除这笔借支吗？删除后不能恢复。' })) return;
    try { await api('/api/admin/advances/' + b.dataset.del, { method: 'DELETE' }); toast('已删除'); go('advances'); } catch (e) { toast(e.message); }
  });
};
function advanceForm(prefill) {
  const pf = prefill || {};
  openModal('记借支', `
    <label>工人<select id="af-worker">${workerOptions(pf.worker_id || '')}</select></label>
    <label>日期<input id="af-date" type="date" value="${pf.date || todayStr()}"></label>
    <label>金额（元）<input id="af-amount" type="number" step="0.01" min="0" placeholder="如：500" value="${pf.amount ? pf.amount : ''}"></label>
    <label>备注（可选）<input id="af-note" placeholder="如：预支生活费" value="${esc(pf.note || '')}"></label>
    <button class="btn primary big" id="af-save">保存借支</button>`);
  $('#af-save').onclick = () => {
    /* v2.0.19：借支和结算一样，先选方式（转账/现金），方式随借支一起保存、显示在
       借支列表和预支单上。选现金 → 先弹制式提醒（借支版文案，规矩与结算提醒完全
       一致：上锁、知道了锁 3 秒、永不自动消失），点完「知道了」才真正保存；
       选转账 → 直接保存。「返回修改」带着已填内容回表单，不用重填。 */
    const body = { worker_id: +$('#af-worker').value, date: $('#af-date').value, amount: +$('#af-amount').value || 0, note: $('#af-note').value };
    openModal('选择借支方式', `
      <p>这笔借支怎么给工人？</p>
      <div class="toolbar" style="margin-top:14px">
        <button class="btn primary big" id="adv-transfer">转账借支</button>
        <button class="btn big" id="adv-cash">现金借支</button>
      </div>
      <div class="toolbar" style="margin-top:10px">
        <button class="btn" id="adv-back">返回修改</button>
      </div>`);
    $('#adv-back').onclick = () => advanceForm(body);
    $('#adv-transfer').onclick = () => doSaveAdvance(body, 'transfer');
    $('#adv-cash').onclick = () => showCashWarning(
      ['现金借支须全程录像，影像资料留存备查', '须同步形成纸质借支记录，双方签字确认存档'],
      () => doSaveAdvance(body, 'cash'));
  };
}
async function doSaveAdvance(body, method) {
  try {
    const r = await api('/api/admin/advances', { method: 'POST', body: JSON.stringify({ ...body, payment_method: method }) });
    const back = state.page === 'advances' ? 'advances' : 'dashboard';
    if (!state.local && r && r.id) {
      /* 服务器模式：顺手问一句要不要现在开预支单签字（工头先签，工人随后在自己手机上签） */
      openModal('预支单已生成', `
        <p>这笔预支已经记好了。要不要现在打开预支单签字？</p>
        <p class="muted small">流程：工头先在单子上签字，单子会出现在工人的「待签字」里，工人签完字就双方生效。</p>
        <div class="toolbar" style="margin-top:12px">
          <button class="btn primary" id="af-gosign">去签字</button>
          <span class="sp"></span>
          <button class="btn" id="af-later">以后再签</button>
        </div>`);
      $('#af-later').onclick = () => { closeModal(); go(back); };
      $('#af-gosign').onclick = () => { closeModal(); openAdvanceDoc(r.id, back); };
      return;
    }
    closeModal(); toast('已保存'); go(back);
  } catch (e) { toast(e.message); }
}

/* ================= 双方签字单据（预支单 / 结账证明） =================
   工头开单并先签字 → 单子出现在工人的「待签字」里 → 工人签字 → 双方已签。
   单据按需渲染（数据 + 签字图都在服务器），样式同对工单，可打印。
   签字必须双方在线：本地模式点单据入口只给提示，不落任何本地签字。 */

/* 人民币金额大写：300 → 叁佰元整；1250.50 → 壹仟贰佰伍拾元伍角 */
function rmbUpper(num) {
  const n = Math.round((+num || 0) * 100);
  if (n === 0) return '零元整';
  const DIG = '零壹贰叁肆伍陆柒捌玖';
  const jiao = Math.floor(n / 10) % 10, fen = n % 10;
  const intPart = Math.floor(n / 100);
  let intStr = '';
  if (intPart > 0) {
    const units = ['', '拾', '佰', '仟'], bigUnits = ['', '万', '亿', '兆'];
    const groups = [];
    let x = intPart;
    while (x > 0) { groups.push(x % 10000); x = Math.floor(x / 10000); }
    const parts = [];
    for (let gi = groups.length - 1; gi >= 0; gi--) {
      const g = groups[gi];
      if (g === 0) { if (parts.length) parts.push('零'); continue; }
      let gs = '', zero = false;
      for (let ui = 3; ui >= 0; ui--) {
        const d = Math.floor(g / Math.pow(10, ui)) % 10;
        if (d === 0) { zero = true; }
        else { if (zero && gs) gs += '零'; zero = false; gs += DIG[d] + units[ui]; }
      }
      if (gi < groups.length - 1 && g < 1000 && parts.length) gs = '零' + gs;
      parts.push(gs + bigUnits[gi]);
    }
    intStr = parts.join('').replace(/零+$/, '') + '元';
  }
  let frac = '';
  if (jiao) frac += DIG[jiao] + '角';
  if (fen) frac += DIG[fen] + '分';
  if (!frac) frac = '整';
  else if (fen && !jiao && intPart) frac = '零' + frac;
  return intStr + frac;
}

function sigTag(st) {
  return { '未开单': '', '待工人签字': '<span class="tag pend">待工人签字</span>', '待工头签字': '<span class="tag pend">待工头签字</span>', '双方已签': '<span class="tag ok">双方已签</span>' }[st] || '';
}
/* 支付方式显示名（结算单 payment_method，生成时选定）：没记方式时返回空串，列表里就不多显示 */
function payMethodLabel(m) {
  return { transfer: '转账', cash: '现金' }[m] || '';
}
function sigAreaHTML(label, img, at, viaNote) {
  return `<div class="sig-area"><div class="sig-label">${label}</div>
    ${img ? `<img class="sig-img" src="${img}" alt=""><div class="sig-time">${esc((at || '').replace('T', ' ').slice(0, 16))}</div>${viaNote ? `<div class="sig-via">${esc(viaNote)}</div>` : ''}`
          : '<div class="sig-blank">（未签字）</div>'}</div>`;
}

/* ================= 签字板（全屏横屏） =================
   旧版签字板嵌在弹窗里、框小又竖着，签不了字。v2.0.4 改成打开即全屏横屏、大画布：
   - 安卓 APK：走 JigongBridge.setOrientation 让系统转横屏，关闭时恢复自由旋转；
   - 浏览器/PWA：先试 screen.orientation.lock('landscape')（一般要配合全屏），
     锁不住就把签字层 CSS 顺时针旋转 90° 兜底（坐标换算见 sigMapPoint），已是横屏则不转；
   - 关闭（确认/取消/切页面/页面隐藏）一律恢复方向。
   没落笔不让提交；导出压到 ≤600px 宽的 PNG，提交流程和旧版一致。 */

/* 指针坐标 → 画布像素坐标。
   normal：rect 是画布的视觉包围盒，按比例直接映射；
   rot90：签字层被 CSS rotate(90deg)（顺时针）旋转后，rect 是旋转后的视觉盒（宽高与布局互换），
   布局比例 u = 视觉纵向比例 fy、v = 1 − 视觉横向比例 fx（四角对应关系有测试覆盖）。 */
function sigMapPoint(clientX, clientY, rect, mode, canvasW, canvasH) {
  const rw = rect.width || 1, rh = rect.height || 1;
  const fx = (clientX - (rect.left || 0)) / rw, fy = (clientY - (rect.top || 0)) / rh;
  if (mode === 'rot90') return { x: fy * canvasW, y: (1 - fx) * canvasH };
  return { x: fx * canvasW, y: fy * canvasH };
}

let sigOrientMode = null;   // 当前签字板的方向接管方式：'bridge' | 'lock' | 'css' | null

/* 请求横屏：返回 Promise<'bridge'|'lock'|'css'>，永不 reject。 */
function sigRequestLandscape() {
  try {
    if (window.JigongBridge && typeof window.JigongBridge.setOrientation === 'function') {
      window.JigongBridge.setOrientation('landscape');
      sigOrientMode = 'bridge';
      return Promise.resolve('bridge');
    }
  } catch (e) {}
  const so = (typeof screen !== 'undefined' && screen.orientation) || null;
  if (so && typeof so.lock === 'function') {
    const attempt = () => { try { return so.lock('landscape'); } catch (e) { return Promise.reject(e); } };
    let p;
    try {
      const de = document.documentElement;
      if (de && typeof de.requestFullscreen === 'function' && !document.fullscreenElement) {
        p = Promise.resolve(de.requestFullscreen()).then(attempt, attempt);
      } else {
        p = Promise.resolve(attempt());
      }
    } catch (e) { p = Promise.reject(e); }
    return p.then(
      () => { sigOrientMode = 'lock'; return 'lock'; },
      () => { sigOrientMode = 'css'; return 'css'; });
  }
  sigOrientMode = 'css';
  return Promise.resolve('css');
}

/* 恢复方向（签字板关闭时调用）：桥接恢复自由旋转；锁定模式解锁并退出全屏。 */
function sigRestoreOrientation() {
  const mode = sigOrientMode; sigOrientMode = null;
  try {
    if (window.JigongBridge && typeof window.JigongBridge.setOrientation === 'function') {
      window.JigongBridge.setOrientation('auto');
      return;
    }
  } catch (e) {}
  if (mode === 'lock') {
    try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) {}
    try { if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen(); } catch (e) {}
  }
}

/* 导出签字图：压到 ≤600px 宽的 PNG（同旧口径，控制单张体积）。 */
function sigExportImage(cv) {
  const scale = Math.min(1, 600 / cv.width);
  const c2 = document.createElement('canvas');
  c2.width = Math.max(1, Math.round(cv.width * scale));
  c2.height = Math.max(1, Math.round(cv.height * scale));
  c2.getContext('2d').drawImage(cv, 0, 0, c2.width, c2.height);
  return c2.toDataURL('image/png');
}

let sigPad = null;   // 当前打开的签字板（同时只开一个）

function closeSignaturePad() {
  if (!sigPad) return;
  const p = sigPad; sigPad = null;
  try { window.removeEventListener('resize', p.onResize); } catch (e) {}
  if (p.overlay && p.overlay.parentNode) p.overlay.parentNode.removeChild(p.overlay);
  sigRestoreOrientation();
}

/* 打开全屏横屏签字板。summary 是单据摘要（谁、多少钱），显示在顶部细栏里，
   让签字的人看清自己签的是什么。确认时：导出图片 → 关板恢复方向 → 回调 onSubmit(img)。 */
function openSignaturePad(title, summary, onSubmit) {
  closeSignaturePad();
  const overlay = document.createElement('div');
  overlay.id = 'sig-overlay';
  overlay.innerHTML = `
    <div class="sig-main">
      <div class="sig-head">
        <span class="sig-title">${esc(title)}</span>
        ${summary ? `<span class="sig-summary">${esc(summary)}</span>` : ''}
        <span class="sig-hint">请在框内用手指签名</span>
      </div>
      <div class="sig-canvas-wrap"><canvas id="sig-canvas"></canvas></div>
    </div>
    <div class="sig-rail">
      <button class="btn primary" id="sig-ok">确认签字</button>
      <button class="btn" id="sig-clear">清除重签</button>
      <button class="btn" id="sig-cancel">取消</button>
    </div>`;
  document.body.appendChild(overlay);
  const cv = overlay.querySelector('#sig-canvas');
  let ctx = null, hasStroke = false, drawing = false, last = null, sized = false;
  try { ctx = cv.getContext ? cv.getContext('2d') : null; } catch (e) { ctx = null; }
  const rotMode = () => overlay.classList.contains('sig-rot') ? 'rot90' : 'normal';
  const sizeCanvas = () => {
    if (!ctx || hasStroke) return;   // 已落笔就不再改尺寸（改 canvas 尺寸会清掉笔迹）
    const w = cv.clientWidth || 0, h = cv.clientHeight || 0;
    if (w < 40 || h < 40) return;
    cv.width = Math.min(1400, Math.round(w * 2));
    cv.height = Math.max(1, Math.round(cv.width * h / w));
    ctx.lineWidth = 3.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#1c2733';
    sized = true;
  };
  const applyOrient = () => {
    /* css 兜底模式才需要旋转，且只在竖屏时转；桥接/锁定模式由系统转，永远不加 CSS 旋转 */
    if (sigOrientMode === 'css') overlay.classList.toggle('sig-rot', window.innerHeight > window.innerWidth);
    else overlay.classList.remove('sig-rot');
    sizeCanvas();
  };
  const st = { overlay, onResize: applyOrient };
  sigPad = st;
  sigRequestLandscape().then(() => { if (sigPad === st) applyOrient(); });
  applyOrient();
  window.addEventListener('resize', st.onResize);
  const pos = e => {
    const r = cv.getBoundingClientRect ? cv.getBoundingClientRect() : { left: 0, top: 0, width: cv.clientWidth || 300, height: 190 };
    const t = e.touches && e.touches[0] ? e.touches[0] : e;
    return sigMapPoint(t.clientX || 0, t.clientY || 0, r, rotMode(), cv.width, cv.height);
  };
  const start = e => { if (!ctx) return; if (!sized) sizeCanvas(); drawing = true; last = pos(e); if (e.preventDefault) e.preventDefault(); };
  const move = e => {
    if (!drawing || !ctx) return;
    const p = pos(e);
    ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    last = p; hasStroke = true;
    if (e.preventDefault) e.preventDefault();
  };
  const end = () => { drawing = false; };
  if (window.PointerEvent) {
    cv.addEventListener('pointerdown', start); cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  } else {
    cv.addEventListener('touchstart', start); cv.addEventListener('touchmove', move); cv.addEventListener('touchend', end);
    cv.addEventListener('mousedown', start); cv.addEventListener('mousemove', move); cv.addEventListener('mouseup', end);
  }
  cv._hasStroke = () => hasStroke;
  overlay.querySelector('#sig-clear').onclick = () => { if (ctx) ctx.clearRect(0, 0, cv.width, cv.height); hasStroke = false; };
  overlay.querySelector('#sig-cancel').onclick = () => closeSignaturePad();
  overlay.querySelector('#sig-ok').onclick = () => {
    if (!hasStroke) { toast('先在框里签上名字'); return; }
    let img;
    try { img = sigExportImage(cv); } catch (e) { toast('签字图生成失败，再试一次'); return; }
    closeSignaturePad();
    onSubmit(img);
  };
}

/* 页面被隐藏/切走时兜底恢复方向（安卓返回键退出等场景） */
window.addEventListener('pagehide', () => { if (sigPad) sigRestoreOrientation(); });

async function openAdvanceDoc(id, backPage, opts) {
  /* v2.0.16：单据本地也能开、能签（数据走本地层，签字落本机/进待补传队列，同步时上传） */
  let d;
  try { d = await api('/api/documents/advance/' + id); } catch (e) { toast(e.message); if (opts && typeof opts.onFail === 'function') opts.onFail(); return; }
  const canForeman = state.role === 'admin' && !d.sig_foreman;
  const canWorker = state.role === 'worker' && d.sig_foreman && !d.sig_worker;
  const canMediate = state.role === 'admin' && !d.sig_worker;   // 工人在场：工头递设备让工人当面签（没有智能手机的工人用）
  const canSignNow = state.role === 'admin' ? canForeman : canWorker;
  const inQueue = !!(opts && opts.queue && state.role === 'worker');
  docViewOpen = true;   // 单据页上屏：挡住自动刷新，去留只由「返回」决定
  $('#content').innerHTML = `
    <div class="toolbar no-print"><button class="btn" id="doc-back">← 返回</button><span class="sp"></span>
      <span class="small muted">签字状态：${esc(d.sig_status)}</span>
      <button class="btn primary" id="doc-print">🖨 打印 / 另存 PDF</button></div>
    <div class="card recon doc-sheet">
      <h2 class="recon-title">预 支 单</h2>
      ${companyName() ? `<div class="recon-sub">${esc(companyName())}</div>` : ''}
      <table class="recon-meta">
        <tr><td>工人姓名：<b>${esc(d.worker_name)}</b></td><td>工地：—</td></tr>
        <tr><td>预支日期：${esc(d.date)}</td><td>事由：${esc(d.note || '—')}</td></tr>
        ${d.payment_method ? `<tr><td>借支方式：<b>${payMethodLabel(d.payment_method)}</b></td><td></td></tr>` : ''}
      </table>
      <p class="doc-amount">预支金额：<b class="money">${money(d.amount)}</b>（大写：人民币${rmbUpper(d.amount)}）</p>
      <div class="sig-row">
        ${sigAreaHTML('工头签字', d.sig_foreman, d.sig_foreman_at)}
        ${sigAreaHTML('领款人（工人）签字', d.sig_worker, d.sig_worker_at, d.sig_worker_via === 'foreman_device' ? '工人当面签字（工头设备）' : '')}
      </div>
      ${canForeman ? '<button class="btn primary big no-print" id="doc-sign">工头签字</button>' : ''}
      ${canWorker ? `<button class="btn primary big no-print" id="doc-sign">${inQueue ? '签字' : '工人签字（领款人）'}</button>` : ''}
      ${canMediate ? '<button class="btn big no-print" id="doc-wsign">工人签字</button>' : ''}
      ${inQueue && canSignNow ? '<button class="btn big no-print" id="doc-signlater">稍后再签</button>' : ''}
      ${inQueue && opts.queueLeft ? `<p class="muted small no-print">签完这份，还有 ${opts.queueLeft} 份文件等你签字。</p>` : ''}
      ${state.role === 'worker' && !d.sig_foreman ? '<p class="muted small no-print">工头还没签字，等工头先签了你再签。</p>' : ''}
      ${canMediate ? '<p class="muted small no-print">工人在你身边时，点「工人签字」把手机递给他本人在屏幕上签（给没有智能手机的工人用），签完会注明「工人当面签字（工头设备）」。</p>' : ''}
      ${state.role === 'admin' && d.sig_foreman && !d.sig_worker ? '<p class="muted small no-print">你已签字，等工人那边签字后就是「双方已签」。</p>' : ''}
    </div>`;
  $('#doc-back').onclick = () => go(backPage || (state.role === 'admin' ? 'advances' : 'myadvances'));
  $('#doc-print').onclick = () => printDoc();
  const sb = $('#doc-sign');
  /* 签完原地刷新本单据（同结账证明的规矩）：显示新签名 + 新状态，不自动跳转，
     离开与否由用户自己点「返回」决定（工人端队列流程传 onSigned 的除外）。 */
  const doSign = () => openSignaturePad(state.role === 'admin' ? '工头签字' : '工人签字', `预支单 · ${d.worker_name} · 预支 ${money(d.amount)}`, async img => {
    try {
      if (state.role === 'admin') await api(`/api/admin/advances/${id}/sign`, { method: 'POST', body: JSON.stringify({ image: img }) });
      else await api(`/api/advances/${id}/worker-sign`, { method: 'POST', body: JSON.stringify({ image: img }) });
      toast('签字完成');
      triggerSync('sign');   // 同步触发点 2：签完字顺带同步一次（即发即忘，不挡单据刷新）
      if (state.role === 'worker') { await refreshSignPending(); renderNav(); }
      if (opts && typeof opts.onSigned === 'function') { opts.onSigned(); return; }
      openAdvanceDoc(id, backPage);
    } catch (e) { toast(e.message); }
  });
  if (sb) sb.onclick = doSign;
  const lb = $('#doc-signlater');
  if (lb) lb.onclick = () => {
    if (opts && typeof opts.onSkip === 'function') { opts.onSkip(); return; }
    go(backPage || (state.role === 'admin' ? 'advances' : 'myadvances'));
  };
  /* 工头设备当面签：工人在工头的手机上签，服务器记 sig_worker_via=foreman_device 并留审计 */
  const wb = $('#doc-wsign');
  const doMediate = () => openSignaturePad('工人签字', `预支单 · ${d.worker_name} · 预支 ${money(d.amount)}`, async img => {
    try {
      await api(`/api/admin/advances/${id}/sign-worker`, { method: 'POST', body: JSON.stringify({ image: img }) });
      toast('工人签字完成（当面签）');
      triggerSync('sign');
      if (opts && typeof opts.onSigned === 'function') { opts.onSigned(); return; }
      openAdvanceDoc(id, backPage);
    } catch (e) { toast(e.message); }
  });
  if (wb) wb.onclick = doMediate;
  if (opts && opts.mediateSign && wb) setTimeout(() => { if (document.body && document.body.contains(wb)) doMediate(); }, 90);
}

async function openSettlementDoc(id, backPage, opts) {
  /* v2.0.16：单据本地也能开、能签（数据走本地层，签字落本机/进待补传队列，同步时上传）。
     负数 id = 还没上传的本地单：单据与签字全部走本地层（服务器上还没有这张单）。 */
  const docApi = (p, o) => id < 0 ? apiLocal(p, o) : api(p, o);
  let d;
  try { d = await docApi('/api/documents/settlement/' + id); } catch (e) { toast(e.message); if (opts && typeof opts.onFail === 'function') opts.onFail(); return; }
  const canForeman = state.role === 'admin' && !d.sig_foreman;
  const canWorker = state.role === 'worker' && d.sig_foreman && !d.sig_worker;
  const canMediate = state.role === 'admin' && !d.sig_worker;   // 工人在场：工头递设备让工人当面签（没有智能手机的工人用）
  const canSignNow = state.role === 'admin' ? canForeman : canWorker;
  const gate = !!(opts && opts.gate && canWorker);              // 工人端结账拦截：先看明细，点「签字确认」才掀签字板；不签不能离开
  const inQueue = !!(opts && opts.queue && state.role === 'worker');
  docViewOpen = true;   // 单据页上屏：挡住自动刷新，去留只由「返回」决定
  $('#content').innerHTML = `
    ${gate ? `<div class="gate-banner no-print"><b>工头已经给你结账了</b><br>请核对下面的结账明细，没问题就点「签字确认」签字。<br>签完字才能查看你的记工记录。</div>` : `
    <div class="toolbar no-print"><button class="btn" id="doc-back">← 返回</button><span class="sp"></span>
      <span class="small muted">签字状态：${esc(d.sig_status)} · 发放状态：${esc(d.status)}</span>
      <button class="btn primary" id="doc-print">🖨 打印 / 另存 PDF</button></div>`}
    <div class="card recon doc-sheet">
      <h2 class="recon-title">工资结账证明</h2>
      ${companyName() ? `<div class="recon-sub">${esc(companyName())}</div>` : ''}
      <table class="recon-meta">
        <tr><td>工人姓名：<b>${esc(d.worker_name)}</b></td><td>结算区间：${esc(d.period_start)} ~ ${esc(d.period_end)}</td></tr>
        <tr><td>出勤：<b>${d.days} 天</b></td><td>结账日期：${esc((d.created_at || '').slice(0, 10))}</td></tr>
        ${d.payment_method || d.status === '已发放' ? `<tr><td>支付方式：<b>${payMethodLabel(d.payment_method) || '—'}</b></td><td>${d.status === '已发放' ? `发放时间：${esc((d.paid_at || '').replace('T', ' ').slice(0, 16))}` : '发放状态：待发放'}</td></tr>` : ''}
      </table>
      <div class="doc-lines">
        ${(d.breakdown || []).map(settleBreakdownLine).join('')}
        <div class="st-line st-total"><span>应发合计</span><b class="money">${money(d.gross)}</b></div>
        <div class="st-line"><span>抵扣借支（${d.advances_count} 笔）</span><b class="money">-${money(d.advance_deduction)}</b></div>
        <div class="st-line st-net"><span>实发</span><b class="money">${money(d.net)}</b></div>
      </div>
      <p class="doc-amount">实发金额（大写）：人民币${rmbUpper(d.net)}</p>
      <div class="sig-row">
        ${sigAreaHTML('工头签字', d.sig_foreman, d.sig_foreman_at)}
        ${sigAreaHTML('工人签字', d.sig_worker, d.sig_worker_at, d.sig_worker_via === 'foreman_device' ? '工人当面签字（工头设备）' : '')}
      </div>
      ${canForeman ? '<button class="btn primary big no-print" id="doc-sign">工头签字</button>' : ''}
      ${canWorker ? `<button class="btn primary big no-print" id="doc-sign">${gate ? '签字确认' : '工人签字'}</button>` : ''}
      ${canMediate ? '<button class="btn big no-print" id="doc-wsign">工人签字</button>' : ''}
      ${inQueue && canSignNow && !gate ? '<button class="btn big no-print" id="doc-signlater">稍后再签</button>' : ''}
      ${gate && opts.queueLeft ? `<p class="muted small no-print">签完这份，还有 ${opts.queueLeft} 份文件等你签字。</p>` : ''}
      ${inQueue && opts.queueLeft ? `<p class="muted small no-print">签完这份，还有 ${opts.queueLeft} 份文件等你签字。</p>` : ''}
      ${state.role === 'worker' && !d.sig_foreman ? '<p class="muted small no-print">工头还没签字，等工头先签了你再签。</p>' : ''}
      ${canMediate ? '<p class="muted small no-print">工人在你身边时，点「工人签字」把手机递给他本人在屏幕上签（给没有智能手机的工人用），签完会注明「工人当面签字（工头设备）」。</p>' : ''}
      ${state.role === 'admin' && d.sig_foreman && !d.sig_worker ? '<p class="muted small no-print">你已签字，等工人那边签字后就是「双方已签」。</p>' : ''}
    </div>`;
  const bb = $('#doc-back'); if (bb) bb.onclick = () => go(backPage || (state.role === 'admin' ? 'settlements' : 'mysettlements'));
  const pb = $('#doc-print'); if (pb) pb.onclick = () => printDoc();
  const sb = $('#doc-sign');
  /* 签完字的去向（v2.0.9 定版）：原地刷新本单据——重新拉一遍、把刚签的签名图和新状态
     渲染出来，人还停在这张单据上，绝不自动跳转；什么时候离开、回哪个页面，由用户
     自己点「返回」决定（工人端拦截/队列流程传了 onSigned 的除外，那边签完要接下一份）。 */
  const doSign = () => openSignaturePad(state.role === 'admin' ? '工头签字' : '工人签字', `结账证明 · ${d.worker_name} · 实发 ${money(d.net)}`, async img => {
    try {
      if (state.role === 'admin') await docApi(`/api/admin/settlements/${id}/sign`, { method: 'POST', body: JSON.stringify({ image: img }) });
      else await docApi(`/api/settlements/${id}/worker-sign`, { method: 'POST', body: JSON.stringify({ image: img }) });
      toast('签字完成');
      triggerSync('sign');   // 同步触发点 2：签完字顺带同步一次（即发即忘，不挡单据刷新）
      if (state.role === 'worker') { await refreshSignPending(); renderNav(); }
      if (opts && typeof opts.onSigned === 'function') { opts.onSigned(); return; }
      openSettlementDoc(id, backPage);
    } catch (e) { toast(e.message); }
  });
  if (sb) sb.onclick = doSign;
  const lb = $('#doc-signlater');
  if (lb) lb.onclick = () => {
    if (opts && typeof opts.onSkip === 'function') { opts.onSkip(); return; }
    go(backPage || (state.role === 'admin' ? 'settlements' : 'mysettlements'));
  };
  /* 工头设备当面签：工人在工头的手机上签，服务器记 sig_worker_via=foreman_device 并留审计 */
  const wb = $('#doc-wsign');
  const doMediate = () => openSignaturePad('工人签字', `结账证明 · ${d.worker_name} · 实发 ${money(d.net)}`, async img => {
    try {
      await docApi(`/api/admin/settlements/${id}/sign-worker`, { method: 'POST', body: JSON.stringify({ image: img }) });
      toast('工人签字完成（当面签）');
      triggerSync('sign');
      if (opts && typeof opts.onSigned === 'function') { opts.onSigned(); return; }
      openSettlementDoc(id, backPage);
    } catch (e) { toast(e.message); }
  });
  if (wb) wb.onclick = doMediate;
  if (opts && opts.mediateSign && wb) setTimeout(() => { if (document.body && document.body.contains(wb)) doMediate(); }, 90);
}

/* ================= 工人待签字：结账拦截 + 预支单弹窗 =================
   用户原话（v2.0.6 纠正）：「我说的工人端弹窗不是弹签字，而是给他结账明细，然后有个
   签字按钮，点进去就签字了；不签字不能看自己数据，一直显示结账的明细。」
   - 结账证明 = 拦截（gate）：工人一打开 App（登录后、打开自己的页面先拉到新单子、
     或离线时镜像里已有待签单）就顶出结账明细整页，页面上只有一个「签字确认」按钮，点它才掀签字板；
     没签完之前：没有返回/关闭按钮、导航（go/个人中心/退出）一律拒绝、安卓返回键被
     history 陷阱拦下、自动刷新不许冲掉这一页 —— 他看不到自己的任何数据。
     签完一份自动顶下一份，全部签完才解锁回「我的记录」。
   - 预支单 = 明细弹窗（不拦截）：同样先看明细、点「签字」才掀板，但留「稍后再签」
     （本次启动内不再弹预支单，下次打开继续；结账单不受这个开关影响，永远先于预支单）。
   - 队列顺序：结账证明（拦截）永远在前，预支单在后。
   - 工头、纯本地/未登录模式永不触发；拦截在服务器模式与镜像模式（离线、本机
     镜像数据）下都成立，工人离线签的字进待补传队列、联网同步时上传；
     身份失效（退出/被顶/过期）时由 clearIdentity 一并解除。
   状态只存内存（不落盘），所以「下次打开继续拦/继续弹」天然成立。 */
let sigPopSeen = {};            // 本次启动已展示过的单子 key（'a12' = 预支单 12，'s3' = 结账证明 3）
let sigPopQueue = [];           // 排队等展示的单子
let sigPopPresenting = false;   // 队列里的一份单子正在展示
let sigPopDismissed = false;    // 本次启动点了「稍后再签」（只对预支单生效）
let sigGate = null;             // 正在拦截的结账证明 { id }；非空 = 工人被锁在结账明细页

function sigGateActive() { return !!sigGate; }

/* 拦截中拒绝离开（导航/个人中心/退出共用）：拦下返回 true 并给一句提示 */
function sigGateRefuseNav() {
  if (!sigGate) return false;
  toast('有结账单等你签字确认，签完才能查看你的数据', 2600);
  return true;
}

/* 安卓返回键陷阱：拦截页 arm 一格 history，系统返回触发 popstate 时再 arm 一格、
   人留在原地（WebView 里 onBackPressed 走 webView.goBack，正好落进这个陷阱；
   file:// 下 pushState 个别机型会抛错，那就静默降级——重开 App 仍会重新拦截）。 */
function armSigGateTrap() {
  try { history.pushState({ jgSigGate: 1 }, '', location.href); } catch (e) {}
}
window.addEventListener('popstate', () => {
  if (sigGate) { armSigGateTrap(); toast('有结账单等你签字确认，签完才能查看你的数据', 2000); }
});

function pendingSigItems(d) {
  const out = [];
  ((d && d.settlements) || []).forEach(s => out.push({ kind: 'settlement', id: s.id, key: 's' + s.id }));
  ((d && d.advances) || []).forEach(a => out.push({ kind: 'advance', id: a.id, key: 'a' + a.id }));
  return out;
}

function sigPopBlocked() {
  if ((state.local && !state.offlineAuto) || state.role !== 'worker' || !state.token) return true;
  if (sigGate || sigPopPresenting) return true;
  if (typeof document !== 'undefined' && document.hidden) return true;
  if (typeof sigPad !== 'undefined' && sigPad) return true;
  if (viewRefreshBlocked()) return true;
  return false;
}

function offerPendingSignatures(items) {
  (items || []).forEach(it => {
    if (sigPopSeen[it.key]) return;
    if (sigPopQueue.some(q => q.key === it.key)) return;
    sigPopQueue.push(it);
  });
  presentNextSig();
}

function presentNextSig() {
  if (sigPopBlocked()) return;
  let it = null;
  while (sigPopQueue.length) {
    const cand = sigPopQueue.shift();
    if (cand.kind === 'advance' && sigPopDismissed) { sigPopSeen[cand.key] = true; continue; }   // 预支单被「稍后再签」压住：本启动内跳过
    it = cand; break;
  }
  if (!it) return;
  sigPopSeen[it.key] = true;
  sigPopPresenting = true;
  const left = sigPopQueue.filter(q => q.kind !== 'advance' || !sigPopDismissed).length;
  if (it.kind === 'settlement') {
    /* 结账证明：进入拦截模式——明细整页 + 「签字确认」，无跳过、无关闭 */
    sigGate = { id: it.id };
    armSigGateTrap();
    openSettlementDoc(it.id, 'myrecords', { gate: true, queueLeft: left,
      onSigned: () => { sigGate = null; sigPopPresenting = false; afterSigPopStep(); },
      onFail: () => { sigGate = null; delete sigPopSeen[it.key]; sigPopPresenting = false; presentNextSig(); } });
  } else {
    /* 预支单：明细弹窗——点「签字」掀板，可「稍后再签」（只压预支单） */
    openAdvanceDoc(it.id, 'myrecords', { queue: true, queueLeft: left,
      onSigned: () => { sigPopPresenting = false; afterSigPopStep(); },
      onSkip: () => {
        sigPopDismissed = true;
        sigPopQueue = sigPopQueue.filter(q => q.kind !== 'advance');
        sigPopPresenting = false;
        afterSigPopStep();
      },
      onFail: () => { sigPopPresenting = false; presentNextSig(); } });
  }
}

/* 一份单子处理完（签完/跳过）后走下一步：还有排队的接着顶（含下一张结账拦截），
   队列空了且不在拦截中才放行回「我的记录」。 */
function afterSigPopStep() {
  presentNextSig();
  if (!sigPopPresenting && !sigGate) go('myrecords');
}

/* 查一次待签字并把没弹过的排进队列（App 启动、登录成功、工人打开自己的页面
   先拉新数据后都会调；v2.0.16 起镜像模式也查——待签清单从本机镜像算，离线照样拦截） */
async function checkPendingSignatures() {
  if ((state.local && !state.offlineAuto) || state.role !== 'worker' || !state.token) return;
  let d;
  try { d = await api('/api/my/pending-signatures'); } catch (e) { return; }
  state.signPending = (d && d.count) || 0;
  offerPendingSignatures(pendingSigItems(d));
}

/* ---- 工人待签字 ---- */
VIEWS.signatures = async () => {
  await pullFirst();   // 同步触发点 3：先拉新数据再渲染（新到的单子别漏）
  let d = { advances: [], settlements: [], count: 0 };
  try { d = await api('/api/my/pending-signatures'); cacheSet('pending_signatures', d); }
  catch (e) { d = cacheGet('pending_signatures') || d; }
  state.signPending = d.count || 0; renderNav();
  $('#content').innerHTML = `
    <div class="card"><h3>待我签字的文件（${d.count || 0}）</h3>
      ${(d.advances || []).map(a => `<div class="rec-row">
        <div class="rec-l1"><b>预支单</b><span class="rec-site">${esc(a.date)}</span><span class="sp"></span><span class="rec-amt money">${money(a.amount)}</span></div>
        <div class="rec-l2"><span class="rec-sub">${esc(a.note || '预支')}</span><span class="sp"></span><button class="btn sm primary" data-adoc="${a.id}">查看并签字</button></div>
      </div>`).join('')}
      ${(d.settlements || []).map(s => `<div class="rec-row">
        <div class="rec-l1"><b>结账证明</b><span class="rec-site">${esc(s.period_start)} ~ ${esc(s.period_end)}</span><span class="sp"></span><span class="rec-amt money">${money(s.net)}</span></div>
        <div class="rec-l2"><span class="rec-sub">实发金额</span><span class="sp"></span><button class="btn sm primary" data-sdoc="${s.id}">查看并签字</button></div>
      </div>`).join('')}
      ${d.count ? '' : '<p class="muted">暂时没有等你签字的单子。工头开好单子并签完字后，这里就会出现。</p>'}
    </div>`;
  $$('#content [data-adoc]').forEach(b => b.onclick = () => openAdvanceDoc(+b.dataset.adoc, 'signatures'));
  $$('#content [data-sdoc]').forEach(b => b.onclick = () => openSettlementDoc(+b.dataset.sdoc, 'signatures'));
};

/* ---- 结算 ---- */
let settlePrefill = null;   // 从「结算情况」未结账名单点进来时带上 {worker_id, start, end}
function settleBreakdownLine(g) {
  const qtyUnit = { '按天': '天', '按时': '小时', '计件': '件', '包月': '个月' }[g.pay_type] || '';
  const name = g.pay_type === '计件' && g.piece_item_name ? `计件·${esc(g.piece_item_name)}` : g.pay_type;
  return `<div class="st-line"><span>${name}：${money(g.unit_price)} × ${fmtQty(g.qty)} ${qtyUnit}</span><b class="money">${money(g.amount)}</b></div>`;
}
/* 选中工人的默认结算区间：有未结记录就用「最早未结 → 最晚未结」，保证一打开看到的正是能结的全部；
   没有未结记录才退回本月 1 号 → 今天。 */
function settleDefaultRange(un, workerId) {
  const w = ((un && un.workers) || []).find(x => x.worker_id === +workerId);
  if (w && w.earliest && w.latest) return { start: w.earliest, end: w.latest };
  return { start: `${monthStr()}-01`, end: todayStr() };
}

/* 预览响应规范化：字段万一不齐（旧缓存页/异常形状）也不许把明细区留成空白 */
function normalizePreview(raw) {
  const p = { ...(raw || {}),
    records: raw && Array.isArray(raw.records) ? raw.records : [],
    advances: raw && Array.isArray(raw.advances) ? raw.advances : [],
    breakdown: raw && Array.isArray(raw.breakdown) ? raw.breakdown : [] };
  if (p.days === undefined || p.days === null) p.days = new Set(p.records.map(r => r.date)).size;
  return p;
}

/* 待结明细区（纯渲染）：有记录才出数字；没有就出明确空状态，绝不残留上一个人的数字。
   fullySettled=true（这个工人压根没有未结记录）时用大空状态「该工人已全部结清」。 */
function settlePendingHTML(p, fullySettled) {
  if (p.records.length) return `
    <div class="st-sum">
      <p class="st-days">出勤 <b>${p.days} 天</b> · 可结算记录 <b>${p.records.length}</b> 条</p>
      ${p.breakdown.map(settleBreakdownLine).join('')}
      <div class="st-line st-total"><span>应发合计</span><b class="money">${money(p.gross)}</b></div>
      <div class="st-line"><span>借支自动抵扣（${p.advances.length} 笔）</span><b class="money">-${money(p.advance_deduction)}</b></div>
      <div class="st-line st-net"><span>实发</span><b class="money">${money(p.net)}</b></div>
    </div>`;
  if (fullySettled) return `<div class="st-empty st-clear"><b>该工人已全部结清</b><br>
    <span class="muted small">没有未结账的记录了。他结过的单子在上面的「已结账」里。</span></div>`;
  return `<div class="st-empty"><b>这段时间没有可结算的记录</b><br>
    <span class="muted small">可能这段时间的记工还没通过审核，或者不在这个时间段里。换个时间段再看。</span></div>`;
}

/* 已结账条（纯渲染）：只列选中工人自己的结算单，灰色次要样式，和待结明细一眼分清 */
function settleStripHTML(list, workerId, workerName) {
  const mine = (list || []).filter(s => s.worker_id === +workerId);
  if (!mine.length) return `<div class="st-strip"><div class="st-strip-title">已结账 · ${esc(workerName || '')}</div>
    <p class="muted small" style="margin:4px 0 0">还没有结过账。</p></div>`;
  return `<div class="st-strip"><div class="st-strip-title">已结账 · ${esc(workerName || '')}（${mine.length} 张）</div>
    ${mine.map(s => `<div class="st-strip-row">
      <span class="st-strip-id">#${s.id}</span>
      <span class="small">${s.period_start} ~ ${s.period_end}</span>
      <span class="sp"></span>
      <span>实发 <b class="money">${money(s.net)}</b></span>
      <span class="small muted">${esc(s.status || '')}${payMethodLabel(s.payment_method) ? ' · ' + payMethodLabel(s.payment_method) : ''}${s.sig_status && s.sig_status !== '未开单' ? ' · ' + esc(s.sig_status) : ''}${s.sync_conflict ? ' · 同步冲突' : (s.local_pending ? ' · 待同步' : '')}</span>
      <button class="btn sm" data-sdoc="${s.id}">结账证明</button>
      ${s.sig_status === '待工人签字' ? `<button class="btn sm primary" data-wsign="${s.id}">工人签字</button>` : ''}
    </div>`).join('')}</div>`;
}

/* 现金提醒弹窗（结算 v2.0.6 起的规矩，v2.0.19 抽成共用，借支也走它）：弹窗上锁
   （modalLock，✕ 和点遮罩都关不掉），「知道了」按钮前 3 秒点不动（按钮上倒数
   3、2、1，逼着把提醒看完），提醒永不自动消失，只有亲手点「知道了」才关窗并
   继续（onOk）。文案由调用方按场景传制式两行。 */
function showCashWarning(lines, onOk) {
  modalLock = true;   // 提醒期间：✕ / 点遮罩都关不掉，只能点「知道了」
  openModal('提醒', `
    ${lines.map(t => `<p style="font-size:18px;line-height:1.5"><b>${t}</b></p>`).join('')}
    <div class="toolbar" style="margin-top:16px"><button class="btn primary big" id="pay-warn-ok" disabled>知道了（3）</button></div>`);
  const okBtn = $('#pay-warn-ok');
  okBtn.disabled = true;   // markup 里已带 disabled，这里再明确设一次属性，状态不含糊
  let left = 3, done = false;
  const iv = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(iv);
      okBtn.disabled = false;
      okBtn.textContent = '知道了';
    } else {
      okBtn.textContent = `知道了（${left}）`;
    }
  }, 1000);
  okBtn.onclick = () => {
    if (done || okBtn.disabled) return;   // 倒数没走完点不动；走完后也只生效一次
    done = true;
    clearInterval(iv);
    modalLock = false;
    closeModal();
    if (typeof onOk === 'function') onOk();
  };
}

/* 生成结算单：先选结账方式（转账/现金），方式随单生成、记在结算单上（结账证明和
   列表都显示「支付方式」）。选现金 → 单子生成后立刻弹提醒（showCashWarning，
   制式文案两行：「现金结算须全程录像，影像资料留存备查」「须同步形成纸质结算
   记录，双方签字确认存档」）。选转账 → 不弹提醒，直接完成。
   生成成功后的去向由调用方的 onCreated 决定：结算页传的回调会先刷新结算页，再自动
   打开新单的结账证明「明细页」（v2.0.9 口径：不自动掀签字板，但明细自动摆出来、
   签字入口就在明细里手点；详见 VIEWS.settlements 生成钮处的注释）。 */
function generateSettlementFlow(body, onCreated) {
  const create = method => api('/api/admin/settlements', { method: 'POST', body: JSON.stringify({ ...body, payment_method: method }) });
  openModal('选择结账方式', `
    <p>生成后，这些记工会被锁定为已结算。这笔工资怎么结给工人？</p>
    <div class="toolbar" style="margin-top:14px">
      <button class="btn primary big" id="gen-transfer">转账结账</button>
      <button class="btn big" id="gen-cash">现金结账</button>
    </div>`);
  $('#gen-transfer').onclick = async () => {
    try {
      const r = await create('transfer');
      closeModal();
      if (typeof onCreated === 'function') onCreated(r);
    } catch (e) { toast(e.message); }
  };
  $('#gen-cash').onclick = async () => {
    let r;
    try { r = await create('cash'); } catch (e) { toast(e.message); return; }
    showCashWarning(['现金结算须全程录像，影像资料留存备查', '须同步形成纸质结算记录，双方签字确认存档'],
      () => { if (typeof onCreated === 'function') onCreated(r); });
  };
}

/* 本机还没上传的本地结算单（待同步/冲突）行：只存在于本机 ldb 里，
   服务器列表里没有——页面在服务器模式下也要把它们并出来，不然工头联网时
   反而看不见自己离线结的账。行形状与结算列表一致（id = 负数本地 id）。 */
function localSettlementRows(workerServerId) {
  try {
    const db = ldb();
    const rows = [];
    for (const s of (db.settlements || [])) {
      if (s.server_id || (!s.local_pending && !s.sync_conflict)) continue;
      const w = db.workers.find(x => x.id === s.worker_id);
      if (workerServerId && (!w || w.server_id !== workerServerId)) continue;
      rows.push({ ...s, id: s.id, worker_name: w ? w.name : '' });
    }
    return rows;
  } catch (e) { return []; }
}
/* 删除一张本地结算单（同步冲突后工头核对完的收尾）：解锁它锁住的记工/借支。
   只动本机数据，服务器上的版本分毫不动。 */
function deleteLocalSettlementById(localId) {
  const db = ldb();
  const s = (db.settlements || []).find(x => x.id === +localId && !x.server_id);
  if (!s) throw new Error('本地单不存在');
  for (const r of db.records) if (r.settlement_id === s.id) { r.settlement_id = null; if (r.status === '已结算') r.status = '已通过'; delete r.dirty; }
  for (const a of db.advances) if (a.settlement_id === s.id) { a.settlement_id = null; delete a.dirty; }
  db.settlements = db.settlements.filter(x => x !== s);
  saveLdb(db);
  try { updateSyncUI(); } catch (e) {}
  return { ok: true };
}

/* 分页拉结算单（瘦身行：不带明细本体）——已结账条与结算情况页共用。
   workerId > 0 时只拉该工人的；分页跟到底（总数以服务器 total 为准）。
   服务器模式下再并上本机的本地单（见 localSettlementRows）；本地模式下
   api 已返回全量（含本地行），不重复并。 */
async function fetchSettlementsPaged(workerId) {
  const out = [];
  let off = 0;
  for (let g = 0; g < 50; g++) {
    const qs = new URLSearchParams({ limit: 200, offset: off });
    if (workerId) qs.set('worker_id', workerId);
    const r = await api('/api/settlements?' + qs);
    const items = (r && r.items) || [];
    out.push(...items);
    off += items.length;
    if (!items.length || off >= ((r && r.total) || 0)) break;
  }
  if (!state.local) out.unshift(...localSettlementRows(workerId || 0));
  return out;
}


VIEWS.settlements = async () => {
  /* v2.0.16：本地模式走同一套完整结算页（api 自动路由到本地数据层）——
     本地生成、签字、发放，云端只在同步时收数据。不再有「离线只读」分支。 */
  const gen = _viewGen;                    // 本趟渲染的代数：切走后迟到的回填全部作废
  const alive = () => gen === _viewGen;
  await loadBase();
  const pf = settlePrefill; settlePrefill = null;
  /* 渐进渲染（v2.0.10 提速）：先出壳（表单 + 各区占位），未结名单 / 已结账条 /
     待结明细 / 历史各自回来各自刷，不再整页等所有接口。工人选择同时驱动三处：
     待结明细、已结账条、下面的结算单历史（选谁只看谁的；「全部工人」只看历史）。 */
  let un = { workers: [], total: 0, record_count: 0 };
  let unReadyResolve;
  const unReady = new Promise(res => { unReadyResolve = res; });
  const unsettledOf = wid => ((un && un.workers) || []).find(x => x.worker_id === +wid) || null;
  let stripList = [];
  let userTouched = false;
  const HIST_PAGE = 50;
  const hist = { rows: [], total: 0, seq: 0 };
  const curWid = () => { const el = $('#st-worker'); return el ? (+el.value || 0) : 0; };
  const initWid = pf ? pf.worker_id : '';
  const initRange = pf ? { start: pf.start, end: pf.end } : { start: monthStr() + '-01', end: todayStr() };
  $('#content').innerHTML = `
    <div class="card"><h3>生成结算单（工资条）</h3>
      <div class="form-grid">
        <label>工人<select id="st-worker"><option value="">全部工人</option>${workerOptions(initWid)}</select></label>
        <label>开始日期<input id="st-start" type="date" value="${initRange.start}"></label>
        <label>结束日期<input id="st-end" type="date" value="${initRange.end}"></label>
      </div>
      <div id="st-strip"></div>
      <div id="st-result"><p class="muted">加载中…</p></div>
      <div class="toolbar"><button class="btn primary${initWid ? '' : ' hidden'}" id="st-gen">生成结算单</button>
        <span class="muted small">点工人名字就直接算出明细，不用再点预览。</span></div>
    </div>
    <div class="card"><h3>结算单历史</h3>
      <p class="muted small" id="st-hist-count">加载中…</p>
      <div class="table-wrap"><table id="st-history"></table></div>
      <div id="st-hist-more" style="margin-top:10px"></div>
    </div>`;
  const historyHTML = () => `
      <tr><th>编号</th><th>工人</th><th>时段</th><th>应发</th><th>扣借支</th><th>实发</th><th>状态</th><th></th></tr>
      ${hist.rows.map(s => `<tr><td>#${s.id}</td><td>${esc(s.worker_name)}</td><td class="small">${s.period_start} ~ ${s.period_end}</td>
        <td class="money">${money(s.gross)}</td><td class="money">-${money(s.advance_deduction)}</td><td class="money">${money(s.net)}</td>
        <td>${s.status === '已发放' ? '<span class="tag ok">已发放</span>' : '<span class="tag pend">待发放</span>'} ${sigTag(s.sig_status)}${payMethodLabel(s.payment_method) ? `<span class="small muted"> · ${payMethodLabel(s.payment_method)}</span>` : ''}${s.sync_conflict ? '<span class="tag bad">同步冲突</span>' : (s.local_pending ? '<span class="tag pend">待同步</span>' : '')}${s.sync_conflict ? `<div class="small" style="color:#c0392b">${esc(s.sync_conflict)}</div>` : ''}</td>
        <td><div class="row-actions"><button class="btn sm" data-view="${s.id}">明细</button><button class="btn sm" data-sdoc="${s.id}">结账证明</button>${s.sig_status === '待工人签字' ? `<button class="btn sm primary" data-wsign="${s.id}">工人签字</button>` : ''}${s.status !== '已发放' ? `<button class="btn sm primary" data-pay="${s.id}">标记已发放</button>` : ''}${s.sync_conflict ? `<button class="btn sm danger" data-delocal="${s.id}">删除本地单</button>` : ''}</div></td></tr>`).join('') || `<tr><td colspan="8" class="muted">${curWid() ? '这个工人还没有结算单' : '暂无结算单'}</td></tr>`}`;
  const renderHistory = () => {
    if (!alive() || !$('#st-history')) return;   // 页面已切走：子元素不在了，写了必抛错，直接作废
    $('#st-history').innerHTML = historyHTML();
    const w = state.workers.find(x => x.id === curWid());
    $('#st-hist-count').textContent = curWid()
      ? `${w ? w.name : ''} 的结算单 · 共 ${hist.total} 张`
      : `共 ${hist.total} 张`;
    $('#st-hist-more').innerHTML = hist.rows.length < hist.total
      ? `<button class="btn" id="st-more">加载更多（已显示 ${hist.rows.length} / 共 ${hist.total} 张）</button>` : '';
    const mb = $('#st-more');
    if (mb) mb.onclick = () => loadHistory(true);
    bindHistory();
  };
  /* 历史跟着工人选择走：选谁只拉谁的（服务器 worker_id 过滤 + 分页），换人从第一页重拉 */
  const loadHistory = async append => {
    const my = ++hist.seq;
    const qs = new URLSearchParams({ limit: HIST_PAGE, offset: append ? hist.rows.length : 0 });
    if (curWid()) qs.set('worker_id', curWid());
    let r;
    try { r = await api('/api/settlements?' + qs); }
    catch (e) { const hc = $('#st-hist-count'); if (my === hist.seq && hc && alive()) hc.textContent = '历史没拉出来，检查网络后切一下工人再试'; return; }
    if (my !== hist.seq) return;
    hist.total = (r && r.total) || 0;
    hist.rows = append ? hist.rows.concat((r && r.items) || []) : ((r && r.items) || []);
    if (!append && !state.local) {
      /* 服务器模式下并上本机待同步/冲突的本地单（本地模式 api 已含，不重复） */
      const locals = localSettlementRows(curWid());
      if (locals.length) { hist.rows = [...locals, ...hist.rows]; hist.total += locals.length; }
    }
    renderHistory();
  };
  const bindHistory = () => {
    $$('#st-history [data-pay]').forEach(b => b.onclick = async () => {
      try {
        /* 负数 id = 本地单：发放标记走本地层（联网时它还没上传，不能打服务器） */
        if (+b.dataset.pay < 0) await apiLocal(`/api/admin/settlements/${b.dataset.pay}/pay`, { method: 'POST', body: '{}' });
        else await api(`/api/admin/settlements/${b.dataset.pay}/pay`, { method: 'POST', body: '{}' });
        toast('已标记发放'); go('settlements');
      } catch (e) { toast(e.message); }
    });
    /* 同步冲突的本地单：工头核对完服务器版本后手动删本地这张，锁住的记工/借支回到未结算 */
    $$('#st-history [data-delocal]').forEach(b => b.onclick = async () => {
      if (!await confirmAction({ title: '删除本地结算单', body: '这张本地结算单和服务器对不上。删掉后，它锁住的记工和借支会回到未结算状态（服务器上的版本不受影响）。确定删除本地这张？' })) return;
      try { deleteLocalSettlementById(b.dataset.delocal); toast('本地单已删除'); go('settlements'); } catch (e) { toast(e.message); }
    });
    $$('#st-history [data-sdoc], #st-strip [data-sdoc]').forEach(b => b.onclick = () => openSettlementDoc(+b.dataset.sdoc, 'settlements'));
    $$('#st-history [data-wsign], #st-strip [data-wsign]').forEach(b => b.onclick = () => openSettlementDoc(+b.dataset.wsign, 'settlements', { mediateSign: true }));
    $$('#st-history [data-view]').forEach(b => b.onclick = async () => {
      /* 明细点开时现取单据（列表行已瘦身、不带明细本体）；负数 id = 本地单，走本地层 */
      let s;
      try { s = +b.dataset.view < 0 ? await apiLocal('/api/documents/settlement/' + b.dataset.view) : await api('/api/documents/settlement/' + b.dataset.view); }
      catch (e) { toast(e.message); return; }
      openModal(`结算单 #${s.id} · ${esc(s.worker_name)}`, `
        <p class="muted small">${s.period_start} ~ ${s.period_end}</p>
        <div class="table-wrap"><table><tr><th>日期</th><th>工地</th><th>方式</th><th>数量×单价</th><th>金额</th></tr>
        ${s.items.map(i => `<tr><td>${i.date}</td><td>${esc(i.site_name || '—')}</td><td>${i.pay_type}${i.piece_item_name ? '·' + esc(i.piece_item_name) : ''}</td><td>${i.quantity}×${i.unit_price}</td><td class="money">${money(i.amount)}</td></tr>`).join('')}</table></div>
        <p>应发 <b class="money">${money(s.gross)}</b> · 扣借支 <b class="money">${money(s.advance_deduction)}</b> · 实发 <b class="money">${money(s.net)}</b> · ${s.status}</p>`);
    });
  };
  const renderStrip = () => {
    if (!alive() || !$('#st-strip')) return;
    const w = state.workers.find(x => x.id === curWid());
    $('#st-strip').innerHTML = curWid() ? settleStripHTML(stripList, curWid(), w ? w.name : '') : '';
    bindHistory();
  };
  const refreshStrip = async () => {
    const wid = curWid();
    stripList = wid ? await fetchSettlementsPaged(wid) : [];
    renderStrip();
  };
  /* 点谁算谁：工人或时间段一变就自动拉明细（带序号防竞态，旧响应不许盖新画面）。
     「全部工人」时没有可生成对象：明细区只给提示、生成钮藏起来，历史照常看全员。 */
  let seq = 0, cur = null;
  const loadPending = async () => {
    const my = ++seq;
    await unReady;
    if (my !== seq || !alive() || !$('#st-worker')) return;
    const wid = $('#st-worker').value, s = $('#st-start').value, e = $('#st-end').value;
    if (!wid) {
      cur = null;
      renderStrip();
      $('#st-result').innerHTML = `<div class="st-empty"><b>先选一个工人，这里显示他的账</b><br>
        <span class="muted small">选好工人就自动算出他没结清的明细；下面的结算单历史先看着全员的。</span></div>`;
      $('#st-gen').classList.add('hidden');
      return;
    }
    $('#st-gen').classList.remove('hidden');
    renderStrip();
    $('#st-result').innerHTML = '<p class="muted">加载中…</p>';
    try {
      const raw = await api(`/api/admin/settlements/preview?worker_id=${wid}&start=${s}&end=${e}`);
      if (my !== seq || !alive()) return;
      cur = normalizePreview(raw);
      try {
        $('#st-result').innerHTML = settlePendingHTML(cur, !unsettledOf(wid));
      } catch (err) {
        $('#st-result').innerHTML = `<p class="err">明细显示出错：${esc(err.message || err)}</p>`;
        toast('明细显示出错：' + (err.message || err), 3200);
      }
    } catch (err) {
      if (my !== seq || !alive()) return;
      cur = null;
      const res = $('#st-result');
      if (res) res.innerHTML = `<p class="err">明细没拉出来：${esc(err.message || err)}</p>`;
    }
    bindHistory();
  };
  let debounce = null;
  const loadSoon = () => { clearTimeout(debounce); debounce = setTimeout(loadPending, 400); };
  $('#st-worker').addEventListener('change', async () => {
    userTouched = true;
    await unReady;
    /* 换人先把区间拨到他的未结跨度，再算明细 —— 保证看到的正是能给他结的账；
       历史与已结账条也跟着换人（从第一页重拉） */
    if (curWid()) {
      const r = settleDefaultRange(un, curWid());
      $('#st-start').value = r.start; $('#st-end').value = r.end;
    }
    refreshStrip();
    loadHistory(false);
    loadPending();
  });
  $('#st-start').addEventListener('change', loadSoon);
  $('#st-end').addEventListener('change', loadSoon);
  $('#st-start').addEventListener('input', loadSoon);
  $('#st-end').addEventListener('input', loadSoon);
  $('#st-gen').onclick = async () => {
    /* 生成永远作用于「当前显示的这一套」：先按眼前选择重拉一遍，数字对上了才生成 */
    let p;
    try {
      p = normalizePreview(await api(`/api/admin/settlements/preview?worker_id=${$('#st-worker').value}&start=${$('#st-start').value}&end=${$('#st-end').value}`));
    } catch (e) { toast(e.message); return; }
    cur = p;
    $('#st-result').innerHTML = settlePendingHTML(p, !unsettledOf($('#st-worker').value));
    if (!p.records.length) { toast('这个工人在这段时间没有可结算的记录，换个工人或时间段再试', 3800); return; }
    /* 选结账方式（转账/现金）才真正生成；选现金时生成后先弹录像提醒（看满 3 秒手点关闭）。
       生成成功后自动打开新单的「结账证明」明细页（区间/天数/单价明细/应发/抵扣/实发+
       大写/支付方式/双方签字区都在里面），但绝不自动掀签字板——签字只能在单据里手点
       「工头签字 / 工人签字」才打开签字板。口径（v2.0.9 修正）：用户说「结账时候不要
       自动弹签名」指的是别直接弹签字板；又说「生成结算单没有明细和签字了」，要的是
       生成后先把明细摆出来、签字入口就在明细里。从单据返回即回结算页（整页重拉，
       已结账条自然是最新）。结算情况「去结账」预填也走这里，待遇相同。 */
    generateSettlementFlow(
      { worker_id: +$('#st-worker').value, period_start: $('#st-start').value, period_end: $('#st-end').value },
      async r => {
        toast(r.id > 0 ? `结算单 #${r.id} 已生成，实发 ${money(r.net)}` : `结算单已生成（存在本机，同步后上传），实发 ${money(r.net)}`);
        /* 先原地刷新：新单进「已结账」条与历史，待结区翻成结清状态（单据万一没拉出来也停在最新结算页） */
        un = await api('/api/admin/settlements/unsettled');
        const rr = settleDefaultRange(un, $('#st-worker').value);
        $('#st-start').value = rr.start; $('#st-end').value = rr.end;
        await refreshStrip();
        await loadHistory(false);
        await loadPending();
        /* 再自动打开新单的结账证明（只看明细，不掀签字板） */
        openSettlementDoc(r.id, 'settlements');
      });
  };
  /* 启动（渐进）：历史先按当前选择拉第一页（与未结名单并行，不互相等）；
     未结名单回来后，若用户还没抢先操作且没有预填，默认选中第一个有未结账的
     工人（其次名单第一个），把区间拨到他的未结跨度并补齐明细/已结账条/历史。 */
  loadHistory(false);
  refreshStrip();
  loadPending();
  (async () => {
    try { un = await api('/api/admin/settlements/unsettled'); } catch (e) { /* 保持空名单：明细区会提示拉取失败 */ }
    unReadyResolve();
    if (!userTouched && !pf) {
      const firstUnsettled = (un.workers || [])[0];
      const defWid = firstUnsettled ? firstUnsettled.worker_id
        : (state.workers.find(w => w.active) || state.workers[0] || {}).id || '';
      if (defWid && +defWid !== curWid()) {
        $('#st-worker').value = String(defWid);
        const r = settleDefaultRange(un, defWid);
        $('#st-start').value = r.start; $('#st-end').value = r.end;
        refreshStrip();
        loadHistory(false);
        loadPending();
      }
    }
  })();
};

/* ---- 结算情况：已结账 / 未结账总览 ---- */
VIEWS.settleStatus = async () => {
  const gen = _viewGen;
  const [done, un] = await Promise.all([
    fetchSettlementsPaged(0),
    api('/api/admin/settlements/unsettled'),
  ]);
  if (gen !== _viewGen) return;   // 等待期间已切走：别拿旧页面的整页 HTML 盖新页面
  $('#content').innerHTML = `
    <div class="card"><h3>未结账（${un.workers.length} 人 · ${un.record_count} 条 · 共 ${money(un.total)}）</h3>
      ${un.workers.length ? `<div class="table-wrap"><table>
        <tr><th>工人</th><th>未结记录</th><th>未结金额</th><th>最早未结</th><th></th></tr>
        ${un.workers.map(w => `<tr><td><b>${esc(w.worker_name)}</b></td><td>${w.record_count} 条</td>
          <td class="money">${money(w.total)}</td><td class="small">${w.earliest}</td>
          <td><button class="btn sm primary" data-settle="${w.worker_id}" data-start="${w.earliest}" data-end="${w.latest}">去结账</button></td></tr>`).join('')}
      </table></div>` : '<p class="muted small">所有工人的账都结清了。</p>'}
    </div>
    <div class="card"><h3>已结账（${done.length} 张结算单）</h3>
      ${done.length ? `<div class="table-wrap"><table>
        <tr><th>工人</th><th>结算区间</th><th>应发</th><th>抵扣借支</th><th>实发</th><th>状态</th><th>结账日期</th><th></th></tr>
        ${done.map(s => `<tr><td><b>${esc(s.worker_name)}</b></td><td class="small">${s.period_start} ~ ${s.period_end}</td>
          <td class="money">${money(s.gross)}</td><td class="money">-${money(s.advance_deduction)}</td><td class="money">${money(s.net)}</td>
          <td>${s.status === '已发放' ? '<span class="tag ok">已发放</span>' : '<span class="tag pend">待发放</span>'} ${sigTag(s.sig_status)}${payMethodLabel(s.payment_method) ? `<span class="small muted"> · ${payMethodLabel(s.payment_method)}</span>` : ''}</td>
          <td class="small">${esc((s.created_at || '').slice(0, 10))}</td>
          <td><div class="row-actions"><button class="btn sm" data-sdoc="${s.id}">结账证明</button>${s.sig_status === '待工人签字' ? `<button class="btn sm primary" data-wsign="${s.id}">工人签字</button>` : ''}</div></td></tr>`).join('')}
      </table></div>` : '<p class="muted small">还没有生成过结算单。</p>'}
      <p class="muted small">发放、看明细、撤销等操作在「结算」页里做。</p>
    </div>`;
  $$('#content [data-settle]').forEach(b => b.onclick = () => {
    settlePrefill = { worker_id: +b.dataset.settle, start: b.dataset.start, end: b.dataset.end };
    go('settlements');
  });
  $$('#content [data-sdoc]').forEach(b => b.onclick = () => openSettlementDoc(+b.dataset.sdoc, 'settleStatus'));
  $$('#content [data-wsign]').forEach(b => b.onclick = () => openSettlementDoc(+b.dataset.wsign, 'settleStatus', { mediateSign: true }));
};

/* ---- 统计 ---- */
VIEWS.stats = async () => {
  const gen = _viewGen;
  const d = await api('/api/admin/stats');
  if (gen !== _viewGen) return;
  const bar = (name, val, max) => `<div class="bar-row"><span class="name">${esc(name)}</span><span class="bar"><i style="width:${max ? Math.max(2, val / max * 100) : 0}%"></i></span><span class="val">${money(val)}</span></div>`;
  const maxT = Math.max(1, ...d.trend.map(t => t.total));
  const maxR = Math.max(1, ...d.ranking.map(t => t.total));
  const maxS = Math.max(1, ...d.per_site.map(t => t.total));
  $('#content').innerHTML = `
    <div class="card"><h3>近 6 个月工资走势</h3>${d.trend.map(t => bar(t.month, t.total, maxT)).join('') || '<p class="muted">暂无数据</p>'}</div>
    <div class="card"><h3>工人排行（累计）</h3>${d.ranking.map(t => bar(`${t.name}（${t.cnt}条）`, t.total, maxR)).join('') || '<p class="muted">暂无数据</p>'}</div>
    <div class="card"><h3>各工地人工成本</h3>${d.per_site.map(t => bar(`${t.name}（${t.cnt}条）`, t.total, maxS)).join('') || '<p class="muted">暂无数据</p>'}</div>
    <div class="card"><h3>计薪方式构成</h3>${d.by_type.map(t => bar(`${t.pay_type}（${t.cnt}条）`, t.total, Math.max(1, ...d.by_type.map(x => x.total)))).join('') || '<p class="muted">暂无数据</p>'}</div>`;
};

/* ---- 工人管理 ---- */
VIEWS.workers = async () => {
  await loadBase();
  /* 窄屏（手机）不用九列宽表：一人一张堆叠卡，信息分行全展示，不用横向扒拉才看得全
     （与批量报工的窄屏卡片同一套路，v2.0.17）；宽屏保留表格。按钮 data-* 两边一致，绑定共用。 */
  let narrow = false;
  try { narrow = window.matchMedia('(max-width: 640px)').matches; }
  catch (e) { narrow = (window.innerWidth || 999) <= 640; }
  const actions = w => `<div class="row-actions"><button class="btn sm" data-edit="${w.id}">编辑</button><button class="btn sm danger" data-toggle="${w.id}">${w.active ? '停用' : '启用'}</button><button class="btn sm danger" data-purge="${w.id}">删除</button></div>`;
  const listHtml = !state.workers.length
    ? '<div class="card muted">暂无工人，先添加第一个</div>'
    : narrow
      ? state.workers.map(w => `<div class="batch-card w-card">
          <div class="bc-head"><b>${esc(w.name)}</b><span class="muted small">${esc(w.trade)}</span>${w.active ? '<span class="tag ok">在册</span>' : '<span class="tag bad">停用</span>'}<span class="sp"></span></div>
          <div class="wc-line">默认计薪：${w.pay_type} ${money(w.unit_price)}${w.phone ? ` · 电话：${esc(w.phone)}` : ''}</div>
          ${w.address ? `<div class="wc-line">住址：${esc(w.address)}</div>` : ''}
          ${w.pay_info ? `<div class="wc-line">收款：${esc(w.pay_info)}</div>` : ''}
          ${w.username ? `<div class="wc-line">登录账号：${esc(w.username)}</div>` : ''}
          <div class="wc-actions">${actions(w)}</div>
        </div>`).join('')
      : `<div class="card table-wrap"><table>
      <tr><th>姓名</th><th>工种</th><th>住址</th><th>默认计薪</th><th>电话</th><th>收款信息</th><th>登录账号</th><th>状态</th><th></th></tr>
      ${state.workers.map(w => `<tr><td class="w-name"><b>${esc(w.name)}</b></td><td>${esc(w.trade)}</td><td><span class="addr-cell">${esc(w.address || '—')}</span></td>
        <td>${w.pay_type} ${w.unit_price}</td><td>${esc(w.phone)}</td><td>${esc(w.pay_info)}</td><td>${esc(w.username || '—')}</td>
        <td>${w.active ? '<span class="tag ok">在册</span>' : '<span class="tag bad">停用</span>'}</td>
        <td>${actions(w)}</td></tr>`).join('')}
    </table></div>`;
  $('#content').innerHTML = `
    <div class="toolbar"><b>工人档案</b><span class="sp"></span><button class="btn primary" id="btn-wadd">＋ 添加工人</button></div>
    ${listHtml}`;
  $('#btn-wadd').onclick = () => workerForm();
  $$('#content [data-edit]').forEach(b => b.onclick = () => workerForm(state.workers.find(w => w.id === +b.dataset.edit)));
  $$('#content [data-toggle]').forEach(b => b.onclick = async () => {
    try { await api('/api/admin/workers/' + b.dataset.toggle, { method: 'DELETE' }); go('workers'); } catch (e) { toast(e.message); }
  });
  $$('#content [data-purge]').forEach(b => b.onclick = async () => {
    const w = state.workers.find(x => x.id === +b.dataset.purge);
    if (!w) return;
    /* v2.0.19：删除是连带删（记工/借支/结算单一起没），确认框必须先把他的家底
       摆清楚——条数和金额从 purge-preview 取（服务器现算 / 本地镜像现算，同一
       接口两模式同路）；他名下什么都没有时用原来的简单文案。 */
    let pv = null;
    try { pv = await api('/api/admin/workers/' + w.id + '/purge-preview'); } catch (e) { /* 家底拿不到就用简单文案，不挡删除 */ }
    let msg;
    if (pv && (pv.records || pv.advances || pv.settlements)) {
      msg = `将永久删除「${esc(w.name)}」的全部数据：记工 ${pv.records} 条（${money(pv.records_amount)}）、借支 ${pv.advances} 笔（${money(pv.advances_amount)}）、结算单 ${pv.settlements} 张（${money(pv.settlements_amount)}${pv.settlements ? `，其中已发放 ${pv.paid_settlements} 张` : ''}），删了恢复不了。`;
    } else {
      msg = `确定永久删除工人「${esc(w.name)}」吗？此操作不可恢复。`;
    }
    if (w.username) msg += `<br>他绑定的登录账号「${esc(w.username)}」也会一起删除。`;
    if (!await confirmAction({ title: '永久删除工人', body: msg })) return;
    try { await api('/api/admin/workers/' + w.id + '/purge', { method: 'DELETE' }); toast('已删除'); triggerSync('record'); go('workers'); }
    catch (e) { toast(e.message, 4500); }
  });
};
function workerForm(w, onSaved) {
  const isEdit = !!w;
  w = w || { name: '', trade: '', team: '', team_id: '', address: '', pay_type: '按天', unit_price: '', phone: '', pay_info: '' };
  openModal(isEdit ? '编辑工人' : '添加工人', `
    <div class="form-grid">
      <label>姓名<input id="wf-name" value="${esc(w.name)}"></label>
      <label>工种<input id="wf-trade" value="${esc(w.trade)}" placeholder="如：木工"></label>
      <label>电话<input id="wf-phone" value="${esc(w.phone)}"></label>
    </div>
    <label>住址<input id="wf-addr" value="${esc(w.address || '')}" placeholder="家庭住址"></label>
    <label style="margin-bottom:2px">默认计薪方式</label>${paySegHTML(w.pay_type)}
    <label>默认单价<input id="wf-price" type="number" step="0.01" min="0" value="${w.unit_price}"></label>
    <label>收款信息<input id="wf-payinfo" value="${esc(w.pay_info)}" placeholder="如：微信同手机号 / 银行卡号"></label>
    ${isEdit || state.local ? '' : `<div class="form-grid">
      <label>登录账号（可选）<input id="wf-user" placeholder="填名字拼音，如 zhangjianguo"></label>
      <label>登录密码<input id="wf-pass" placeholder="不填默认 123456"></label></div>`}
    <button class="btn primary big" id="wf-save">保存</button>`);
  let payType = w.pay_type;
  bindPaySeg(t => payType = t);
  $('#wf-save').onclick = async () => {
    const body = { name: $('#wf-name').value.trim(), trade: $('#wf-trade').value,
      /* 班组归属不在这个表单里改了（班组管理还在个人中心里）：编辑时原样带回已存的班组，
         避免一保存就把人家的班组清空 */
      team: isEdit ? (w.team || '') : '', team_id: isEdit ? (w.team_id || null) : null,
      address: $('#wf-addr').value.trim(),
      pay_type: payType, unit_price: +$('#wf-price').value || 0, phone: $('#wf-phone').value, pay_info: $('#wf-payinfo').value };
    if (!body.name) return toast('姓名必填');
    try {
      let saved = null;
      if (isEdit) await api('/api/admin/workers/' + w.id, { method: 'PUT', body: JSON.stringify(body) });
      else if (state.local) saved = await api('/api/admin/workers', { method: 'POST', body: JSON.stringify(body) });
      else saved = await api('/api/admin/workers', { method: 'POST', body: JSON.stringify({ ...body, username: $('#wf-user').value.trim(), password: $('#wf-pass').value }) });
      closeModal(); toast('已保存');
      /* 批量报工页的「新建工人」快捷路径：保存后回调把新工人追加进本批，不跳页 */
      if (onSaved && saved) onSaved(saved); else go('workers');
    } catch (e) { toast(e.message); }
  };
}

/* ---- 工地管理 ---- */
VIEWS.sites = async () => {
  await loadBase();
  $('#content').innerHTML = `
    <div class="toolbar"><b>工地管理</b><span class="sp"></span><button class="btn primary" id="btn-sadd">＋ 添加工地</button></div>
    <div class="card table-wrap"><table>
      <tr><th>工地名称</th><th>地址</th><th>发包方</th><th>开工日期</th><th>状态</th><th></th></tr>
      ${state.sites.map(s => `<tr><td><b>${esc(s.name)}</b></td><td>${esc(s.address)}</td><td>${esc(s.client)}</td><td>${esc(s.start_date)}</td>
        <td>${s.active ? '<span class="tag ok">在建</span>' : '<span class="tag bad">停用</span>'}</td>
        <td><div class="row-actions"><button class="btn sm" data-edit="${s.id}">编辑</button><button class="btn sm danger" data-toggle="${s.id}">${s.active ? '停用' : '启用'}</button></div></td></tr>`).join('') || '<tr><td colspan="6" class="muted">暂无工地，先添加第一个</td></tr>'}
    </table></div>`;
  $('#btn-sadd').onclick = () => siteForm();
  $$('#content [data-edit]').forEach(b => b.onclick = () => siteForm(state.sites.find(s => s.id === +b.dataset.edit)));
  $$('#content [data-toggle]').forEach(b => b.onclick = async () => {
    try { await api('/api/admin/sites/' + b.dataset.toggle, { method: 'DELETE' }); go('sites'); } catch (e) { toast(e.message); }
  });
};
function siteForm(s) {
  const isEdit = !!s;
  s = s || { name: '', address: '', client: '', start_date: todayStr() };
  openModal(isEdit ? '编辑工地' : '添加工地', `
    <label>工地名称<input id="sf-name" value="${esc(s.name)}" placeholder="如：阳光小区3号楼"></label>
    <label>地址<input id="sf-addr" value="${esc(s.address)}"></label>
    <div class="form-grid">
      <label>发包方<input id="sf-client" value="${esc(s.client)}"></label>
      <label>开工日期<input id="sf-date" type="date" value="${esc(s.start_date)}"></label>
    </div>
    <button class="btn primary big" id="sf-save">保存</button>`);
  $('#sf-save').onclick = async () => {
    const body = { name: $('#sf-name').value.trim(), address: $('#sf-addr').value, client: $('#sf-client').value, start_date: $('#sf-date').value };
    if (!body.name) return toast('工地名称必填');
    try {
      if (isEdit) await api('/api/admin/sites/' + s.id, { method: 'PUT', body: JSON.stringify(body) });
      else await api('/api/admin/sites', { method: 'POST', body: JSON.stringify(body) });
      closeModal(); toast('已保存'); go('sites');
    } catch (e) { toast(e.message); }
  };
}

/* ---- 备份恢复 ---- */
VIEWS.backup = async () => {
  const list = await api('/api/admin/backups').catch(() => []);
  $('#content').innerHTML = `
    <div class="card"><h3>备份 / 恢复（数据丢了从这里同步回来）</h3>
      <p class="muted small">备份包 = 整个数据库 + 全表 JSON 导出。服务器每天自动备份一份（保留最近 14 份）在 data/backups/，
      把这个文件夹再同步到网盘/云服务器，就是双保险。换手机不用备份——数据都在服务器上，重新登录就全回来了。</p>
      <div class="toolbar">
        <button class="btn primary" id="bk-now">立即备份并下载</button>
        <label class="btn" style="margin:0">从备份恢复<input id="bk-file" type="file" accept=".zip" class="hidden"></label>
      </div>
      <div class="table-wrap"><table><tr><th>备份文件</th><th>大小</th><th>时间</th></tr>
      ${list.map(b => `<tr><td>${esc(b.name)}</td><td>${(b.size / 1024).toFixed(1)} KB</td><td>${esc(b.time)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">暂无自动备份</td></tr>'}
      </table></div>
    </div>`;
  $('#bk-now').onclick = async () => {
    try {
      const resp = await fetch(apiBase() + '/api/admin/backup', { method: 'POST', headers: authHeaders() });
      if (!resp.ok) throw new Error('备份失败');
      await downloadBlob(await resp.blob(), 'jigong-backup.zip');
      toast('备份已下载'); go('backup');
    } catch (e) { toast(e.message); }
  };
  $('#bk-file').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    if (!await confirmAction({ title: '恢复备份', body: '恢复会覆盖当前全部数据（恢复前会自动留一份当前备份），确定恢复？', okText: '确认恢复' })) return;
    const fd = new FormData(); fd.append('file', f);
    try {
      const resp = await fetch(apiBase() + '/api/admin/restore', { method: 'POST', headers: authHeaders(), body: fd });
      const j = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(j.detail || '恢复失败');
      toast('恢复完成，请重新登录'); setTimeout(() => logout(), 800);
    } catch (err) { toast(err.message); }
  };
};


/* ---- 班组管理 ---- */
VIEWS.teams = async () => {
  await loadBase();
  $('#content').innerHTML = `
    <div class="toolbar"><b>班组管理</b><span class="sp"></span><button class="btn primary" id="btn-tadd">＋ 添加班组</button></div>
    <div class="card table-wrap"><table>
      <tr><th>班组名称</th><th>组长</th><th>人数</th><th>备注</th><th></th></tr>
      ${state.teams.map(t => `<tr><td><b>${esc(t.name)}</b></td><td>${esc(t.leader_name || '—')}</td><td>${t.member_count} 人</td><td>${esc(t.note)}</td>
        <td><div class="row-actions"><button class="btn sm" data-edit="${t.id}">编辑</button><button class="btn sm danger" data-del="${t.id}">删除</button></div></td></tr>`).join('') || '<tr><td colspan="5" class="muted">暂无班组，先添加第一个（老数据里的班组名已自动建好）</td></tr>'}
    </table></div>
    <p class="muted small">班组用于批量报工时按组筛选人；工人的班组归属在建档带班组名时自动挂靠（工人档案里改的是住址，班组归属不会被改动）。</p>`;
  $('#btn-tadd').onclick = () => teamForm();
  $$('#content [data-edit]').forEach(b => b.onclick = () => teamForm(state.teams.find(t => t.id === +b.dataset.edit)));
  $$('#content [data-del]').forEach(b => b.onclick = async () => {
    if (!await confirmAction({ title: '删除班组', body: '删除班组后，组员的班组归属会清空（工人档案本身保留），确定删除？' })) return;
    try { await api('/api/admin/teams/' + b.dataset.del, { method: 'DELETE' }); toast('已删除'); go('teams'); } catch (e) { toast(e.message); }
  });
};
function teamForm(t) {
  const isEdit = !!t;
  t = t || { name: '', leader_worker_id: '', note: '' };
  openModal(isEdit ? '编辑班组' : '添加班组', `
    <label>班组名称<input id="tf-name" value="${esc(t.name)}" placeholder="如：木工一组"></label>
    <label>组长（可选）<select id="tf-leader"><option value="">不指定</option>${state.workers.map(w => `<option value="${w.id}" ${+t.leader_worker_id === w.id ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select></label>
    <label>备注（可选）<input id="tf-note" value="${esc(t.note)}"></label>
    <button class="btn primary big" id="tf-save">保存</button>`);
  $('#tf-save').onclick = async () => {
    const body = { name: $('#tf-name').value.trim(), leader_worker_id: +$('#tf-leader').value || null, note: $('#tf-note').value };
    if (!body.name) return toast('班组名称必填');
    try {
      if (isEdit) await api('/api/admin/teams/' + t.id, { method: 'PUT', body: JSON.stringify(body) });
      else await api('/api/admin/teams', { method: 'POST', body: JSON.stringify(body) });
      closeModal(); toast('已保存'); go('teams');
    } catch (e) { toast(e.message); }
  };
}

/* ---- 计件项目 ---- */
VIEWS.pieces = async () => {
  await loadBase();
  $('#content').innerHTML = `
    <div class="toolbar"><b>计件项目</b><span class="sp"></span><button class="btn primary" id="btn-padd">＋ 添加项目</button></div>
    <div class="card table-wrap"><table>
      <tr><th>项目名称</th><th>单位</th><th>单价</th><th>状态</th><th></th></tr>
      ${state.pieceItems.map(p => `<tr><td><b>${esc(p.name)}</b></td><td>${esc(p.unit)}</td><td class="money">${p.unit_price} 元/${esc(p.unit)}</td>
        <td>${p.active ? '<span class="tag ok">启用</span>' : '<span class="tag bad">停用</span>'}</td>
        <td><div class="row-actions"><button class="btn sm" data-edit="${p.id}">编辑</button><button class="btn sm danger" data-toggle="${p.id}">${p.active ? '停用' : '启用'}</button></div></td></tr>`).join('') || '<tr><td colspan="5" class="muted">暂无计件项目，先添加第一个</td></tr>'}
    </table></div>
    <p class="muted small">记工/报工选「计件」时可以选项目，单价会自动带出（还能改）；项目名会记在那条记录上。</p>`;
  $('#btn-padd').onclick = () => pieceForm();
  $$('#content [data-edit]').forEach(b => b.onclick = () => pieceForm(state.pieceItems.find(p => p.id === +b.dataset.edit)));
  $$('#content [data-toggle]').forEach(b => b.onclick = async () => {
    try { await api('/api/admin/piece-items/' + b.dataset.toggle, { method: 'DELETE' }); go('pieces'); } catch (e) { toast(e.message); }
  });
};
function pieceForm(p) {
  const isEdit = !!p;
  p = p || { name: '', unit: '件', unit_price: '' };
  openModal(isEdit ? '编辑计件项目' : '添加计件项目', `
    <label>项目名称<input id="pf-name" value="${esc(p.name)}" placeholder="如：砌砖、贴瓷砖、绑钢筋"></label>
    <div class="form-grid">
      <label>单位<input id="pf-unit" value="${esc(p.unit)}" placeholder="个 / 件 / 米 / ㎡"></label>
      <label>单价（元）<input id="pf-price" type="number" step="0.01" min="0" value="${p.unit_price}"></label>
    </div>
    <button class="btn primary big" id="pf-save">保存</button>`);
  $('#pf-save').onclick = async () => {
    const body = { name: $('#pf-name').value.trim(), unit: $('#pf-unit').value.trim() || '件', unit_price: +$('#pf-price').value || 0 };
    if (!body.name) return toast('项目名称必填');
    try {
      if (isEdit) await api('/api/admin/piece-items/' + p.id, { method: 'PUT', body: JSON.stringify(body) });
      else await api('/api/admin/piece-items', { method: 'POST', body: JSON.stringify(body) });
      closeModal(); toast('已保存'); go('pieces');
    } catch (e) { toast(e.message); }
  };
}

/* ---- 用户管理 ---- */
VIEWS.users = async () => {
  const list = await api('/api/admin/users');
  await loadBase();
  const noAccount = state.workers.filter(w => !w.username);
  $('#content').innerHTML = `
    <div class="toolbar"><b>登录账号（${list.length} 个）</b><span class="sp"></span><button class="btn primary" id="btn-uadd">＋ 给工人开通账号</button></div>
    <div class="card table-wrap"><table>
      <tr><th>账号</th><th>显示名</th><th>角色</th><th>绑定工人</th><th>状态</th><th>最后登录</th><th></th></tr>
      ${list.map(u => `<tr><td><b>${esc(u.username)}</b></td><td>${esc(u.display_name || '—')}</td>
        <td>${u.role === 'admin' ? '工头' : '工人'}</td><td>${esc(u.worker_name || '—')}</td>
        <td>${u.active ? '<span class="tag ok">启用</span>' : '<span class="tag bad">停用</span>'}</td>
        <td class="small">${esc((u.last_login_at || '').replace('T', ' ')) || '—'}</td>
        <td><div class="row-actions"><button class="btn sm" data-reset="${u.id}" data-name="${esc(u.username)}">重置密码</button>
        <button class="btn sm ${u.active ? 'danger' : 'primary'}" data-toggle="${u.id}" data-active="${u.active}">${u.active ? '停用' : '启用'}</button></div></td></tr>`).join('')}
    </table></div>
    <p class="muted small">停用后该账号立刻无法登录、已登录的也会被踢下线；自助注册的账号默认停用，在这里启用。重置密码后对方也要重新登录。</p>`;
  $('#btn-uadd').onclick = () => {
    if (!noAccount.length) {
      /* 所有工人都有账号了：不置灰按钮（点了没反应最让人糊涂），点开说明白，
         并给出下一步的直达按钮 */
      const withAcct = state.workers.filter(w => w.username);
      openModal('给工人开通账号', `
        <p>现在的工人<b>都已经有登录账号</b>了：</p>
        <div class="table-wrap"><table>
          <tr><th>工人</th><th>登录账号</th></tr>
          ${withAcct.map(w => `<tr><td>${esc(w.name)}</td><td>${esc(w.username)}</td></tr>`).join('') || '<tr><td colspan="2" class="muted">暂无工人档案</td></tr>'}
        </table></div>
        <p class="muted small">要给<b>新来的人</b>开账号，先去「工人」页把他加进工人档案，回来就能在这里给他开通账号。</p>
        <button class="btn primary big" id="ua-go-workers">去工人页添加工人</button>`);
      $('#ua-go-workers').onclick = () => { closeModal(); go('workers'); };
      return;
    }
    openModal('给工人开通登录账号', `
      <label>工人<select id="uf-worker">${noAccount.map(w => `<option value="${w.id}">${esc(w.name)}（${esc(w.trade)}）</option>`).join('')}</select></label>
      <label>登录账号<input id="uf-user" placeholder="填名字拼音，如 zhangjianguo"></label>
      <p class="muted small">账号名就是名字拼音，开通后不能改，填错了只能删号重开。</p>
      <label>初始密码<input id="uf-pass" placeholder="不填默认 123456"></label>
      <button class="btn primary big" id="uf-save">开通</button>`);
    $('#uf-save').onclick = async () => {
      const body = { worker_id: +$('#uf-worker').value, username: $('#uf-user').value.trim(), password: $('#uf-pass').value || '123456' };
      if (!body.username) return toast('登录账号必填');
      try { await api('/api/admin/users', { method: 'POST', body: JSON.stringify(body) }); closeModal(); toast('账号已开通'); go('users'); }
      catch (e) { toast(e.message); }
    };
  };
  $$('#content [data-reset]').forEach(b => b.onclick = () => {
    openModal('重置密码 · ' + b.dataset.name, `
      <label>新密码（至少 6 位）<input id="rp-pass" type="text" placeholder="告诉对方的新密码"></label>
      <button class="btn primary big" id="rp-save">确认重置</button>`);
    $('#rp-save').onclick = async () => {
      try { await api(`/api/admin/users/${b.dataset.reset}/reset-password`, { method: 'POST', body: JSON.stringify({ password: $('#rp-pass').value }) }); closeModal(); toast('密码已重置'); }
      catch (e) { toast(e.message); }
    };
  });
  $$('#content [data-toggle]').forEach(b => b.onclick = async () => {
    const target = b.dataset.active !== '1';
    try { await api(`/api/admin/users/${b.dataset.toggle}/toggle-active`, { method: 'POST', body: JSON.stringify({ active: target }) }); toast(target ? '已启用' : '已停用'); go('users'); }
    catch (e) { toast(e.message); }
  });
};

/* ---- 系统配置（服务器模式 · 工头） ---- */
VIEWS.sysconfig = async () => {
  await loadSettings();
  const s = state.settings || {};
  $('#content').innerHTML = `
    <div class="card"><h3>系统配置</h3>
      <label>班组 / 公司名称（显示在标题栏和左上角）<input id="cf-company" value="${esc(s.company_name || '')}" placeholder="如：老张建筑队"></label>
      <div class="form-grid">
        <label>包月标准天数<input id="cf-days" type="number" step="1" min="1" value="${s.monthly_standard_days === null || s.monthly_standard_days === undefined ? 26 : s.monthly_standard_days}"></label>
      </div>
      <label class="chk"><input id="cf-reg" type="checkbox" ${s.allow_register ? 'checked' : ''} style="width:auto"> 开放工人自助注册（注册的账号默认停用，你在「用户管理」里启用后才能登录）</label>
      <button class="btn primary big" id="cf-save">保存配置</button>
      <p class="muted small">连接方式已简化：客户端内置了服务器地址，工人只用账号 + 密码登录，不再需要填地址或密钥。</p>
    </div>`;
  $('#cf-save').onclick = async () => {
    try {
      await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ company_name: $('#cf-company').value.trim(), overtime_multiplier: (s.overtime_multiplier === null || s.overtime_multiplier === undefined ? 1.5 : s.overtime_multiplier), monthly_standard_days: +$('#cf-days').value || 26, allow_register: $('#cf-reg').checked }) });
      await loadSettings(); toast('配置已保存'); go('sysconfig');
    } catch (e) { toast(e.message); }
  };
};

/* ---- 操作日志 ---- */
let auditPage = 1;
VIEWS.auditlog = async () => {
  const d = await api(`/api/admin/audit-logs?page=${auditPage}&page_size=50`);
  const pages = Math.max(1, Math.ceil(d.total / d.page_size));
  const ACTION_LABEL = { login: '登录', login_fail: '登录失败', register: '自助注册', record_create: '记工/报工', record_review: '审核报工',
    settlement_create: '生成结算单', settlement_pay: '结算发放', advance_create: '记借支', backup_create: '备份下载',
    restore: '恢复数据', password_change: '改密码', password_reset: '重置密码', settings_change: '改配置',
    user_create: '开通账号', user_enable: '启用账号', user_disable: '停用账号', client_backup_upload: '上传本地快照',
    advance_sign_foreman: '预支单·工头签字', advance_sign_worker: '预支单·工人签字',
    settlement_sign_foreman: '结账证明·工头签字', settlement_sign_worker: '结账证明·工人签字' };
  $('#content').innerHTML = `
    <div class="toolbar"><b>操作日志（共 ${d.total} 条）</b><span class="sp"></span>
      <button class="btn" id="al-prev" ${auditPage <= 1 ? 'disabled' : ''}>上一页</button>
      <span class="small">第 ${auditPage} / ${pages} 页</span>
      <button class="btn" id="al-next" ${auditPage >= pages ? 'disabled' : ''}>下一页</button></div>
    <div class="card table-wrap"><table>
      <tr><th>时间</th><th>操作人</th><th>动作</th><th>详情</th></tr>
      ${d.items.map(l => `<tr><td class="small">${esc(l.created_at.replace('T', ' '))}</td><td>${esc(l.username || '—')}</td>
        <td>${ACTION_LABEL[l.action] || esc(l.action)}</td><td class="small">${esc(l.detail)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">暂无日志</td></tr>'}
    </table></div>`;
  $('#al-prev').onclick = () => { auditPage--; go('auditlog'); };
  $('#al-next').onclick = () => { auditPage++; go('auditlog'); };
};

/* ---- 设置（所有人）：服务器连接 / 账号 / 数据备份 / 安装 ---- */
/* 「我的账号」卡片（姓名/账号/显示名/改密码）：设置页和个人资料页共用同一份，别写两套 */
function profileAccountCardHTML() {
  return `
    <div class="card"><h3>我的账号</h3>
      ${state.workerName ? `<p class="small">姓名：<b>${esc(state.workerName)}</b> <span class="muted">（工头登记的档案姓名，界面上显示的就是这个名字）</span></p>` : ''}
      <p class="small">账号：<b>${esc(state.username)}</b> <span class="muted">（登录用）</span></p>
      <label>显示名（可选昵称，显示在左下角）<input id="pf2-name" value="${esc(state.displayName)}" placeholder="如：张师傅"></label>
      <button class="btn" id="pf2-save">保存显示名</button>
      <div class="form-grid" style="margin-top:14px">
        <label>原密码<input id="pf2-old" type="password"></label>
        <label>新密码（至少 6 位）<input id="pf2-new" type="password"></label>
      </div>
      <button class="btn" id="pf2-chpw">修改密码</button>
    </div>`;
}
function bindProfileAccount() {
  $('#pf2-save').onclick = async () => {
    try {
      const r = await api('/api/me/profile', { method: 'PUT', body: JSON.stringify({ display_name: $('#pf2-name').value.trim() }) });
      state.displayName = r.display_name; localStorage.setItem('jg_display_name', r.display_name);
      renderNav(); toast('显示名已保存');
    } catch (e) { toast(e.message); }
  };
  $('#pf2-chpw').onclick = async () => {
    try {
      await api('/api/change-password', { method: 'POST', body: JSON.stringify({ old_password: $('#pf2-old').value, new_password: $('#pf2-new').value }) });
      $('#pf2-old').value = ''; $('#pf2-new').value = ''; toast('密码已修改');
    } catch (e) { toast(e.message); }
  };
}

VIEWS.settings = async () => {
  const db = ldb();
  const unsynced = db.records.filter(r => !r.server_id).length;
  const connCard = state.local ? `
    <div class="card"><h3>服务器连接</h3>
      <p class="small">状态：<span class="tag pend">未连接 · 本地模式</span></p>
      <p class="small">加密通道：<b>${encStatusText()}</b></p>
      <p class="muted small">不登录也能直接记工，数据存在这台设备上。登录服务器后可以：多人共用一份数据、结算工资、云端备份。服务器地址已内置，不用填。</p>
      <label>账号<input id="set-user" autocomplete="username" placeholder="登录账号"></label>
      <label>密码<input id="set-pass" type="password" autocomplete="current-password" placeholder="登录密码"></label>
      <p class="err small" id="set-err"></p>
      <button class="btn primary big" id="set-login">登 录</button>
      ${window._allowRegister ? '<p class="small" style="margin-top:10px">没有账号？<a href="#" id="set-register">工人自助注册</a></p>' : ''}
    </div>
    <div class="card"><h3>数据同步</h3>
      <p class="small">同步状态：<b id="pf-sync-status">—</b></p>
      <p class="small muted">本机镜像：<span id="pf-mirror-info">—</span> · 上次全量同步：<span id="pf-mirror-time">—</span></p>
      <p class="small muted">待同步：<span id="pf-pending-count">0</span> 条（登录时统一同步）</p>
      ${countSyncConflicts() ? `<p class="small" style="color:#c0392b">同步冲突：<b>${countSyncConflicts()}</b> 张本地结算单和服务器对不上，去「结算」页核对处理。</p>` : ''}
      <p class="small ${guardInfo() ? '' : 'hidden'}" id="pf-guard-status" style="color:#c0392b;font-weight:600">⚠ 服务器数据异常变空，已暂停同步覆盖，本机数据完好无损。先别清除本机数据，请先恢复服务器（用「考勤表」备份整库还原），数据恢复后同步会自动恢复正常。</p>
      <p class="small muted">本机数据就是退出登录前从服务器镜像下来的完整副本，离线照样能看、能记、能结账；重新登录后会自动和服务器对齐。</p>
      <button class="btn" id="pf-sync-btn">立即同步</button>
    </div>` : `
    <div class="card"><h3>服务器连接</h3>
      <p class="small">状态：<span class="tag ok">已连接</span>　账号 <b>${esc(state.username)}</b>（${state.role === 'admin' ? '工头' : '工人'}）</p>
      <p class="small">加密通道：<b>${encStatusText()}</b> <span class="muted">（登录与数据在公网上走密文传输）</span></p>
      <p class="muted small">登录后长期保持，不用反复登录；打开 App 会自动连上。</p>
      <div class="toolbar">
        <button class="btn primary" id="set-upload">把本地记录上传到服务器${unsynced ? `（${unsynced} 条）` : ''}</button>
        <button class="btn danger" id="set-logout">退出登录（断开）</button>
      </div>
      <p class="muted small">断开后回到本地模式，本地数据不受影响；服务器上的数据也不会丢。</p>
    </div>
    ${profileAccountCardHTML()}
    <div class="card"><h3>数据同步</h3>
      <p class="small">同步状态：<b id="pf-sync-status">—</b></p>
      <p class="small muted">上次同步：<span id="pf-sync-time">—</span> · 待同步：<span id="pf-pending-count">0</span> 条</p>
      ${countSyncConflicts() ? `<p class="small" style="color:#c0392b">同步冲突：<b>${countSyncConflicts()}</b> 张本地结算单和服务器对不上，去「结算」页核对处理。</p>` : ''}
      <p class="small ${guardInfo() ? '' : 'hidden'}" id="pf-guard-status" style="color:#c0392b;font-weight:600">⚠ 服务器数据异常变空，已暂停同步覆盖，本机数据完好无损。先别清除本机数据，请先恢复服务器（用「考勤表」备份整库还原），数据恢复后同步会自动恢复正常。</p>
      <p class="small muted">本机镜像：<span id="pf-mirror-info">—</span> · 上次全量同步：<span id="pf-mirror-time">—</span></p>
      <p class="small muted">本机存着服务器数据的完整镜像：退出登录、没网时照样能看全部数据、记新工、结账、签字；同步只在记工保存、签字、登录和手动点同步时发生。本地生成的结算单在本机存全套明细和签字图，上传确认后只留缩略图。</p>
      <button class="btn" id="pf-sync-btn">立即同步</button>
    </div>`;
  $('#content').innerHTML = connCard + `
    <div class="card"><h3>应用更新</h3>
      <p class="small">当前版本：<b>v${CLIENT_VERSION_NAME}</b></p>
      <button class="btn" id="set-check-update">检查更新</button>
      <p class="muted small">有新版时，打开 App（连着服务器）会自动弹提醒；也可以在这里手动检查。安卓 App 点「立即更新」会下载新版安装包，下载完按系统提示安装即可，不用卸载旧版，数据都在。</p>
    </div>
    <div class="card"><h3>本地备份（本机全部数据）</h3>
      <p class="small muted">本机数据：工人 ${db.workers.length} 人 · 工地 ${db.sites.length} 个 · 记工记录 ${db.records.length} 条 · 借支 ${db.advances.length} 笔。备份内容 = 工人（含住址）/ 工地 / 班组 / 计件项目 / 记工 / 借支 / 本地设置，全部都在里面。</p>
      <div class="toolbar">
        <button class="btn primary" id="bk-export">导出本地备份</button>
        <button class="btn" id="bk-import-btn">从本地备份恢复</button>
        <input type="file" id="bk-import" accept=".json,application/json" class="hidden">
      </div>
      <p class="muted small">导出 = 把本机全部数据存成一个 JSON 文件（发到微信/网盘都行）；恢复 = 选一个备份文件导回来（会替换本机现在的数据，先确认）。</p>
    </div>
    <div class="card"><h3>服务器备份（服务器全部数据）</h3>
      ${state.local ? '<p class="muted small">需要先连接服务器（在上方登录）才能用。</p>' : `
      <div class="toolbar">
        <button class="btn primary" id="cb-upload">上传本机数据快照</button>
        ${state.role === 'admin' ? '<button class="btn primary" id="cb-full">立即备份服务器数据</button>' : ''}
        <button class="btn" id="cb-refresh">刷新列表</button>
      </div>
      <p class="muted small">两种备份别弄混：<b>本机数据快照</b> = 只存这台手机上的本地数据；<b>服务器全量备份</b> = 服务器上的全部数据（工人 / 工地 / 记工 / 借支 / 结算 / 账号 / 设置），点「立即备份服务器数据」会生成一份全量包：当场下载一份，同时在服务器备份文件夹里也留一份（下面列表里标着「服务器全量」）。${state.role === 'admin' ? '工头能看到所有人的快照；工人只能看自己的。' : '你只能看自己上传的快照。'}</p>
      <div id="cb-list"><p class="muted small">加载中…</p></div>
      ${state.role === 'admin' ? '<p style="margin-top:10px"><button class="btn" id="cb-gobackup">服务器整库恢复（从备份包还原） →</button></p>' : ''}`}
    </div>
    <div class="card"><h3>安装到手机桌面</h3>
      <div id="install-box">${installHelpHTML()}</div>
    </div>
    <div class="card"><h3>使用模式说明</h3>
      <p class="small muted">本地模式：打开就能记工，工人、工地、计件、记工、借支、考勤、统计都可用，数据只存在这台设备上，记得定期用「本地备份」或「备份到服务器」存一份。<br>
      服务器模式：登录后数据实时同步到服务器，多人共用；结算工资、用户管理、操作日志只在服务器模式下可用。<br>
      退出登录不会清数据：本机留着服务器数据的完整镜像，离线也能看全部数据、记新工，重新登录后自动同步上去。</p>
    </div>
    <div class="card danger-zone"><h3>清除本机数据</h3>
      <p class="small muted">把这台设备上的全部本机数据清掉：服务器镜像、本地记工本、还没同步的改动，一并删除。这是唯一会清空本机数据的地方（退出登录不会清）。服务器上的数据不受影响，重新登录后会再镜像一份回来。</p>
      <button class="btn danger" id="pf-wipe">清除本机数据</button>
    </div>`;

  if (state.local) {
    const sb = $('#pf-sync-btn');
    if (sb) sb.onclick = () => {
      if (!state.token) { toast('先登录服务器才能同步', 2600); return; }
      syncNow(true);
    };
    updateSyncUI();
    const tryLogin = async () => {
      const u = $('#set-user').value.trim(), p = $('#set-pass').value;
      $('#set-err').textContent = '';
      if (!u || !p) { $('#set-err').textContent = '账号和密码都要填'; return; }
      try { await doLogin(u, p); toast('已连接服务器'); }
      catch (e) { $('#set-err').textContent = e.message; }
    };
    $('#set-login').onclick = tryLogin;
    $('#set-pass').addEventListener('keydown', e => { if (e.key === 'Enter') tryLogin(); });
    const reg = $('#set-register');
    if (reg) reg.onclick = e => { e.preventDefault(); openRegister(); };
  } else {
    const up = $('#set-upload');
    if (up) up.onclick = async () => {
      /* 不置灰：没有待上传时点了也要给个说法，而不是没反应 */
      if (!countPendingSync()) { toast('本地记录都已经传到服务器了，没有待上传的'); return; }
      up.disabled = true; up.textContent = '上传中…';
      try {
        const r = await pushLocalRecords();
        toast(r.failed ? `已上传 ${r.pushed} 条，${r.failed} 条失败，稍后再试` : `已上传 ${r.pushed} 条本地记录`, 3200);
      } catch (e) { toast(e.message); }
      go('settings');
    };
    $('#set-logout').onclick = () => logout();
    bindProfileAccount();
    $('#pf-sync-btn').onclick = () => syncNow(true);
    updateSyncUI();
  }

  /* 应用更新：手动检查（本地模式会提示先登录；服务器模式查完有结果都会给反馈） */
  $('#set-check-update').onclick = () => checkAppUpdate(true);

  /* 清除本机数据：唯一的清空入口（退出登录永不清） */
  const wp = $('#pf-wipe');
  if (wp) wp.onclick = () => wipeLocalData();

  /* 本地备份：导出 / 恢复 */
  $('#bk-export').onclick = () => {
    const obj = localBackupObject();
    downloadBlob(new Blob([JSON.stringify(obj, null, 1)], { type: 'application/json' }),
      `记工本地备份-${new Date().toISOString().slice(0, 10)}.json`);
  };
  $('#bk-import-btn').onclick = () => $('#bk-import').click();
  $('#bk-import').onchange = async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      if (!await confirmAction({ title: '恢复本地备份', body: `确定用这个备份恢复吗？本机现在的 ${db.records.length} 条记录会被备份里的 ${(obj.records || []).length} 条替换。`, okText: '确认恢复' })) return;
      importLocalBackup(obj);
      toast('本地数据已恢复');
      if (state.local) { await loadBase(); go('dashboard'); } else go('settings');
    } catch (err) { toast(err.message || '备份文件读不了'); }
  };

  /* 服务器快照：上传 / 列表 / 下载 */
  if (!state.local) {
    const loadSnaps = async () => {
      const box = $('#cb-list');
      try {
        const list = await api('/api/client-backups');
        box.innerHTML = list.length ? `<div class="table-wrap"><table>
          <tr><th>时间</th><th>类型</th><th>上传人</th><th>大小</th><th></th></tr>
          ${list.map(s => `<tr><td class="small">${esc((s.time || '').replace('T', ' '))}</td>
            <td>${s.kind === 'server-full' ? '<span class="tag done">服务器全量</span>' : '<span class="tag wait">本机快照</span>'}</td>
            <td>${esc(s.owner)}</td>
            <td class="small">${(s.size / 1024).toFixed(1)} KB</td>
            <td><button class="btn small" data-snap="${esc(s.name)}">下载</button></td></tr>`).join('')}
        </table></div>` : '<p class="muted small">还没有备份，点上面按钮存一份。</p>';
        $$('#cb-list [data-snap]').forEach(b => b.onclick = async () => {
          try {
            const resp = await fetch(apiBase() + '/api/client-backups/' + encodeURIComponent(b.dataset.snap), { headers: authHeaders() });
            if (!resp.ok) throw new Error('下载失败(' + resp.status + ')');
            downloadBlob(await resp.blob(), b.dataset.snap);
          } catch (err) { toast(err.message); }
        });
      } catch (err) { box.innerHTML = `<p class="err small">${esc(err.message)}</p>`; }
    };
    loadSnaps();
    $('#cb-refresh').onclick = loadSnaps;
    const cf = $('#cb-full');
    if (cf) cf.onclick = async () => {
      try {
        const resp = await fetch(apiBase() + '/api/admin/backup', { method: 'POST', headers: authHeaders() });
        if (!resp.ok) throw new Error('备份失败(' + resp.status + ')');
        await downloadBlob(await resp.blob(), '记工服务器全量备份.zip');
        toast('服务器全量备份完成：已下载，服务器备份文件夹里也存了一份', 3500);
        loadSnaps();
      } catch (e) { toast(e.message); }
    };
    $('#cb-upload').onclick = async () => {
      try {
        const r = await api('/api/client-backups', { method: 'POST', body: JSON.stringify(localBackupObject()) });
        toast('已备份到服务器：' + r.name, 3000);
        loadSnaps();
      } catch (e) { toast(e.message); }
    };
    const gb = $('#cb-gobackup');
    if (gb) gb.onclick = () => go('backup');
  }
  const bi = $('#btn-install');
  if (bi) bi.onclick = async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice;
    deferredInstall = null;
    go('settings');
  };
};
/* ---- 个人资料（个人中心第 1 行）：就是「我的账号」那张卡——显示名 / 改密码 ---- */
VIEWS.profile = async () => {
  if (state.local) {
    $('#content').innerHTML = `
      <div class="card"><h3>个人资料</h3>
        <p class="small muted">现在是本地模式（未登录）。显示名和密码是服务器账号的资料，登录后才能查看和修改。</p>
        <button class="btn primary" id="pf-gologin">去登录</button>
      </div>`;
    $('#pf-gologin').onclick = () => go('settings');
    return;
  }
  $('#content').innerHTML = profileAccountCardHTML();
  bindProfileAccount();
};

/* ---- 个人中心（底部栏最后一格，v2.0.8 取代原「更多」九宫格面板） ----
   布局：最上面头像 + 账号名称，下面功能一行一行列出来（第 1 行个人资料、第 2 行设置），
   退出登录单独垫在最下面。工人端同样的排版：待签字（带角标）排在设置之后第一位。 */
VIEWS.me = async () => {
  if (state.role === 'worker') await refreshSignPending();
  const pureLocal = state.local && !state.offlineAuto;
  const primaryName = pureLocal ? '本地模式'
    : (state.role === 'worker'
      ? (state.workerName || state.displayName || state.username)
      : (state.displayName || state.username));
  const sub = pureLocal ? '未登录 · 数据只存在这台设备上'
    : `账号 ${state.username} · ${state.role === 'admin' ? '工头' : '工人'}${state.offlineAuto ? ' · 离线（本机数据）' : ''}`;
  const initial = (primaryName || '记').trim().charAt(0) || '记';
  let rows, locked = [];
  if (pureLocal) {
    rows = [['profile', '个人资料'], ['settings', '设置'], ['batch', '批量报工'], ['stats', '统计'], ['sites', '工地'], ['pieces', '计件项目'], ['teams', '班组']];
    locked = LOCAL_LOCKED;
  } else if (state.offlineAuto && state.role === 'worker') {
    rows = [['profile', '个人资料'], ['settings', '设置'], ['mysettlements', '我的结算']];
    locked = [];
  } else if (state.offlineAuto) {
    /* 镜像模式（工头）：能离线看的照常进（结算页是只读历史），纯服务器功能标锁定 */
    rows = [['profile', '个人资料'], ['settings', '设置'], ['batch', '批量报工'], ['settlements', '结算'], ['settleStatus', '结算情况'], ['stats', '统计'], ['sites', '工地'], ['pieces', '计件项目'], ['teams', '班组']];
    locked = [['users', '用户管理'], ['backup', '备份恢复'], ['sysconfig', '系统配置'], ['auditlog', '操作日志']];
  } else if (state.role === 'admin') {
    rows = [['profile', '个人资料'], ['settings', '设置'], ['batch', '批量报工'], ['settlements', '结算'], ['settleStatus', '结算情况'], ['stats', '统计'], ['sites', '工地'], ['pieces', '计件项目'], ['teams', '班组'], ['users', '用户管理'], ['backup', '备份恢复'], ['sysconfig', '系统配置'], ['auditlog', '操作日志']];
  } else {
    rows = [['profile', '个人资料'], ['settings', '设置'], ['signatures', '待签字'], ['mysettlements', '我的结算']];
  }
  const rowHTML = ([k, label]) => `
    <button class="me-row" data-goto="${k}"><span class="ic">${icon(k === 'profile' ? 'user' : k, 22)}</span><span class="me-label">${label}</span>${k === 'signatures' && state.signPending ? `<span class="badge-dot">${state.signPending}</span>` : ''}<span class="me-chev">›</span></button>`;
  const lockedHTML = ([k, label]) => `
    <button class="me-row" data-locked="${k}"><span class="ic">${icon(k, 22)}</span><span class="me-label">${label}</span><span class="lock-hint">需连接服务器</span><span class="me-chev">›</span></button>`;
  $('#content').innerHTML = `
    <div class="card me-head">
      <div class="me-avatar">${esc(initial)}</div>
      <div class="me-id"><div class="me-name">${esc(primaryName)}</div><div class="me-sub">${esc(sub)}</div></div>
    </div>
    <div class="card me-list" id="me-list">${rows.map(rowHTML).join('')}${locked.map(lockedHTML).join('')}</div>
    ${pureLocal ? '' : '<button class="me-logout" id="me-logout">退出登录</button>'}`;
  const meList = $('#me-list');
  if (meList) meList.onclick = e => {
    const b = e.target && e.target.closest ? e.target.closest('[data-goto],[data-locked]') : null;
    if (!b) return;
    if (b.dataset.locked) { toast('这个功能需要连接服务器，在「设置」里登录后可用', 2600); go('settings'); }
    else go(b.dataset.goto);
  };
  const lo = $('#me-logout');
  if (lo) lo.onclick = () => { if (sigGateRefuseNav()) return; logout(); };
};


/* ================= 工人端 ================= */

/* ---- 我的记录 ---- */
VIEWS.myrecords = async () => {
  await pullFirst();   // 同步触发点 3：先拉新数据再渲染
  let list = null;
  try { list = await api('/api/records?mine=1'); cacheSet('myrecords', list); }
  catch (e) { list = cacheGet('myrecords'); }
  let pend = null;
  {
    try { pend = await api('/api/my/pending-signatures'); if (pend) { state.signPending = pend.count || 0; cacheSet('pending_signatures', pend); } }
    catch (e) { pend = cacheGet('pending_signatures'); }
  }
  const queued = getOutbox();
  const totalOk = (list || []).filter(r => ['已通过', '已结算'].includes(r.status)).reduce((a, r) => a + r.amount, 0);
  $('#content').innerHTML = `
    ${pend && pend.count ? `<div class="card sig-pend-card"><div><b>有 ${pend.count} 份文件等你签字</b><div class="muted small">预支单 / 结账证明，工头已经签好了，点开看一眼、签上你的名字就行。</div></div><button class="btn primary" id="mr-gosign">去签字</button></div>` : ''}
    ${state.workerName ? `<p class="small" style="margin-bottom:2px"><b style="font-size:16px">${esc(state.workerName)}</b> 的记工记录</p>` : ''}
    <p class="muted small">已通过合计：<b class="money">${money(totalOk)}</b>${list === null ? '（离线显示的是上次缓存）' : ''}</p>
    ${queued.length ? `<div class="card"><h3>⏳ 待同步（存在手机里）</h3>${queued.map(q => `<p class="small">${q.date} · ${q.pay_type} ${q.quantity} · ${money(computePreview(q.pay_type, q.quantity, q.unit_price))} <span class="muted">${esc(q.note)}</span>${q._error ? `<br><span class="err">上次同步失败：${esc(q._error)}（联网后会自动再试）</span>` : ''}</p>`).join('')}</div>` : ''}
    <div class="card table-wrap"><table>
      <tr><th>日期</th><th>工地</th><th>方式</th><th>数量</th><th>金额</th><th>状态</th></tr>
      ${(list || []).map(r => `<tr><td>${r.date.slice(5)}</td><td>${esc(r.site_name || '—')}</td><td>${r.pay_type}${pieceNameOf(r)}</td>
        <td>${r.quantity}</td>
        <td class="money">${money(r.amount)}</td><td>${statusTag(r.status)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">暂无记录</td></tr>'}
    </table></div>`;
  const gs = $('#mr-gosign');
  if (gs) gs.onclick = () => go('signatures');
};

/* ---- 我的借支 ---- */
VIEWS.myadvances = async () => {
  await pullFirst();   // 同步触发点 3：先拉新数据再渲染
  let list = null;
  try { list = await api('/api/advances?mine=1'); cacheSet('myadvances', list); }
  catch (e) { list = cacheGet('myadvances'); }
  const total = (list || []).filter(a => !a.settlement_id && !(a.deducted_manual || a.deducted)).reduce((a, x) => a + x.amount, 0);
  $('#content').innerHTML = `
    <p class="muted small">未抵扣借支合计：<b class="money">${money(total)}</b>（这些借支结算工资时不扣；其余借支结算时自动扣）</p>
    <div class="card table-wrap"><table>
      <tr><th>日期</th><th>金额</th><th>备注</th><th>状态</th><th></th></tr>
      ${(list || []).map(a => `<tr><td>${a.date}</td><td class="money">${money(a.amount)}</td><td>${esc(a.note)}</td>
        <td>${(a.settlement_id || a.deducted_manual || a.deducted) ? '<span class="tag done">已抵扣</span>' : '<span class="tag pend">未抵扣</span>'} ${sigTag(a.sig_status)}${payMethodLabel(a.payment_method) ? `<span class="small muted"> · ${payMethodLabel(a.payment_method)}</span>` : ''}</td>
        <td>${a.sig_status && a.sig_status !== '未开单' ? `<button class="btn sm" data-adoc="${a.id}">预支单${a.sig_status === '待工人签字' ? '（等你签字）' : ''}</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">暂无借支</td></tr>'}
    </table></div>`;
  $$('#content [data-adoc]').forEach(b => b.onclick = () => openAdvanceDoc(+b.dataset.adoc, 'myadvances'));
};

/* ---- 我的结算 ---- */
VIEWS.mysettlements = async () => {
  await pullFirst();   // 同步触发点 3：先拉新数据再渲染
  let list = null;
  try { list = await api('/api/settlements?mine=1'); cacheSet('mysettlements', list); }
  catch (e) { list = cacheGet('mysettlements'); }
  $('#content').innerHTML = (list || []).map(s => `
    <div class="card"><h3>工资条 #${s.id} · ${s.period_start} ~ ${s.period_end}
      ${s.status === '已发放' ? '<span class="tag ok">已发放</span>' : '<span class="tag pend">待发放</span>'} ${sigTag(s.sig_status)}${payMethodLabel(s.payment_method) ? `<span class="small muted">支付方式：${payMethodLabel(s.payment_method)}</span>` : ''}</h3>
      <div class="table-wrap"><table><tr><th>日期</th><th>工地</th><th>方式</th><th>数量×单价</th><th>金额</th></tr>
      ${s.items ? s.items.map(i => `<tr><td>${i.date}</td><td>${esc(i.site_name || '—')}</td><td>${i.pay_type}${i.piece_item_name ? '·' + esc(i.piece_item_name) : ''}</td><td>${i.quantity}×${i.unit_price}</td><td class="money">${money(i.amount)}</td></tr>`).join('') : `<tr><td colspan="5" class="muted">离线镜像只存汇总：共 ${s.items_count || 0} 条明细，联网后点开可看</td></tr>`}</table></div>
      <p>应发 <b class="money">${money(s.gross)}</b> · 扣借支 <b class="money">${money(s.advance_deduction)}</b> · 实发 <b class="money">${money(s.net)}</b></p>
      <button class="btn sm" data-sdoc="${s.id}">结账证明${s.sig_status === '待工人签字' ? '（等你签字）' : ''}</button>
    </div>`).join('') || '<div class="card muted">暂无结算单</div>';
  $$('#content [data-sdoc]').forEach(b => b.onclick = () => openSettlementDoc(+b.dataset.sdoc, 'mysettlements'));
};

/* ---------- 入口 ---------- */
async function enterApp() {
  showApp();
  /* 纯本地（没令牌）才是工头自己的记工本；有令牌时（哪怕暂时离线）身份以令牌为准，
     工人断网打开 App 也该看到自己的数据，而不是工头视角的空本子 */
  if (state.local && !state.token) state.role = 'admin';
  if (state.local) resetMonthFilters();   // 本地/离线落点月份一律本月
  await loadSettings();
  await loadBase();
  await refreshPending();
  await refreshSignPending();
  updateSyncBadge();
  /* 旧的扫码报工链接（?site_code=）可能还贴在工地：报工已下线，忽略工地代码、正常进首页，
     第一次遇到时提示一句现在由工头统一记工。 */
  if (localStorage.getItem('jg_site_code')) {
    localStorage.removeItem('jg_site_code');
    toast('现在由工头统一记工，这里可以看你自己的记录');
  }
  go(state.local || state.role === 'admin' ? 'dashboard' : 'myrecords');
  /* v2.0.16：进 App 不再自动同步（无启动拉取、无定时轮询）——同步只在五个事件
     触发点发生（记工保存 / 签字 / 工人看自己的页 / 登录 / 手动点同步）。
     待签字检查保留：它读的是本机镜像/缓存，工人一进来就该被结账单拦住。 */
  checkPendingSignatures();   // 工人：有待签字的单子直接弹窗（工头/本地模式内部会自己跳过）
  maybeCheckAppUpdate();      // 应用内更新：服务器模式下每次启动查一次，有新版才弹（本地/工人被拦截时内部跳过）
}
/* 同步只由事件触发：顶栏徽标 = 手动同步（触发点 5）；切前台/网络恢复只刷新徽标文案，
   不再自动发任何同步请求（v2.0.16 事件驱动模型）。 */
const _syncBtn = $('#sync-btn');
if (_syncBtn) _syncBtn.addEventListener('click', () => syncNow(true));
window.addEventListener('online', () => { updateSyncUI(); });
window.addEventListener('offline', () => updateSyncUI());

/* 启动：先用本地数据把界面渲染出来（不等网络），再在后台静默校验已存令牌：
   连上就切服务器模式并补传本地记录；校验失败（过期/没网）悄悄留在本地模式。
   任何一步抛错都不会白屏——错误走顶部横幅，界面至少有本地模式可用。 */
loadPublicConfig();
(async function boot() {
  try { ldb(); } catch (e) {}
  try { updateSyncUI(); } catch (e) {}
  await enterApp();
  window.__jgBooted = true;
  if (state.token) {
    try { await encRestore(); } catch (e) {}   // 先恢复加密通道会话密钥，校验令牌的请求就走密文
    try {
      const me = await fetchMe();
      applyIdentity(me);
      state.local = false;
      await enterApp();
      maybeOfferUpload();
    } catch (e) {
      if (e && e.auth) {
        clearIdentity();
        state.local = true;
      } else if (state.token) {
        /* 没网（或服务器暂时够不着）：令牌还在，进镜像模式——身份、数据都用本机的，
           联网后轮询探活会自动恢复（推离线改动 + 拉新镜像 + 切回服务器模式） */
        state.local = true;
        state.offlineAuto = true;
        resetMonthFilters();
        updateOfflineBanner();
        await loadBase();
        renderNav();
        try { await go(state.page, true); } catch (e2) {}
      } else {
        state.local = true;
      }
    }
  }
})().catch(err => {
  window.__jgBooted = true;
  showFatalError('启动时出错：' + ((err && err.message) || err));
  try { renderNav(); } catch (e) {}
  try { go('dashboard').catch(() => {}); } catch (e) {}
});

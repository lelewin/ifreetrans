/* LanTransfer 前端逻辑 —— 原生 JS，零依赖 */
(function () {
'use strict';

var $ = function (id) { return document.getElementById(id); };
var state = { user: null, tab: 'chat', lastMsgId: 0, headTotal: null, headMax: -1,
              reconciling: false,
              libSort: 'created', libOrder: 'desc', selected: new Set(), multi: false,
              libFiles: [], settings: null, needSetup: false };

/* 文件库排序项：默认方向跟 freebox 一致（时间/大小倒序，名称正序） */
var LIB_SORTS = [
  { v: 'created', text: '创建时间', dir: 'desc' },
  { v: 'size', text: '文件大小', dir: 'desc' },
  { v: 'name', text: '文件名', dir: 'asc' }
];
try {
  var _sv = localStorage.getItem('lt_libsort');
  if (_sv && LIB_SORTS.some(function (x) { return x.v === _sv; })) state.libSort = _sv;
  var _sd = localStorage.getItem('lt_libdir');
  if (_sd === 'asc' || _sd === 'desc') state.libOrder = _sd;
} catch (e) {}

/* ---------- 主题（顶栏图标 → 跟随系统 / 亮色 / 暗色 + 自定义主题色） ---------- */
var THEMES = [{ v: 'auto', text: '跟随系统' }, { v: 'light', text: '亮色' }, { v: 'dark', text: '暗色' }];
var THEME_ICON = {
  light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>',
  dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8z"/></svg>'
};
/* 主题色：由顶栏主题图标里的选色圆盘自由取色；v 为空表示恢复默认 */
var DEFAULT_ACCENT = '#4f46e5';
function themePref() {
  try { var t = localStorage.getItem('lt_theme'); if (t === 'light' || t === 'dark') return t; } catch (e) {}
  return 'auto';
}
function themeReal(pref) {
  if (pref === 'light' || pref === 'dark') return pref;
  return (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
}
function accentSaved() {
  try { return localStorage.getItem('lt_accent') || ''; } catch (e) { return ''; }
}
function hexRgb(h) {
  h = String(h || '').replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  var n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbHex(r, g, b) {
  return '#' + [r, g, b].map(function (n) {
    var s = Math.max(0, Math.min(255, Math.round(n))).toString(16);
    return s.length < 2 ? '0' + s : s;
  }).join('');
}
/* HSV <-> HEX，供选色圆盘用 */
function hsvToHex(h, s, v) {
  h = ((h % 360) + 360) % 360 / 60;
  var i = Math.floor(h), f = h - i;
  var p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  var r, g, b;
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    default: r = v; g = p; b = q;
  }
  return rgbHex(r * 255, g * 255, b * 255);
}
function hexToHsv(hex) {
  var c = hexRgb(hex); if (!c) return null;
  var r = c[0] / 255, g = c[1] / 255, b = c[2] / 255;
  var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, h = 0;
  if (d) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return { h: h, s: max ? d / max : 0, v: max };
}
function mixColor(hex, ratio) {
  var c = hexRgb(hex); if (!c) return hex;
  var target = ratio > 0 ? 255 : 0, p = Math.abs(ratio);
  return '#' + c.map(function (v) {
    var s = Math.round(v + (target - v) * p).toString(16);
    return s.length === 1 ? '0' + s : s;
  }).join('');
}
function applyAccent(hex, remember) {
  var root = document.documentElement;
  if (remember !== undefined) {
    try {
      if (hex) localStorage.setItem('lt_accent', hex);
      else localStorage.removeItem('lt_accent');
    } catch (e) {}
  }
  var cur = hex === undefined ? accentSaved() : hex;
  var rgba = hexRgb(cur);
  var keys = ['--accent', '--accent-2', '--accent-soft', '--accent-line'];
  if (!rgba) {
    keys.forEach(function (k) { root.style.removeProperty(k); });
    return;
  }
  var dark = root.getAttribute('data-theme') === 'dark';
  var rgb = rgba.join(',');
  root.style.setProperty('--accent', cur);
  root.style.setProperty('--accent-2', mixColor(cur, dark ? 0.22 : -0.18));
  root.style.setProperty('--accent-soft', 'rgba(' + rgb + ',' + (dark ? 0.18 : 0.10) + ')');
  root.style.setProperty('--accent-line', 'rgba(' + rgb + ',' + (dark ? 0.46 : 0.30) + ')');
}
/* 主选色：圆盘（Hue = 角度，Saturation = 半径）+ 明度滑杆；辅助：可直接输入「149, 236, 105」 */
var WHEEL_SIZE = 176, WHEEL_R = WHEEL_SIZE / 2 - 3;
function drawAccentWheel() {
  var c = $('accentWheel'); if (!c || !c.getContext) return;
  var ctx = c.getContext('2d'), S = WHEEL_SIZE, cx = S / 2, cy = S / 2;
  var img = ctx.createImageData(S, S);
  for (var y = 0; y < S; y++) {
    for (var x = 0; x < S; x++) {
      var dx = x - cx, dy = y - cy, r = Math.sqrt(dx * dx + dy * dy), idx = (y * S + x) * 4;
      if (r > WHEEL_R) { img.data[idx + 3] = 0; continue; }
      var hue = (Math.atan2(dy, dx) / (2 * Math.PI) + 1) * 360;
      var rgb = hexRgb(hsvToHex(hue, Math.min(1, r / WHEEL_R), 1));
      img.data[idx] = rgb[0]; img.data[idx + 1] = rgb[1]; img.data[idx + 2] = rgb[2]; img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}
function updateAccentWheelUI() {
  var cur = accentSaved(), hsv = cur ? hexToHsv(cur) : null;
  var m = $('wheelMarker'), hexIn = $('accentHex'), vIn = $('accentV'), tri = $('rgbTriple');
  if (vIn) vIn.value = hsv ? Math.round(hsv.v * 100) : 100;
  if (hexIn && document.activeElement !== hexIn) hexIn.value = cur ? cur.toUpperCase() : '';
  if (tri && document.activeElement !== tri) {
    var c3 = hexRgb(cur || DEFAULT_ACCENT) || [79, 70, 229];
    tri.value = c3[0] + ', ' + c3[1] + ', ' + c3[2];
  }
  if (!m) return;
  if (!hsv || !hsv.v) { m.classList.add('hidden'); return; }
  var rad = hsv.s * WHEEL_R, a = hsv.h * Math.PI / 180;
  m.style.left = (WHEEL_SIZE / 2 + Math.cos(a) * rad) + 'px';
  m.style.top = (WHEEL_SIZE / 2 + Math.sin(a) * rad) + 'px';
  m.style.background = cur;
  m.classList.remove('hidden');
}
function pickFromWheel(e) {
  var c = $('accentWheel'); if (!c) return;
  var rect = c.getBoundingClientRect(), scale = c.width / rect.width;
  var x = (e.clientX - rect.left) * scale, y = (e.clientY - rect.top) * scale;
  var dx = x - WHEEL_SIZE / 2, dy = y - WHEEL_SIZE / 2, d = Math.sqrt(dx * dx + dy * dy);
  if (d > WHEEL_R) return;
  var hue = (Math.atan2(dy, dx) / (2 * Math.PI) + 1) * 360;
  var v = (+((($('accentV') || {}).value) || 100)) / 100;
  var hex = hsvToHex(hue, Math.min(1, d / WHEEL_R), v);
  applyAccent(hex, true);
  updateAccentWheelUI();
}
function bindAccentWheel() {
  var c = $('accentWheel'); if (!c) return;
  drawAccentWheel();
  var dragging = false;
  c.addEventListener('pointerdown', function (e) {
    e.stopPropagation(); e.preventDefault();
    dragging = true;
    if (c.setPointerCapture) { try { c.setPointerCapture(e.pointerId); } catch (_) {} }
    pickFromWheel(e);
  });
  c.addEventListener('pointermove', function (e) { if (dragging) { e.stopPropagation(); pickFromWheel(e); } });
  var up = function () { dragging = false; };
  c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
  c.addEventListener('click', function (e) { e.stopPropagation(); });
  var vIn = $('accentV');
  if (vIn) vIn.oninput = function (e) {
    e.stopPropagation();
    var cur = accentSaved(), hsv = cur ? hexToHsv(cur) : null;
    var hex = hsv ? hsvToHex(hsv.h, hsv.s, (+this.value) / 100) : hsvToHex(240, 0.62, (+this.value) / 100);
    applyAccent(hex, true); updateAccentWheelUI();
  };
  /* 辅助输入：直接敲/粘贴「149, 236, 105」，凑够三个数即时生效 */
  var tri = $('rgbTriple');
  if (tri) {
    tri.oninput = function (e) {
      e.stopPropagation();
      var nums = this.value.match(/\d{1,3}/g);
      if (!nums || nums.length < 3) return;
      applyAccent(rgbHex(nums[0], nums[1], nums[2]), true);
      updateAccentWheelUI();
    };
    tri.onfocus = function () { this.select(); };
    tri.onblur = function () { updateAccentWheelUI(); };
    tri.onclick = function (e) { e.stopPropagation(); };
  }
  var hexIn = $('accentHex');
  if (hexIn) {
    hexIn.oninput = function (e) {
      e.stopPropagation();
      var h = this.value.trim();
      if (/^#?[0-9a-fA-F]{6}$/.test(h)) { applyAccent(h[0] === '#' ? h : '#' + h, true); updateAccentWheelUI(); }
    };
    hexIn.onblur = function () { updateAccentWheelUI(); };
    hexIn.onclick = function (e) { e.stopPropagation(); };
  }
  var reset = $('accentReset');
  if (reset) reset.onclick = function (e) {
    e.stopPropagation();
    applyAccent('', true); updateAccentWheelUI();
  };
  updateAccentWheelUI();
}
function refreshThemeUI() {
  var cur = themePref(), real = themeReal(cur);
  if ($('themeIco')) $('themeIco').innerHTML = THEME_ICON[real] || THEME_ICON.light;
  if ($('themeMenu')) {
    $('themeMenu').innerHTML = THEMES.map(function (it) {
      return '<button type="button" data-v="' + it.v + '" class="' + (it.v === cur ? 'on' : '') + '">' + esc(it.text) + '</button>';
    }).join('') +
      '<div class="dd-sep"></div>' +
      '<button type="button" data-act="appearance">外观设置</button>';
  }
  if ($('ddTheme')) {
    $('ddTheme').setAttribute('title', '主题 / 主题色');
  }
}
/* 「自定义」按钮弹出的选色圆盘弹窗 */
function renderAccentPanel() {
  var box = $('accentBody'); if (!box) return;
  box.innerHTML =
    '<div class="wheel-wrap"><canvas class="accent-wheel" id="accentWheel" width="' + WHEEL_SIZE + '" height="' + WHEEL_SIZE + '"></canvas>' +
    '<span class="wheel-marker hidden" id="wheelMarker"></span></div>' +
    '<div class="wheel-ctl"><span>明度</span><input type="range" class="wheel-range" id="accentV" min="40" max="100" value="100"></div>' +
    '<div class="wheel-ctl"><span>RGB</span><input class="input wheel-hex rgb-triple" id="rgbTriple" maxlength="15" inputmode="numeric" autocomplete="off" placeholder="149, 236, 105"></div>' +
    '<div class="wheel-ctl"><span>色值</span><input class="input wheel-hex" id="accentHex" maxlength="7" placeholder="' + DEFAULT_ACCENT + '">' +
    '<button type="button" class="btn btn-sm" id="accentReset">恢复默认</button></div>';
  bindAccentWheel();
}
/* ---------- 外观设置统一面板：四个子页签共用一个弹窗 ---------- */
var AP_TABS = ['accent', 'bg', 'glass', 'meta'];
var apCurrent = 'accent';
function openAppearance(tab) {
  if (AP_TABS.indexOf(tab) < 0) tab = 'accent';
  apCurrent = tab;
  var m = $('appearanceModal'); if (!m) return;
  m.querySelectorAll('.ap-tabs button').forEach(function (b) {
    b.classList.toggle('on', b.getAttribute('data-ap') === tab);
  });
  m.querySelectorAll('.ap-pane').forEach(function (p) {
    p.classList.toggle('hidden', p.getAttribute('data-pane') !== tab);
  });
  if (tab === 'accent') renderAccentPanel();
  else if (tab === 'bg') renderChatBgPanel();
  else if (tab === 'glass') renderGlassPanel();
  else if (tab === 'meta') renderMetaPanel();
  var pk = $('bgcPick');                    // 「从本地选图片」只在聊天背景页签显示（与恢复默认/完成同一行）
  if (pk) pk.classList.toggle('hidden', tab !== 'bg');
  m.classList.remove('hidden');
}
function closeAppearance() { var m = $('appearanceModal'); if (m) m.classList.add('hidden'); }
/* 旧入口别名：保留调用点不报错，统一转到外观面板对应页签 */
function openAccentModal() { openAppearance('accent'); }
function closeAccentModal() { closeAppearance(); }
function applyTheme(pref, remember) {
  document.documentElement.setAttribute('data-theme', themeReal(pref));
  if (remember) {
    try {
      if (pref === 'auto') localStorage.removeItem('lt_theme');
      else localStorage.setItem('lt_theme', pref);
    } catch (e) {}
  }
  applyAccent(undefined, undefined);   // 明暗变化后重算柔和/描边透明度
  applyGlass();                        // 玻璃底色明暗跟着换
  applyMeta();                         // 描边阴影按明暗换
  applyChatBg();                       // 预设纯色有明/暗两套
  refreshThemeUI();
}

/* ---------- 工具 ---------- */
function toast(msg) {
  var t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.add('hidden'); }, 2600);
}
/* ---------- Freebox 风格弹窗：替代浏览器 confirm / prompt，上下留白 ---------- */
function askDialog(opt) {
  opt = opt || {};
  return new Promise(function (resolve) {
    var mask = document.createElement('div');
    mask.className = 'cfdlg-mask';
    var field = opt.input
      ? '<label class="field dlg-field"><span>' + esc(opt.inputLabel || '') + '</span>' +
        '<input class="input" id="dlgInput" type="' + (opt.inputType || 'text') + '" ' +
        'autocomplete="' + (opt.inputType === 'password' ? 'new-password' : 'off') + '" ' +
        (opt.inputType === 'password' ? 'readonly ' : '') +
        'placeholder="' + esc(opt.placeholder || '') + '"></label>'
      : '';
    mask.innerHTML = '<div class="cfdlg">' +
      '<h4>' + esc(opt.title || '请确认') + '</h4>' +
      '<div class="cfdlg-body">' + esc(opt.text || '') + '</div>' + field +
      '<div class="dlg-err" id="dlgErr"></div>' +
      '<div class="cfdlg-foot">' +
      '<button class="btn" data-no>' + esc(opt.cancelText || '取消') + '</button>' +
      '<button class="btn ' + (opt.danger ? 'btn-danger' : 'btn-primary') + '" data-yes>' + esc(opt.okText || '确定') + '</button>' +
      '</div></div>';
    document.body.appendChild(mask);
    var input = mask.querySelector('#dlgInput'), err = mask.querySelector('#dlgErr');
    // 密码框防自动填充：先挂 readonly + new-password，用户聚焦或触摸时才解锁并清空，
    // 这样浏览器密码管理器不会把记住的密码直接填进「一键清除」这类危险确认弹窗
    if (input && opt.inputType === 'password') {
      input.value = '';
      input.addEventListener('focus', function () {
        if (input.hasAttribute('readonly')) { input.removeAttribute('readonly'); input.value = ''; }
      });
      mask.addEventListener('pointerdown', function (e) {
        if (e.target === input && input.hasAttribute('readonly')) {
          input.removeAttribute('readonly'); input.value = '';
        }
      });
    }
    var closed = false;
    function done(v) {
      if (closed) return; closed = true;
      mask.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    }
    function ok() {
      if (opt.validate) {
        var msg = opt.validate(input ? input.value : true);
        if (msg) { err.textContent = msg; if (input) input.focus(); return; }
      }
      done(input ? input.value : true);
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); done(null); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.stopPropagation(); e.preventDefault(); ok(); }
    }
    mask.addEventListener('click', function (e) {
      if (e.target === mask) return done(null);
      if (e.target.closest('[data-yes]')) return ok();
      if (e.target.closest('[data-no]')) return done(null);
    });
    document.addEventListener('keydown', onKey, true);
    setTimeout(function () { if (input) input.focus(); else mask.querySelector('[data-yes]').focus(); }, 30);
  });
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function fmtSize(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}
function fmtTime(ts) {
  var d = new Date((Number(ts) || 0) * 1000);
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
}
function p2(n) { return String(n).padStart(2, '0'); }
function isImage(m) { return /^image\//i.test(m || ''); }
function isVideo(m) { return /^video\//i.test(m || ''); }
/* 文件类型角标：取后缀文字 + 配色（参考微信文件卡片的彩色标） */
function fileTypeTag(mime, name) {
  var ext = (name || '').split('.').pop().toLowerCase();
  if (!ext || ext === name || ext.length > 5) ext = '';
  var map = {
    pdf: '#e5503c',
    apk: '#07c160', exe: '#07c160', msi: '#07c160', dmg: '#07c160', deb: '#07c160',
    zip: '#f0a020', rar: '#f0a020', '7z': '#f0a020', tar: '#f0a020', gz: '#f0a020', iso: '#f0a020',
    doc: '#3a7bd5', docx: '#3a7bd5', rtf: '#3a7bd5',
    xls: '#1e9e5a', xlsx: '#1e9e5a', csv: '#1e9e5a',
    ppt: '#e8622d', pptx: '#e8622d',
    jpg: '#5c8cf5', jpeg: '#5c8cf5', png: '#5c8cf5', gif: '#5c8cf5', webp: '#5c8cf5', heic: '#5c8cf5',
    mp4: '#9b5de5', mkv: '#9b5de5', avi: '#9b5de5', mov: '#9b5de5',
    mp3: '#d94ba1', flac: '#d94ba1', wav: '#d94ba1',
    txt: '#7c8b9c', md: '#7c8b9c', json: '#7c8b9c', log: '#7c8b9c'
  };
  var color = map[ext];
  if (!color) {
    if (isImage(mime)) color = '#5c8cf5';
    else if (isVideo(mime)) color = '#9b5de5';
    else if (/audio/i.test(mime)) color = '#d94ba1';
    else if (/pdf/i.test(mime)) color = '#e5503c';
    else if (/zip|rar|7z|compress/i.test(mime)) color = '#f0a020';
    else color = '#7c8b9c';
  }
  return { tag: (ext || 'FILE').toUpperCase(), color: color };
}

/* ---------- 文件图标（Bootstrap Icons，MIT 协议，内联 SVG 不依赖网络/字体） ---------- */
var FILE_GLYPH = {
  "photo": "<g fill=\"currentColor\"><path d=\"M6.002 5.5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0\"/><path d=\"M2.002 1a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V3a2 2 0 0 0-2-2zm12 1a1 1 0 0 1 1 1v6.5l-3.777-1.947a.5.5 0 0 0-.577.093l-3.71 3.71l-2.66-1.772a.5.5 0 0 0-.63.062L1.002 12V3a1 1 0 0 1 1-1z\"/></g>",
  "movie": "<path fill=\"currentColor\" d=\"M0 1a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H1a1 1 0 0 1-1-1zm4 0v6h8V1zm8 8H4v6h8zM1 1v2h2V1zm2 3H1v2h2zM1 7v2h2V7zm2 3H1v2h2zm-2 3v2h2v-2zM15 1h-2v2h2zm-2 3v2h2V4zm2 3h-2v2h2zm-2 3v2h2v-2zm2 3h-2v2h2z\"/>",
  "music": "<g fill=\"currentColor\"><path d=\"M6 13c0 1.105-1.12 2-2.5 2S1 14.105 1 13s1.12-2 2.5-2s2.5.896 2.5 2m9-2c0 1.105-1.12 2-2.5 2s-2.5-.895-2.5-2s1.12-2 2.5-2s2.5.895 2.5 2\"/><path fill-rule=\"evenodd\" d=\"M14 11V2h1v9zM6 3v10H5V3z\"/><path d=\"M5 2.905a1 1 0 0 1 .9-.995l8-.8a1 1 0 0 1 1.1.995V3L5 4z\"/></g>",
  "android": "<path fill=\"currentColor\" d=\"m10.213 1.471l.691-1.26q.069-.124-.048-.192q-.128-.057-.195.058l-.7 1.27A4.8 4.8 0 0 0 8.005.941q-1.032 0-1.956.404l-.7-1.27Q5.281-.037 5.154.02q-.117.069-.049.193l.691 1.259a4.25 4.25 0 0 0-1.673 1.476A3.7 3.7 0 0 0 3.5 5.02h9q0-1.125-.623-2.072a4.27 4.27 0 0 0-1.664-1.476ZM6.22 3.303a.37.37 0 0 1-.267.11a.35.35 0 0 1-.263-.11a.37.37 0 0 1-.107-.264a.37.37 0 0 1 .107-.265a.35.35 0 0 1 .263-.11q.155 0 .267.11a.36.36 0 0 1 .112.265a.36.36 0 0 1-.112.264m4.101 0a.35.35 0 0 1-.262.11a.37.37 0 0 1-.268-.11a.36.36 0 0 1-.112-.264q0-.154.112-.265a.37.37 0 0 1 .268-.11q.155 0 .262.11a.37.37 0 0 1 .107.265q0 .153-.107.264M3.5 11.77q0 .441.311.75q.311.306.76.307h.758l.01 2.182q0 .414.292.703a.96.96 0 0 0 .7.288a.97.97 0 0 0 .71-.288a.95.95 0 0 0 .292-.703v-2.182h1.343v2.182q0 .414.292.703a.97.97 0 0 0 .71.288a.97.97 0 0 0 .71-.288a.95.95 0 0 0 .292-.703v-2.182h.76q.436 0 .749-.308q.31-.307.311-.75V5.365h-9zm10.495-6.587a.98.98 0 0 0-.702.278a.9.9 0 0 0-.293.685v4.063q0 .406.293.69a.97.97 0 0 0 .702.284q.42 0 .712-.284a.92.92 0 0 0 .293-.69V6.146a.9.9 0 0 0-.293-.685a1 1 0 0 0-.712-.278m-12.702.283a1 1 0 0 1 .712-.283q.41 0 .702.283a.9.9 0 0 1 .293.68v4.063a.93.93 0 0 1-.288.69a.97.97 0 0 1-.707.284a1 1 0 0 1-.712-.284a.92.92 0 0 1-.293-.69V6.146q0-.396.293-.68\"/>",
  "windows": "<path fill=\"currentColor\" d=\"M6.555 1.375L0 2.237v5.45h6.555zM0 13.795l6.555.933V8.313H0zm7.278-5.4l.026 6.378L16 16V8.395zM16 0L7.33 1.244v6.414H16z\"/>",
  "apple": "<defs><path id=\"SVG67go7b2R\" d=\"M11.182.008C11.148-.03 9.923.023 8.857 1.18c-1.066 1.156-.902 2.482-.878 2.516s1.52.087 2.475-1.258s.762-2.391.728-2.43m3.314 11.733c-.048-.096-2.325-1.234-2.113-3.422s1.675-2.789 1.698-2.854s-.597-.79-1.254-1.157a3.7 3.7 0 0 0-1.563-.434c-.108-.003-.483-.095-1.254.116c-.508.139-1.653.589-1.968.607c-.316.018-1.256-.522-2.267-.665c-.647-.125-1.333.131-1.824.328c-.49.196-1.422.754-2.074 2.237c-.652 1.482-.311 3.83-.067 4.56s.625 1.924 1.273 2.796c.576.984 1.34 1.667 1.659 1.899s1.219.386 1.843.067c.502-.308 1.408-.485 1.766-.472c.357.013 1.061.154 1.782.539c.571.197 1.111.115 1.652-.105c.541-.221 1.324-1.059 2.238-2.758q.52-1.185.473-1.282\"/></defs><g fill=\"currentColor\"><use href=\"#SVG67go7b2R\"/><use href=\"#SVG67go7b2R\"/></g>",
  "linux": "<g fill=\"currentColor\"><path d=\"M8.996 4.497c.104-.076.1-.168.186-.158s.022.102-.098.207c-.12.104-.308.243-.46.323c-.291.152-.631.336-.993.336s-.647-.167-.853-.33c-.102-.082-.186-.162-.248-.221c-.11-.086-.096-.207-.052-.204c.075.01.087.109.134.153c.064.06.144.137.241.214c.195.154.454.304.778.304s.702-.19.932-.32c.13-.073.297-.204.433-.304M7.34 3.781c.055-.02.123-.031.174-.003c.011.006.024.021.02.034c-.012.038-.074.032-.11.05c-.032.017-.057.052-.093.054c-.034 0-.086-.012-.09-.046c-.007-.044.058-.072.1-.089m.581-.003c.05-.028.119-.018.173.003c.041.017.106.045.1.09c-.004.033-.057.046-.09.045c-.036-.002-.062-.037-.093-.053c-.036-.019-.098-.013-.11-.051c-.004-.013.008-.028.02-.034\"/><path fill-rule=\"evenodd\" d=\"M8.446.019c2.521.003 2.38 2.66 2.364 4.093c-.01.939.509 1.574 1.04 2.244c.474.56 1.095 1.38 1.45 2.32c.29.765.402 1.613.115 2.465a.8.8 0 0 1 .254.152l.001.002c.207.175.271.447.329.698c.058.252.112.488.224.615c.344.382.494.667.48.922c-.015.254-.203.43-.435.57c-.465.28-1.164.491-1.586 1.002c-.443.527-.99.83-1.505.871a1.25 1.25 0 0 1-1.256-.716v-.001a1 1 0 0 1-.078-.21c-.67.038-1.252-.165-1.718-.128c-.687.038-1.116.204-1.506.206c-.151.331-.445.547-.808.63c-.5.114-1.126 0-1.743-.324c-.577-.306-1.31-.278-1.85-.39c-.27-.057-.51-.157-.626-.384c-.116-.226-.095-.538.07-.988c.051-.16.012-.398-.026-.648a2.5 2.5 0 0 1-.037-.369c0-.133.022-.265.087-.386v-.002c.14-.266.368-.377.577-.451s.397-.125.53-.258c.143-.15.27-.374.443-.56q.036-.037.073-.07c-.081-.538.007-1.105.192-1.662c.393-1.18 1.223-2.314 1.811-3.014c.502-.713.65-1.287.701-2.016c.042-.997-.705-3.974 2.112-4.2q.168-.015.321-.013m2.596 10.866l-.03.016c-.223.121-.348.337-.427.656c-.08.32-.107.733-.13 1.206v.001c-.023.37-.192.824-.31 1.267s-.176.862-.036 1.128v.002c.226.452.608.636 1.051.601s.947-.304 1.36-.795c.474-.576 1.218-.796 1.638-1.05c.21-.126.324-.242.333-.4c.009-.157-.097-.403-.425-.767c-.17-.192-.217-.462-.274-.71c-.056-.247-.122-.468-.26-.585l-.001-.001c-.18-.157-.356-.17-.565-.164q-.069.001-.14.005c-.239.275-.805.612-1.197.508c-.359-.09-.562-.508-.587-.918m-7.204.03H3.83c-.189.002-.314.09-.44.225c-.149.158-.276.382-.445.56v.002h-.002c-.183.184-.414.239-.61.31c-.195.069-.353.143-.46.35v.002c-.085.155-.066.378-.029.624c.038.245.096.507.018.746v.002l-.001.002c-.157.427-.155.678-.082.822c.074.143.235.22.48.272c.493.103 1.26.069 1.906.41c.583.305 1.168.404 1.598.305c.431-.098.712-.369.75-.867v-.002c.029-.292-.195-.673-.485-1.052c-.29-.38-.633-.752-.795-1.09v-.002l-.61-1.11c-.21-.286-.43-.462-.68-.5a1 1 0 0 0-.106-.008M9.584 4.85c-.14.2-.386.37-.695.467c-.147.048-.302.17-.495.28a1.3 1.3 0 0 1-.74.19a.97.97 0 0 1-.582-.227c-.14-.113-.25-.237-.394-.322a3 3 0 0 1-.192-.126c-.063 1.179-.85 2.658-1.226 3.511a5.4 5.4 0 0 0-.43 1.917c-.68-.906-.184-2.066.081-2.568c.297-.55.343-.701.27-.649c-.266.436-.685 1.13-.848 1.844c-.085.372-.1.749.01 1.097c.11.349.345.67.766.931c.573.351.963.703 1.193 1.015s.302.584.23.777a.4.4 0 0 1-.212.22a.7.7 0 0 1-.307.056l.184.235c.094.124.186.249.266.375c1.179.805 2.567.496 3.568-.218c.1-.342.197-.664.212-.903c.024-.474.05-.896.136-1.245s.244-.634.53-.791a1 1 0 0 1 .138-.061q.005-.045.013-.087c.082-.546.569-.572 1.18-.303c.588.266.81.499.71.814h.13c.122-.398-.133-.69-.822-1.025l-.137-.06a2.35 2.35 0 0 0-.012-1.113c-.188-.79-.704-1.49-1.098-1.838c-.072-.003-.065.06.081.203c.363.333 1.156 1.532.727 2.644a1.2 1.2 0 0 0-.342-.043c-.164-.907-.543-1.66-.735-2.014c-.359-.668-.918-2.036-1.158-2.983M7.72 3.503a1 1 0 0 0-.312.053c-.268.093-.447.286-.559.391c-.022.021-.05.04-.119.091s-.172.126-.321.238q-.198.151-.13.38c.046.15.192.325.459.476c.166.098.28.23.41.334a1 1 0 0 0 .215.133a.9.9 0 0 0 .298.066c.282.017.49-.068.673-.173s.34-.233.518-.29c.365-.115.627-.345.709-.564a.37.37 0 0 0-.01-.309c-.048-.096-.148-.187-.318-.257h-.001c-.354-.151-.507-.162-.705-.29c-.321-.207-.587-.28-.807-.279m-.89-1.122h-.025a.4.4 0 0 0-.278.135a.76.76 0 0 0-.191.334a1.2 1.2 0 0 0-.051.445v.001c.01.162.041.299.102.436c.05.116.109.204.183.274l.089-.065l.117-.09l-.023-.018a.4.4 0 0 1-.11-.161a.7.7 0 0 1-.054-.22v-.01a.7.7 0 0 1 .014-.234a.4.4 0 0 1 .08-.179q.056-.069.126-.073h.013a.18.18 0 0 1 .123.05c.045.04.08.09.11.162a.7.7 0 0 1 .054.22v.01a.7.7 0 0 1-.002.17a1.1 1.1 0 0 1 .317-.143a1.3 1.3 0 0 0 .002-.194V3.23a1.2 1.2 0 0 0-.102-.437a.8.8 0 0 0-.227-.31a.4.4 0 0 0-.268-.102m1.95-.155a.63.63 0 0 0-.394.14a.9.9 0 0 0-.287.376a1.2 1.2 0 0 0-.1.51v.015q0 .079.01.152c.114.027.278.074.406.138a1 1 0 0 1-.011-.172a.8.8 0 0 1 .058-.278a.5.5 0 0 1 .139-.2a.26.26 0 0 1 .182-.069a.26.26 0 0 1 .178.081c.055.054.094.12.124.21c.029.086.042.17.04.27l-.002.012a.8.8 0 0 1-.057.277c-.024.059-.089.106-.122.145c.046.016.09.03.146.052a5 5 0 0 1 .248.102a1.2 1.2 0 0 0 .244-.763a1.2 1.2 0 0 0-.11-.495a.9.9 0 0 0-.294-.37a.64.64 0 0 0-.39-.133z\"/></g>",
  "pdf": "<g fill=\"currentColor\"><path d=\"M14 14V4.5L9.5 0H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2M9.5 3A1.5 1.5 0 0 0 11 4.5h2V14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1h5.5z\"/><path d=\"M4.603 14.087a.8.8 0 0 1-.438-.42c-.195-.388-.13-.776.08-1.102c.198-.307.526-.568.897-.787a7.7 7.7 0 0 1 1.482-.645a20 20 0 0 0 1.062-2.227a7.3 7.3 0 0 1-.43-1.295c-.086-.4-.119-.796-.046-1.136c.075-.354.274-.672.65-.823c.192-.077.4-.12.602-.077a.7.7 0 0 1 .477.365c.088.164.12.356.127.538c.007.188-.012.396-.047.614c-.084.51-.27 1.134-.52 1.794a11 11 0 0 0 .98 1.686a5.8 5.8 0 0 1 1.334.05c.364.066.734.195.96.465c.12.144.193.32.2.518c.007.192-.047.382-.138.563a1.04 1.04 0 0 1-.354.416a.86.86 0 0 1-.51.138c-.331-.014-.654-.196-.933-.417a5.7 5.7 0 0 1-.911-.95a11.7 11.7 0 0 0-1.997.406a11.3 11.3 0 0 1-1.02 1.51c-.292.35-.609.656-.927.787a.8.8 0 0 1-.58.029m1.379-1.901q-.25.115-.459.238c-.328.194-.541.383-.647.547c-.094.145-.096.25-.04.361q.016.032.026.044l.035-.012c.137-.056.355-.235.635-.572a8 8 0 0 0 .45-.606m1.64-1.33a13 13 0 0 1 1.01-.193a12 12 0 0 1-.51-.858a21 21 0 0 1-.5 1.05zm2.446.45q.226.245.435.41c.24.19.407.253.498.256a.1.1 0 0 0 .07-.015a.3.3 0 0 0 .094-.125a.44.44 0 0 0 .059-.2a.1.1 0 0 0-.026-.063c-.052-.062-.2-.152-.518-.209a4 4 0 0 0-.612-.053zM8.078 7.8a7 7 0 0 0 .2-.828q.046-.282.038-.465a.6.6 0 0 0-.032-.198a.5.5 0 0 0-.145.04c-.087.035-.158.106-.196.283c-.04.192-.03.469.046.822q.036.167.09.346z\"/></g>",
  "zip": "<g fill=\"currentColor\"><path d=\"M5 7.5a1 1 0 0 1 1-1h1a1 1 0 0 1 1 1v.938l.4 1.599a1 1 0 0 1-.416 1.074l-.93.62a1 1 0 0 1-1.11 0l-.929-.62a1 1 0 0 1-.415-1.074L5 8.438zm2 0H6v.938a1 1 0 0 1-.03.243l-.4 1.598l.93.62l.929-.62l-.4-1.598A1 1 0 0 1 7 8.438z\"/><path d=\"M14 4.5V14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V2a2 2 0 0 1 2-2h5.5zm-3 0A1.5 1.5 0 0 1 9.5 3V1h-2v1h-1v1h1v1h-1v1h1v1H6V5H5V4h1V3H5V2h1V1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V4.5z\"/></g>",
  "doc": "<g fill=\"currentColor\"><path d=\"M5.485 6.879a.5.5 0 1 0-.97.242l1.5 6a.5.5 0 0 0 .967.01L8 9.402l1.018 3.73a.5.5 0 0 0 .967-.01l1.5-6a.5.5 0 0 0-.97-.242l-1.036 4.144l-.997-3.655a.5.5 0 0 0-.964 0l-.997 3.655L5.485 6.88z\"/><path d=\"M14 14V4.5L9.5 0H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2M9.5 3A1.5 1.5 0 0 0 11 4.5h2V14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1h5.5z\"/></g>",
  "xls": "<g fill=\"currentColor\"><path d=\"M5.884 6.68a.5.5 0 1 0-.768.64L7.349 10l-2.233 2.68a.5.5 0 0 0 .768.64L8 10.781l2.116 2.54a.5.5 0 0 0 .768-.641L8.651 10l2.233-2.68a.5.5 0 0 0-.768-.64L8 9.219l-2.116-2.54z\"/><path d=\"M14 14V4.5L9.5 0H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2M9.5 3A1.5 1.5 0 0 0 11 4.5h2V14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1h5.5z\"/></g>",
  "ppt": "<g fill=\"currentColor\"><path d=\"M7 5.5a1 1 0 0 0-1 1V13a.5.5 0 0 0 1 0v-2h1.188a2.75 2.75 0 0 0 0-5.5zM8.188 10H7V6.5h1.188a1.75 1.75 0 1 1 0 3.5\"/><path d=\"M14 4.5V14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V2a2 2 0 0 1 2-2h5.5zm-3 0A1.5 1.5 0 0 1 9.5 3V1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V4.5z\"/></g>",
  "text": "<g fill=\"currentColor\"><path d=\"M5.5 7a.5.5 0 0 0 0 1h5a.5.5 0 0 0 0-1zM5 9.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 0 1h-5a.5.5 0 0 1-.5-.5m0 2a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 0 1h-2a.5.5 0 0 1-.5-.5\"/><path d=\"M9.5 0H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V4.5zm0 1v2A1.5 1.5 0 0 0 11 4.5h2V14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1z\"/></g>",
  "code": "<g fill=\"currentColor\"><path d=\"M14 4.5V14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V2a2 2 0 0 1 2-2h5.5zm-3 0A1.5 1.5 0 0 1 9.5 3V1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V4.5z\"/><path d=\"M8.646 6.646a.5.5 0 0 1 .708 0l2 2a.5.5 0 0 1 0 .708l-2 2a.5.5 0 0 1-.708-.708L10.293 9L8.646 7.354a.5.5 0 0 1 0-.708m-1.292 0a.5.5 0 0 0-.708 0l-2 2a.5.5 0 0 0 0 .708l2 2a.5.5 0 0 0 .708-.708L5.707 9l1.647-1.646a.5.5 0 0 0 0-.708\"/></g>",
};
function fileGlyphKey(mime, name) {
  var ext = (name || '').split('.').pop().toLowerCase();
  if (!ext || ext === name) ext = '';
  if (isImage(mime)) return 'photo';
  if (isVideo(mime)) return 'movie';
  if (/audio/i.test(mime)) return 'music';
  if (ext === 'apk' || /android\.package/i.test(mime || '')) return 'android';
  if (['exe', 'msi', 'bat', 'cmd'].indexOf(ext) >= 0 || /msdownload|x-msdos/i.test(mime || '')) return 'windows';
  if (['dmg', 'pkg'].indexOf(ext) >= 0) return 'apple';
  if (['deb', 'appimage', 'rpm'].indexOf(ext) >= 0) return 'linux';
  if (ext === 'pdf' || /pdf/i.test(mime || '')) return 'pdf';
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso'].indexOf(ext) >= 0) return 'zip';
  if (['doc', 'docx', 'rtf', 'odt', 'pages'].indexOf(ext) >= 0) return 'doc';
  if (['xls', 'xlsx', 'csv', 'ods', 'numbers'].indexOf(ext) >= 0) return 'xls';
  if (['ppt', 'pptx', 'odp', 'key'].indexOf(ext) >= 0) return 'ppt';
  if (['txt', 'md', 'log', 'ini', 'conf', 'cfg', 'srt', 'ass'].indexOf(ext) >= 0) return 'text';
  if (['json', 'xml', 'yml', 'yaml', 'js', 'ts', 'jsx', 'tsx', 'html', 'htm', 'css', 'py', 'sh', 'sql', 'java', 'go', 'rs', 'c', 'cpp'].indexOf(ext) >= 0) return 'code';
  return 'file';
}
function hexA(hex, a) {
  var h = String(hex || '').replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  var n = parseInt(h, 16);
  if (!isFinite(n)) return 'transparent';
  return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
}
/* 文件列表左侧图标：彩色圆角块 + 对应类型图形 */
function fileIcon(mime, name) {
  var t = fileTypeTag(mime, name);
  var key = fileGlyphKey(mime, name);
  if (key === 'file') {
    /* 认不出的格式：不放通用文档图标，直接拿扩展名当标签（和聊天卡片一致） */
    return '<div class="lib-ico lib-ico-tag" style="background:' + t.color + '">' +
      esc(t.tag) + '</div>';
  }
  return '<div class="lib-ico" style="color:' + t.color + ';background:' + hexA(t.color, 0.13) + '">' +
    '<svg viewBox="0 0 16 16" width="19" height="19" fill="currentColor">' + FILE_GLYPH[key] + '</svg></div>';
}

/* ---------- 网络 ---------- */
function api(path, opts) {
  opts = opts || {};
  var init = { method: opts.method || 'GET', headers: opts.headers || {}, credentials: 'same-origin' };
  if (opts.body !== undefined) {
    if (opts.raw) { init.body = opts.body; }
    else { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  }
  return fetch(path, init).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (d) {
      if (!r.ok || d.ok === false) { var e = new Error(d.error || ('请求失败 ' + r.status)); e.status = r.status; throw e; }
      return d;
    });
  });
}

/* ---------- 登录 / 初始化 ---------- */
function showAuth(needSetup) {
  state.needSetup = needSetup;
  $('app').classList.add('hidden');
  $('authScreen').classList.remove('hidden');
  $('authTitle').textContent = needSetup ? '创建管理员账号' : '文件传输助手';
  $('authSub').textContent = needSetup ? '首次使用，设置管理员账号开始' : '登录你的账号，收发只属于你的文件';
  $('authSubmit').textContent = needSetup ? '创建并进入' : '登录';
  $('rememberRow').classList.toggle('hidden', needSetup);
  /* 公共电脑模式：把密码框恢复成可输入状态（上次提交时可能被摘掉类型/只读过） */
  var ap = $('authPass');
  ap.type = 'password'; ap.value = ''; ap.removeAttribute('readonly');
  /* 回显：账号名总是回显；勾过「记住密码」的连密码一起回填，直接点登录即可 */
  if (!needSetup && !publicPC()) {
    var hasSaved = false;
    try {
      var lu = localStorage.getItem('ltLoginUser');
      if (lu) $('authUser').value = lu;
      var lp = localStorage.getItem('ltSavedPass');
      if (lp && lu) {
        $('authPass').value = decodeURIComponent(atob(lp));
        $('authRemember').checked = true;
        hasSaved = true;
      }
    } catch (e) { }
    $('btnClearSaved').classList.toggle('hidden', !hasSaved);
  } else {
    $('btnClearSaved').classList.add('hidden');
  }
  $('authUser').focus();
}
function showApp() {
  $('authScreen').classList.add('hidden');
  $('app').classList.remove('hidden');
  renderUserAvatar();
  refreshAvatarBlock();
  $('panelAccount').classList.toggle('hidden', false);
  var addRow = $('rowAddUser');
  if (addRow) addRow.hidden = !(state.user && state.user.is_admin);
  $('accountDesc').textContent = (state.user && state.user.is_admin) ? '创建、重置、删除账号' : '修改我自己的登录密码';
  $('lanWarn').classList.toggle('hidden', !state.lanWarn);
  if (state.lanWarn) $('lanWarn').innerHTML = state.lanWarn;
}

/* ---------- 头像（默认：管理员=机器人，普通用户=灰色人形；可自定义上传） ---------- */
var PEN_SVG = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';
function avDefIcon(u) {
  var admin = !!(u && (u.is_owner || u.is_admin));
  if (u && u.avatar) {
    return '<img class="av-img" src="/api/avatar/' + u.id + '?v=' + u.avatar + '" alt="">';
  }
  var ico = admin
    ? '<svg viewBox="0 0 24 24" width="56%" height="56%" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.4v2.6"/><rect x="4.5" y="5" width="15" height="11.6" rx="3.2"/><circle cx="9.2" cy="10.3" r="1.35" fill="currentColor" stroke="none"/><circle cx="14.8" cy="10.3" r="1.35" fill="currentColor" stroke="none"/><path d="M9.6 13.4h4.8"/><path d="M2.9 9.6v3M21.1 9.6v3"/></svg>'
    : '<svg viewBox="0 0 24 24" width="56%" height="56%" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.4" r="3.6"/><path d="M4.6 20.2c1.3-4 4.2-5.9 7.4-5.9s6.1 1.9 7.4 5.9"/></svg>';
  return '<span class="avdef' + (admin ? ' avdef-admin' : ' avdef-user') + '">' + ico + '</span>';
}
function renderUserAvatar() {
  var u = state.user;
  ['userAv'].forEach(function (id) {
    var el = $(id); if (!el) return;
    el.innerHTML = avDefIcon(u);
  });
  // 菜单顶部用户名：超长截断（CSS 再兜一层省略号）
  var nm = $('umhName');
  if (nm) {
    var name = (u && u.username) || '未登录';
    nm.textContent = name.length > 12 ? name.slice(0, 12) + '…' : name;
    nm.title = name;
  }
}
function refreshAvatarBlock() {
  var box = $('avatarBlock'); if (!box) return;
  var u = state.user || {};
  // 头像 + hover 笔形编辑角标（点击 → 选图 → 裁剪弹窗）
  box.innerHTML = '<span class="av-wrap" id="avWrap" title="更换头像">' + avDefIcon(u) +
    '<span class="av-pen">' + PEN_SVG + '</span></span>';
  $('avWrap').onclick = function () { $('avatarInput').click(); };
}
function onAvatarPicked(file) {
  if (!file) return;
  if (!/^image\//.test(file.type || '')) return toast('请选择图片文件');
  if (file.size > 8 * 1024 * 1024) return toast('图片不能超过 8MB');
  var fr = new FileReader();
  fr.onload = function () { openCrop(String(fr.result)); };
  fr.onerror = function () { toast('图片读取失败'); };
  fr.readAsDataURL(file);
}
function uploadAvatar(dataUrl) {
  api('/api/me/avatar', { method: 'POST', body: { data: dataUrl } })
    .then(function (d) {
      state.user = d.user;
      refreshAvatarBlock(); renderUserAvatar();
      $('chatList').innerHTML = ''; state.lastMsgId = 0; loadMessages();
      toast('头像已更新');
    })
    .catch(function (e) { toast(e.message); });
}

/* ---------- 聊天背景（预设色 / 自定义图片，每账号一份存在服务端） ---------- */
var CHATBG_TICK = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>';

function chatBgValue() { return (state.user && state.user.chatbg) || ''; }

/* 预设纯色（明/暗各一套）：铺到全屏背景层，顶栏和输入区也能吃到 */
var CHATBG_PRESET = {
  gray:  { light: '#ececec', dark: '#141619' },
  paper: { light: '#f6efdf', dark: '#20201a' },
  green: { light: '#e6f1e2', dark: '#16211a' }
};

/* 背景铺在 #bgLayer（全屏固定层），聊天区自身透明 —— 这样顶栏 / 输入区
   的磨砂玻璃背后有图可磨，不再是压在纯白上什么都磨不出来 */
function applyChatBg() {
  var el = $('chatList'); if (!el) return;
  var layer = $('bgLayer');
  var v = chatBgValue();
  el.classList.remove('bg-preset', 'bg-img', 'has-bg');
  el.removeAttribute('data-bgpreset');
  el.style.backgroundImage = '';
  if (layer) { layer.classList.remove('on'); layer.style.backgroundImage = ''; layer.style.backgroundColor = ''; }
  var url = '';
  if (v.indexOf('file:') === 0) {
    url = 'url("/api/wallpaper/' + encodeURIComponent(v.slice(5)) + '")';
  } else if (v.indexOf('img:') === 0) {
    url = 'url("/api/chatbg/' + state.user.id + '?v=' + encodeURIComponent(v.slice(4)) + '")';
  } else if (v.indexOf('bing:') === 0) {
    url = 'url("/api/bing/img/' + v.slice(5) + '")';
  } else if (v.indexOf('preset:') === 0) {
    var p = CHATBG_PRESET[v.slice(7)];
    if (p && layer) {
      layer.style.backgroundColor = document.documentElement.getAttribute('data-theme') === 'dark' ? p.dark : p.light;
      layer.classList.add('on');
      el.classList.add('has-bg');
    }
    document.body.classList.toggle('has-wall', !!(p && layer));
    return;
  }
  if (url && layer) {
    layer.style.backgroundImage = url;
    layer.classList.add('on');
    el.classList.add('has-bg');
  }
  // 选了背景：框外那圈柔光收掉，只留实心底色
  document.body.classList.toggle('has-wall', !!(url || layer.classList.contains('on')));
}

/* ---------- 玻璃效果：磨砂开关 / 模糊 / 不透明度 / 饱和度（存本机） ---------- */
var GLASS_DEF = { on: 1, blur: 20, alpha: 52, sat: 180 };
var GLASS_PRESETS = [
  { k: 'thin',  name: '清透', blur: 8,  alpha: 30, sat: 140 },
  { k: 'std',   name: '标准', blur: 20, alpha: 52, sat: 180 },
  { k: 'thick', name: '浓雾', blur: 34, alpha: 78, sat: 200 }
];
/* 开关存的是 0/1（也可能是老数据的 true/false），缺省才用默认值 */
function flagOf(raw, k, d) {
  var v = raw[k];
  if (v === undefined || v === null || v === '') return d;
  return v ? 1 : 0;
}
function glassCfg() {
  var raw = {};
  try { raw = JSON.parse(localStorage.getItem('lt_glass') || 'null') || {}; } catch (e) { raw = {}; }
  function num(k, d) {
    var v = raw[k];
    if (v === undefined || v === null || v === '') return d;
    v = +v; return isFinite(v) ? v : d;
  }
  return {
    on: flagOf(raw, 'on', GLASS_DEF.on),
    blur: Math.max(0, Math.min(40, Math.round(num('blur', GLASS_DEF.blur)))),
    alpha: Math.max(6, Math.min(95, Math.round(num('alpha', GLASS_DEF.alpha)))),
    sat: Math.max(100, Math.min(260, Math.round(num('sat', GLASS_DEF.sat))))
  };
}
function saveGlass(c) {
  try { localStorage.setItem('lt_glass', JSON.stringify(c)); } catch (e) {}
}
function applyGlass(cfg) {
  var c = cfg || glassCfg();
  var root = document.documentElement;
  var dark = root.getAttribute('data-theme') === 'dark';
  if (!c.on) {
    /* 关：实色不透明 + 无高光 + 无模糊 —— 与液态玻璃拉开明显差距 */
    var solid = dark ? '#161d29' : '#f4f7fb';
    var solid2 = dark ? '#111824' : '#fbfcfe';
    root.style.setProperty('--glass', solid);
    root.style.setProperty('--glass-2', solid2);
    root.style.setProperty('--glass-fill', solid);
    root.style.setProperty('--glass-fill-2', solid2);
    root.style.setProperty('--glass-blur', 'none');
    root.style.setProperty('--glass-rim', 'none');
    root.style.setProperty('--glass-edge', 'none');
    root.style.setProperty('--glass-line', dark ? 'rgba(255,255,255,.10)' : 'rgba(120,140,170,.26)');
    root.style.setProperty('--field-bg', dark ? 'rgba(255,255,255,.07)' : '#fff');
    return;
  }
  /* 开：仿苹果液态玻璃 —— 斜向镜面高光 + 半透明底 + 边缘折射亮边 + 轻微提亮 */
  var a = c.alpha / 100, a2 = Math.min(0.97, a + 0.14);
  var base = dark ? '14,19,28' : '255,255,255';
  var sheen = dark
    ? 'linear-gradient(135deg,rgba(255,255,255,.16),rgba(255,255,255,.02) 44%,rgba(255,255,255,.09))'
    : 'linear-gradient(135deg,rgba(255,255,255,.68),rgba(255,255,255,.04) 44%,rgba(255,255,255,.26))';
  root.style.setProperty('--glass', 'rgba(' + base + ',' + a.toFixed(3) + ')');
  root.style.setProperty('--glass-2', 'rgba(' + base + ',' + a2.toFixed(3) + ')');
  root.style.setProperty('--glass-fill', sheen + ',rgba(' + base + ',' + a.toFixed(3) + ')');
  root.style.setProperty('--glass-fill-2', sheen + ',rgba(' + base + ',' + a2.toFixed(3) + ')');
  /* 模糊 + 饱和度 + 提亮：提亮让背后内容透出来，是液态玻璃通透感的关键 */
  root.style.setProperty('--glass-blur', 'saturate(' + c.sat + '%) blur(' + c.blur + 'px) brightness(' + (dark ? '1.08' : '1.04') + ')');
  /* 边缘折射：顶边亮线 + 两侧微光 + 底边反光 + 悬浮阴影 */
  var rim = dark
    ? 'inset 0 1px 0 rgba(255,255,255,.18),inset 1px 0 0 rgba(255,255,255,.07),inset 0 -1px 0 rgba(255,255,255,.05),0 18px 44px -24px rgba(0,0,0,.75)'
    : 'inset 0 1px 0 rgba(255,255,255,.95),inset 1px 0 0 rgba(255,255,255,.42),inset 0 -1px 0 rgba(255,255,255,.32),0 18px 40px -24px rgba(20,35,60,.42)';
  root.style.setProperty('--glass-rim', rim);
  root.style.setProperty('--glass-edge', dark ? 'inset 0 1px 0 rgba(255,255,255,.10)' : 'inset 0 1px 0 rgba(255,255,255,.85)');
  root.style.setProperty('--glass-line', dark ? 'rgba(255,255,255,.14)' : 'rgba(255,255,255,.80)');
  root.style.setProperty('--field-bg', dark ? 'rgba(255,255,255,.08)' : 'rgba(255,255,255,.62)');
}
function glsRow(label, id, min, max, val, step, unit) {
  return '<div class="gls-row"><span>' + label + '</span>' +
    '<input type="range" id="' + id + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + val + '">' +
    '<span class="gls-val" id="' + id + 'V">' + val + unit + '</span></div>';
}
/* ---------- 时间文字：字号 / 粗细 / 斜体 / 颜色（存本机） ---------- */
var META_DEF = { size: 11, bold: 0, italic: 0, color: '', shadow: 1 };
var META_COLORS = [
  { v: '',        name: '默认', c: 'var(--muted)' },
  { v: '#1a2434', name: '深灰', c: '#1a2434' },
  { v: '#ffffff', name: '白色', c: '#ffffff' },
  { v: '#f59e0b', name: '橙色', c: '#f59e0b' },
  { v: 'accent',  name: '主题色', c: 'var(--accent)' }
];
function metaCfg() {
  var raw = {};
  try { raw = JSON.parse(localStorage.getItem('lt_meta') || 'null') || {}; } catch (e) { raw = {}; }
  function num(k, d) { var v = raw[k]; if (v === undefined || v === null || v === '') return d; v = +v; return isFinite(v) ? v : d; }
  return {
    size: Math.max(10, Math.min(18, Math.round(num('size', META_DEF.size)))),
    bold: flagOf(raw, 'bold', META_DEF.bold),
    italic: flagOf(raw, 'italic', META_DEF.italic),
    color: typeof raw.color === 'string' ? raw.color : '',
    shadow: flagOf(raw, 'shadow', META_DEF.shadow)
  };
}
function saveMeta(c) { try { localStorage.setItem('lt_meta', JSON.stringify(c)); } catch (e) {} }
function applyMeta(cfg) {
  var c = cfg || metaCfg();
  var root = document.documentElement;
  var dark = root.getAttribute('data-theme') === 'dark';
  root.style.setProperty('--meta-size', c.size + 'px');
  root.style.setProperty('--meta-w', c.bold ? '700' : '400');
  root.style.setProperty('--meta-i', c.italic ? 'italic' : 'normal');
  if (!c.color) root.style.removeProperty('--meta-color');
  else if (c.color === 'accent') root.style.setProperty('--meta-color', 'var(--accent)');
  else root.style.setProperty('--meta-color', c.color);
  root.style.setProperty('--meta-shadow', c.shadow
    ? (dark ? '0 1px 3px rgba(0,0,0,.9), 0 0 1px rgba(0,0,0,.6)'
            : '0 1px 2px rgba(255,255,255,.95), 0 0 5px rgba(255,255,255,.75)')
    : 'none');
}
function metaSwCss(v) {
  if (!v) return 'var(--muted)';
  if (v === 'accent') return 'var(--accent)';
  return v;
}
function renderMetaPanel() {
  var box = $('metaBody'); if (!box) return;
  var c = metaCfg();
  box.innerHTML =
    '<div class="meta-demo">' +
      '<div class="d-line"><span class="d-meta">其他设备 · 2026-12-08 19:55</span>' +
      '<span class="d-bubble">这条时间就长这样，清楚一点好认。</span></div>' +
    '</div>' +
    '<div class="gls-sec"><b>细项</b><em>拖动即时生效</em></div>' +
    glsRow('字号', 'mtcSize', 10, 18, c.size, 1, 'px') +
    '<div class="mtc-2col">' +
      '<label class="switch-row"><input type="checkbox" id="mtcBold"' + (c.bold ? ' checked' : '') + '> 加粗</label>' +
      '<label class="switch-row"><input type="checkbox" id="mtcItalic"' + (c.italic ? ' checked' : '') + '> 斜体</label>' +
      '<label class="switch-row"><input type="checkbox" id="mtcShadow"' + (c.shadow ? ' checked' : '') + '> 描边阴影</label>' +
    '</div>' +
    '<div class="gls-sec"><b>颜色</b><em>也可以直接填色值</em></div>' +
    '<div class="mtc-row"><span>色板</span>' + META_COLORS.map(function (it) {
      var on = it.v === c.color;
      return '<button type="button" class="mtc-sw' + (on ? ' on' : '') + '" data-mtc="' + it.v + '" title="' + it.name +
        '" style="background:' + metaSwCss(it.v) + '">' +
        (on ? '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>' : '') +
        '</button>';
    }).join('') + '</div>' +
    '<div class="mtc-row"><span>色值</span><input class="input wheel-hex" id="mtcHex" maxlength="7" placeholder="' +
      (c.color && c.color !== 'accent' ? c.color : '#6b7b91') + '" value="' + (c.color && c.color !== 'accent' ? c.color : '') + '"></div>' +
    '<div class="gls-tip">只改「其他设备 · 时间」这一行的显示，聊天气泡里的正文不动。' +
      '壁纸很亮的时候，把「描边阴影」打开会清楚很多。</div>';

  function push() {
    var c2 = metaCfg();
    c2.size = +$('mtcSize').value;
    c2.bold = $('mtcBold').checked ? 1 : 0;
    c2.italic = $('mtcItalic').checked ? 1 : 0;
    c2.shadow = $('mtcShadow').checked ? 1 : 0;
    var hex = ($('mtcHex').value || '').trim();
    if (/^#?[0-9a-fA-F]{6}$/.test(hex)) c2.color = hex[0] === '#' ? hex : '#' + hex;
    else c2.color = '';
    saveMeta(c2); applyMeta(c2);
    $('mtcSizeV').textContent = c2.size + 'px';
    box.querySelectorAll('.mtc-sw').forEach(function (b) {
      var on = b.getAttribute('data-mtc') === c2.color;
      b.classList.toggle('on', on);
      b.innerHTML = on ? '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>' : '';
    });
  }
  $('mtcSize').oninput = push;
  ['mtcBold', 'mtcItalic', 'mtcShadow'].forEach(function (id) { $(id).onchange = push; });
  var hexIn = $('mtcHex');
  hexIn.oninput = function () { if (this.value.trim() === '') push(); else if (/^#?[0-9a-fA-F]{6}$/.test(this.value.trim())) push(); };
  box.querySelectorAll('.mtc-sw').forEach(function (b) {
    b.onclick = function () {
      var c2 = metaCfg();
      c2.color = b.getAttribute('data-mtc');
      saveMeta(c2); applyMeta(c2);
      renderMetaPanel();      // 直接重画，色板勾选和色值框一起同步
    };
  });
}
function openMetaModal() { openAppearance('meta'); }
function closeMetaModal() { closeAppearance(); }

function renderGlassPanel() {
  var box = $('glassBody'); if (!box) return;
  var c = glassCfg();
  box.innerHTML =
    '<div class="gls-prev"><div class="gls-demo"><i></i>磨砂预览</div></div>' +
    '<label class="switch-row" style="margin:0 0 2px"><input type="checkbox" id="glsOn"' +
      (c.on ? ' checked' : '') + '> 开启磨砂玻璃</label>' +
    '<div class="gls-sec"><b>细项</b><em>拖动即时生效</em></div>' +
    glsRow('模糊', 'glsBlur', 0, 40, c.blur, 1, 'px') +
    glsRow('不透明度', 'glsAlpha', 6, 95, c.alpha, 1, '%') +
    glsRow('饱和度', 'glsSat', 100, 260, c.sat, 2, '%') +
    '<div class="gls-chips">' + GLASS_PRESETS.map(function (p) {
      var on = p.blur === c.blur && p.alpha === c.alpha && p.sat === c.sat;
      return '<button type="button" class="gls-chip' + (on ? ' on' : '') + '" data-glsp="' + p.k + '">' + p.name + '</button>';
    }).join('') + '</div>' +
    '<div class="gls-tip">液态玻璃作用在顶栏、输入区、面板、弹窗和下拉上；' +
      '关掉开关回到实色平面。想让磨砂更明显，先去「聊天背景」挑一张壁纸或必应图。</div>';

  function push() {
    var c2 = glassCfg();
    c2.on = $('glsOn').checked ? 1 : 0;
    c2.blur = +$('glsBlur').value;
    c2.alpha = +$('glsAlpha').value;
    c2.sat = +$('glsSat').value;
    saveGlass(c2); applyGlass(c2);
    $('glsBlurV').textContent = c2.blur + 'px';
    $('glsAlphaV').textContent = c2.alpha + '%';
    $('glsSatV').textContent = c2.sat + '%';
    box.querySelectorAll('.gls-chip').forEach(function (b) {
      var p = GLASS_PRESETS.filter(function (x) { return x.k === b.getAttribute('data-glsp'); })[0];
      b.classList.toggle('on', !!p && p.blur === c2.blur && p.alpha === c2.alpha && p.sat === c2.sat);
    });
  }
  ['glsBlur', 'glsAlpha', 'glsSat'].forEach(function (id) { $(id).oninput = push; });
  $('glsOn').onchange = push;
  box.querySelectorAll('.gls-chip').forEach(function (b) {
    b.onclick = function () {
      var p = GLASS_PRESETS.filter(function (x) { return x.k === b.getAttribute('data-glsp'); })[0];
      if (!p) return;
      var c2 = glassCfg(); c2.on = 1; c2.blur = p.blur; c2.alpha = p.alpha; c2.sat = p.sat;
      saveGlass(c2); applyGlass(c2); renderGlassPanel();
    };
  });
}
function openGlassModal() { openAppearance('glass'); }
function closeGlassModal() { closeAppearance(); }

var bingCache = null;
var wallCache = null;

/* 当前使用的壁纸文件名（file:xxx；老值 img:/bing: 也认） */
function chatBgFile() {
  var v = chatBgValue();
  if (v.indexOf('file:') === 0) return v.slice(5);
  if (v.indexOf('img:') === 0) return 'u' + v.slice(4);
  if (v.indexOf('bing:') === 0) return 'bing_' + v.slice(5) + '.jpg';
  return '';
}

/* ---------- 必应每日壁纸 ---------- */
function paintBingRow(items) {
  var row = $('bingRow'), hint = $('bingHint');
  if (!row) return;
  var used = chatBgFile();
  if (!items || !items.length) {
    row.innerHTML = '<div class="bing-ph">暂无可用的必应壁纸</div>';
    if (hint) hint.textContent = '';
    return;
  }
  row.innerHTML = items.map(function (it) {
    var d = it.date || '';
    var on = used === 'bing_' + d + '.jpg';
    return '<button type="button" class="bing-it' + (on ? ' on' : '') + '" data-bing="' + d +
      '" title="' + esc(it.title || '') + '">' +
      '<img loading="lazy" src="/api/bing/img/' + d + '" alt="">' +
      (on ? '<span class="bing-ck">' + CHATBG_TICK + '</span>' : '') +
      '<span class="bing-dt">' + d.slice(4, 6) + '/' + d.slice(6, 8) + '</span></button>';
  }).join('');
  if (hint) hint.textContent = '每天一张，点一下存进壁纸库';
  row.querySelectorAll('.bing-it').forEach(function (b) {
    b.onclick = function () { saveChatBg({ bing: b.getAttribute('data-bing') }); };
  });
}

function loadBingList(force) {
  var row = $('bingRow'), hint = $('bingHint');
  if (!row) return;
  if (bingCache && !force) { paintBingRow(bingCache); return; }
  row.innerHTML = '<div class="bing-ph">正在获取必应壁纸…</div>';
  if (hint) hint.textContent = '';
  api('/api/bing/list?n=8').then(function (d) {
    bingCache = (d && d.items) || [];
    paintBingRow(bingCache);
  }).catch(function () {
    if (!$('bingRow')) return;
    if (hint) hint.textContent = '';
    $('bingRow').innerHTML = '<div class="bing-ph">必应壁纸获取失败，先试试颜色或本地图片</div>';
  });
}

/* ---------- 壁纸库（存在 NAS 上，可点用、可删除） ---------- */
function paintWallGrid(d) {
  var box = $('wallGrid'), cnt = $('wallCount');
  if (!box) return;
  var items = (d && d.items) || [];
  var used = chatBgFile();
  if (cnt) cnt.textContent = items.length ? ('共 ' + items.length + ' 张，存在 NAS 上') : '';
  if (!items.length) {
    box.innerHTML = '<div class="wall-empty">还没有壁纸。选一张必应壁纸，或从本地传一张。</div>';
    return;
  }
  box.innerHTML = '<div class="wall-grid">' + items.map(function (it) {
    var on = used === it.name;
    return '<div class="wall-it' + (on ? ' on' : '') + '" data-name="' + it.name + '" title="' +
      (it.kind === 'bing' ? '必应壁纸' : '我上传的') + '">' +
      '<img loading="lazy" src="' + it.url + '" alt="">' +
      (on ? '<span class="wall-ck">' + CHATBG_TICK + '</span>' : '') +
      '<span class="wall-del" data-del="' + it.name + '" title="删除这张壁纸">×</span></div>';
  }).join('') + '</div>';
  box.querySelectorAll('.wall-it').forEach(function (el) {
    el.onclick = function (e) {
      var del = e.target.closest('[data-del]');
      if (del) { e.stopPropagation(); deleteWall(del.getAttribute('data-del')); return; }
      saveChatBg({ file: el.getAttribute('data-name') });
    };
  });
}

function loadWallpapers(force) {
  var box = $('wallGrid');
  if (!box) return;
  if (wallCache && !force) { paintWallGrid(wallCache); return; }
  box.innerHTML = '<div class="wall-empty">读取壁纸库…</div>';
  api('/api/wallpapers').then(function (d) {
    wallCache = d || { items: [] };
    paintWallGrid(wallCache);
  }).catch(function () {
    if ($('wallGrid')) $('wallGrid').innerHTML = '<div class="wall-empty">壁纸库读取失败</div>';
  });
}

function deleteWall(name) {
  askDialog({
    title: '删除壁纸',
    text: '从 NAS 的壁纸库里删掉这张图？如果正有人拿它当背景，会恢复成默认背景。',
    okText: '删除', danger: true
  }).then(function (ok) {
    if (!ok) return;
    api('/api/wallpapers/delete', { method: 'POST', body: { name: name } }).then(function () {
      wallCache = null;
      api('/api/me').then(function (d) {
        state.user = d.user; applyChatBg();
      }).catch(function () {}).then(function () { renderChatBgPanel(); });
      toast('已删除');
    }).catch(function (e) { toast(e.message); });
  });
}

function renderChatBgPanel() {
  var box = $('chatBgBody'); if (!box) return;
  var v = chatBgValue();
  var hasFile = v.indexOf('file:') === 0 || v.indexOf('img:') === 0 || v.indexOf('bing:') === 0;
  var cur = v.indexOf('preset:') === 0 ? v.slice(7) : '';
  var items = [['', '默认'], ['gray', '浅灰'], ['paper', '米黄'], ['green', '淡绿']];
  box.innerHTML =
    '<div class="bgc-grid">' + items.map(function (it) {
      var on = !hasFile && it[0] === cur;
      return '<button type="button" class="bgc' + (on ? ' on' : '') + '" data-preset="' + it[0] + '">' +
        '<span class="bgc-sw sw-' + (it[0] || 'default') + '">' + (on ? CHATBG_TICK : '') + '</span>' +
        '<span class="bgc-nm">' + it[1] + '</span></button>';
    }).join('') + '</div>' +
    '<div class="bgc-sec"><span class="bgc-sec-t">必应每日壁纸</span>' +
      '<span class="bgc-sec-s" id="bingHint"></span></div>' +
    '<div class="bing-row" id="bingRow"></div>' +
    '<div class="bgc-sec"><span class="bgc-sec-t">壁纸库</span>' +
      '<span class="bgc-sec-s" id="wallCount"></span></div>' +
    '<div id="wallGrid"></div>';
  box.querySelectorAll('.bgc').forEach(function (b) {
    b.onclick = function () { saveChatBg({ preset: b.getAttribute('data-preset') }); };
  });
  loadBingList(false);
  loadWallpapers(false);
}

function saveChatBg(payload) {
  api('/api/me/chatbg', { method: 'POST', body: payload }).then(function (d) {
    state.user = d.user;
    if (payload.data) wallCache = null;          // 新上传的图要进壁纸库
    applyChatBg(); renderChatBgPanel();
    toast(payload.data ? '已换成这张图片'
      : (payload.bing ? '已换成必应壁纸'
      : (payload.preset ? '背景已更新' : '已恢复默认背景')));
  }).catch(function (e) { toast(e.message); });
}

function onChatBgPicked(file) {
  if (!file) return;
  if (!/^image\//.test(file.type || '')) return toast('请选择图片文件');
  if (file.size > 12 * 1024 * 1024) return toast('图片不能超过 12MB');
  var fr = new FileReader();
  fr.onload = function () {
    var img = new Image();
    img.onload = function () {
      var w = img.width || 1, h = img.height || 1;
      var sc = Math.min(1, 1600 / Math.max(w, h));
      var cw = Math.max(1, Math.round(w * sc)), ch = Math.max(1, Math.round(h * sc));
      var cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
      var ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cw, ch);   // 透明 png 垫白底，避免变黑
      ctx.drawImage(img, 0, 0, cw, ch);
      saveChatBg({ data: cv.toDataURL('image/jpeg', 0.86) });
    };
    img.onerror = function () { toast('图片解析失败'); };
    img.src = String(fr.result);
  };
  fr.onerror = function () { toast('图片读取失败'); };
  fr.readAsDataURL(file);
}

function openChatBgModal() { openAppearance('bg'); }
function closeChatBgModal() { closeAppearance(); }

/* ---------- 头像裁剪：拖动 / 双指·滚轮缩放 / 旋转 ---------- */
var crop = { img: null, iw: 0, ih: 0, F: 300, base: 1, s: 1, tx: 0, ty: 0, rot: 0 };
var cropBound = false;

function openCrop(dataUrl) {
  var im = new Image();
  im.onload = function () {
    crop.img = im; crop.iw = im.naturalWidth; crop.ih = im.naturalHeight;
    crop.rot = 0;
    var el = $('cropImg');
    el.src = dataUrl;
    el.style.width = crop.iw + 'px';
    el.style.height = crop.ih + 'px';
    $('cropMask').classList.remove('hidden');
    if (!cropBound) { bindCrop(); cropBound = true; }
    requestAnimationFrame(function () { cropFit(true); });
  };
  im.onerror = function () { toast('图片读取失败'); };
  im.src = dataUrl;
}
function cropClose() {
  $('cropMask').classList.add('hidden');
  $('cropImg').removeAttribute('src');
  crop.img = null;
}
function cropDims() {
  var rot = ((crop.rot % 360) + 360) % 360;
  var w = crop.iw, h = crop.ih;
  if (rot === 90 || rot === 270) { var t = w; w = h; h = t; }
  return { w: w, h: h };
}
function cropFit(reset) {
  crop.F = $('cropStage').clientWidth || 300;
  var d = cropDims();
  crop.base = Math.max(crop.F / d.w, crop.F / d.h);   // 铺满裁剪框
  if (reset) { crop.s = 1; crop.tx = 0; crop.ty = 0; }
  cropApply();
}
function cropApply() {
  var d = cropDims(), sc = crop.base * crop.s;
  var mx = Math.max(0, (d.w * sc - crop.F) / 2);
  var my = Math.max(0, (d.h * sc - crop.F) / 2);
  if (crop.tx > mx) crop.tx = mx; else if (crop.tx < -mx) crop.tx = -mx;
  if (crop.ty > my) crop.ty = my; else if (crop.ty < -my) crop.ty = -my;
  $('cropImg').style.transform = 'translate(-50%,-50%) translate(' + crop.tx + 'px,' + crop.ty + 'px)' +
    ' rotate(' + crop.rot + 'deg) scale(' + sc + ')';
}
function cropExport() {
  if (!crop.img) return '';
  var F = crop.F || 300, OUT = 320, k = OUT / F, sc = crop.base * crop.s;
  var cv = document.createElement('canvas');
  cv.width = OUT; cv.height = OUT;
  var ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(OUT / 2 + crop.tx * k, OUT / 2 + crop.ty * k);
  ctx.rotate(crop.rot * Math.PI / 180);
  ctx.drawImage(crop.img,
    -crop.iw * sc * k / 2, -crop.ih * sc * k / 2,
    crop.iw * sc * k, crop.ih * sc * k);
  try { return cv.toDataURL('image/png'); } catch (e) { toast('裁剪失败'); return ''; }
}
function bindCrop() {
  var stage = $('cropStage'), ptrs = {}, start = null;

  stage.addEventListener('pointerdown', function (e) {
    try { stage.setPointerCapture(e.pointerId); } catch (_) {}
    ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    var ids = Object.keys(ptrs);
    if (ids.length === 1) {
      start = { mode: 'drag', tx: crop.tx, ty: crop.ty, x: e.clientX, y: e.clientY };
    } else if (ids.length === 2) {
      var a = ptrs[ids[0]], b = ptrs[ids[1]];
      start = { mode: 'pinch', s: crop.s, dist: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
    }
  });
  stage.addEventListener('pointermove', function (e) {
    if (!ptrs[e.pointerId]) return;
    ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    var ids = Object.keys(ptrs);
    if (!start) return;
    if (ids.length === 1 && start.mode === 'drag') {
      crop.tx = start.tx + (e.clientX - start.x);
      crop.ty = start.ty + (e.clientY - start.y);
      cropApply();
    } else if (ids.length === 2 && start.mode === 'pinch') {
      var a = ptrs[ids[0]], b = ptrs[ids[1]];
      var d = Math.hypot(a.x - b.x, a.y - b.y);
      crop.s = Math.min(6, Math.max(1, start.s * (d / start.dist)));
      cropApply();
    }
  });
  var endPtr = function (e) {
    delete ptrs[e.pointerId];
    var ids = Object.keys(ptrs);
    if (ids.length === 1) {           // 双指→单指，重新锚定拖动起点
      var p = ptrs[ids[0]];
      start = { mode: 'drag', tx: crop.tx, ty: crop.ty, x: p.x, y: p.y };
    } else if (!ids.length) { start = null; }
  };
  stage.addEventListener('pointerup', endPtr);
  stage.addEventListener('pointercancel', endPtr);

  stage.addEventListener('wheel', function (e) {
    e.preventDefault();
    crop.s = Math.min(6, Math.max(1, crop.s * Math.exp(-e.deltaY * 0.0016)));
    cropApply();
  }, { passive: false });
  stage.addEventListener('dblclick', function () { cropFit(true); });

  $('cropRotate').onclick = function () { crop.rot = (crop.rot + 90) % 360; cropFit(false); };
  $('cropReset').onclick = function () { crop.rot = 0; cropFit(true); };
  $('cropCancel').onclick = cropClose;
  $('cropOk').onclick = function () {
    var out = cropExport();
    cropClose();
    if (out) uploadAvatar(out);
  };
  window.addEventListener('resize', function () {
    if (!$('cropMask').classList.contains('hidden')) cropFit(false);
  });
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !$('cropMask').classList.contains('hidden')) cropClose();
  });
}

function boot() {
  api('/api/state').then(function (s) {
    state.settings = s;
    // 非局域网提醒（登录前后都显示）
    state.lanWarn = '';
    if (s.lan_guard && s.remote) {
      state.lanWarn = s.https
        ? '当前通过<b>非局域网</b>访问，连接已加密，请确认地址安全。'
        : '当前通过<b>非局域网</b>访问，连接未加密——建议仅在局域网内使用，或配置 HTTPS 反代。';
    }
    if (s.need_setup) return showAuth(true);
    if (s.user) {
      state.user = s.user;
      return enterApp();
    }
    showAuth(false);
    if (state.lanWarn) { $('lanWarn').innerHTML = state.lanWarn; $('lanWarn').classList.remove('hidden'); }
  }).catch(function (e) { toast(e.message); });
}

function enterApp() {
  showApp();
  armIdleLogout();
  state.lastMsgId = 0;
  $('chatList').innerHTML = '';
  applyChatBg();
  loadMessages();
  loadMySpace();     // 所有账号登录后即取自己的占用 / 配额
  loadSettings();   // 所有账号都加载：普通用户的设置面板（定期清理等）也要渲染
  startPolling();
  catReposition();   /* 聊天区此时才有尺寸：首登没存档的猫在这时摆到底边居中 */
}

/* ---------- 聊天 ---------- */
/* 聊天滚动手感：把滚轮的逐格跳改成「目标位置 + 逐帧缓动」，接近 IM 的跟手惯性。
   只在鼠标滚轮上接管；触摸设备保留浏览器原生惯性滚动（更跟手，不去碰）。 */
var chatSmooth = (function () {
  var el = null, target = 0, raf = 0;
  var EASE = 0.24;                                  // 每帧逼近比例，越大越快
  function list() { return el || (el = $('chatList')); }
  function clampTop(v) {
    var c = list(); if (!c) return 0;
    var max = Math.max(0, c.scrollHeight - c.clientHeight);
    return v < 0 ? 0 : (v > max ? max : v);
  }
  function nearBottom(threshold) {
    var c = list(); if (!c) return true;
    return (c.scrollHeight - c.scrollTop - c.clientHeight) <= (threshold || 80);
  }
  function stop() { if (raf) { cancelAnimationFrame(raf); raf = 0; } }
  function tick() {
    var c = list(); if (!c) { raf = 0; return; }
    var diff = target - c.scrollTop;
    if (Math.abs(diff) < 0.6) { c.scrollTop = target; raf = 0; return; }
    c.scrollTop = c.scrollTop + diff * EASE;
    raf = requestAnimationFrame(tick);
  }
  function glide(to) {                              // 平滑滚到绝对位置
    var c = list(); if (!c) return;
    target = clampTop(to);
    if (!raf) raf = requestAnimationFrame(tick);
  }
  function jump(to) {                               // 瞬时定位，不走动画
    stop();
    var c = list(); if (!c) return;
    target = clampTop(to);
    c.scrollTop = target;
  }
  function bind() {
    var c = list(); if (!c || c._smoothBound) return;
    c._smoothBound = true;
    c.addEventListener('wheel', function (e) {
      if (e.ctrlKey || e.metaKey) return;           // 缩放交给浏览器
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      var d = e.deltaY;
      if (e.deltaMode === 1) d *= 18;               // 行模式 → 像素
      else if (e.deltaMode === 2) d *= c.clientHeight;
      glide((raf ? target : c.scrollTop) + d);
    }, { passive: false });
    // 用户手动拖滚动条 / 触摸 / 键盘时立刻交还控制权，别和缓动抢
    c.addEventListener('pointerdown', function () { stop(); }, { passive: true });
    c.addEventListener('touchstart', function () { stop(); }, { passive: true });
    c.addEventListener('scroll', function () {
      if (!raf) target = c.scrollTop;               // 同步外部滚动，避免下次跳回旧目标
      c.classList.add('scrolling');
      var bar = $('chatSearchBar');
      if (bar) bar.classList.add('scrolling');
      clearTimeout(c._scrollIdle);
      c._scrollIdle = setTimeout(function () {
        c.classList.remove('scrolling');
        if (bar) bar.classList.remove('scrolling');
      }, 140);
    }, { passive: true });
  }
  return { bind: bind, glide: glide, jump: jump, nearBottom: nearBottom, stop: stop };
})();

function loadMessages() {
  var box = $('chatList');
  var wasAtBottom = chatSmooth.nearBottom(80);  // 拉取前先记：用户当时是不是贴着底部
  return api('/api/messages?since=' + state.lastMsgId + '&limit=500').then(function (d) {
    var list = d.messages || [];
    var firstPaint = !box.querySelector('.msg');  // 首次加载：整屏一次到位，不逐条动画
    list.forEach(function (m) { renderMessage(m, !firstPaint); });
    if (typeof d.total === 'number') {          // 记下服务端此刻的“条数 / 最大 id”，供对账用
      state.headTotal = d.total;
      state.headMax = d.max_id;
    }
    if (list.length) {
      state.lastMsgId = Math.max.apply(null, list.map(function (m) { return m.id; }));
      if (firstPaint) chatSmooth.jump(box.scrollHeight);          // 首屏瞬时到底
      else if (wasAtBottom) chatSmooth.glide(box.scrollHeight);   // 贴底才平滑跟随；翻历史时不打扰
    } else if (!$('chatList').children.length) {
      $('chatList').innerHTML = '<div class="empty-chat">' +
        '<svg viewBox="0 0 24 24" width="46" height="46" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>' +
        '<p>还没有消息<br>发一条文字，或点左下角按钮发送文件</p></div>';
    }
    applyChatFilter();
  }).catch(function () {});
}
/* 聊天顶部搜索：输入即时过滤（文字搜内容，文件搜文件名）；
   ▲▼ 在命中的消息之间跳转定位（循环），↑/↓ 键同效 */
var chatHits = [], chatHitIdx = -1;
function applyChatFilter() {
  var q = (state.chatQuery || '').trim().toLowerCase();
  var list = $('chatList');
  var rows = list.querySelectorAll('.msg');
  /* 没有搜索词、也没有残留命中态时直接返回：轮询每 2.5 秒都会进来，
     以前每次都把全部消息行写一遍 style/class，消息一多就是周期性掉帧。 */
  if (!q && !list.querySelector('.msg.hit, .msg.hit-cur, .chat-no-match')) {
    $('chatSearchStat').textContent = rows.length ? ('共 ' + rows.length + ' 条消息') : '';
    return;
  }
  var shown = 0;
  /* 记住当前定位的是哪条：轮询 / 新消息到来重跑过滤时不打断定位 */
  var prevCur = list.querySelector('.msg.hit-cur');
  var prevMid = prevCur ? prevCur.dataset.mid : null;
  chatHits = []; chatHitIdx = -1;
  Array.prototype.forEach.call(rows, function (row) {
    var m = row._msg || {};
    var text = (m.kind === 'file' && m.file && m.file.name) ? m.file.name : (m.text || '');
    var on = !q || (text || '').toLowerCase().indexOf(q) !== -1;
    row.style.display = on ? '' : 'none';
    row.classList.toggle('hit', !!q && on);
    row.classList.remove('hit-cur');
    if (on) shown++;
    if (q && on) chatHits.push(row);
  });
  $('chatSearchStat').textContent = q
    ? ('匹配 ' + shown + ' / ' + rows.length + ' 条')
    : (rows.length ? ('共 ' + rows.length + ' 条消息') : '');
  $('chatSearchClear').classList.toggle('hidden', !q);
  $('chatNavWrap').classList.toggle('hidden', !chatHits.length);
  /* 优先回到之前定位的那条；没有了才回落到第 1 条 */
  var keep = -1;
  if (prevMid !== null) {
    for (var i = 0; i < chatHits.length; i++) {
      if (chatHits[i].dataset.mid === prevMid) { keep = i; break; }
    }
  }
  if (keep >= 0) {
    chatHitIdx = keep;
    chatHits[keep].classList.add('hit-cur');
    $('chatNavPos').textContent = (keep + 1) + '/' + chatHits.length;
  } else if (chatHits.length) {
    chatHitIdx = 0;
    chatHits[0].classList.add('hit-cur');
    $('chatNavPos').textContent = '1/' + chatHits.length;
  } else {
    $('chatNavPos').textContent = '';
  }
  var hint = list.querySelector('.chat-no-match');
  if (q && rows.length && !shown) {
    if (!hint) {
      hint = document.createElement('div');
      hint.className = 'chat-no-match lib-empty';
      hint.textContent = '没有匹配的消息';
      list.appendChild(hint);
    }
    hint.style.display = '';
  } else if (hint) hint.style.display = 'none';
}
function chatNav(dir) {
  if (!chatHits.length) return;
  chatHitIdx = chatHitIdx < 0
    ? (dir > 0 ? 0 : chatHits.length - 1)
    : (chatHitIdx + dir + chatHits.length) % chatHits.length;
  var cur = $('chatList').querySelector('.msg.hit-cur');
  if (cur) cur.classList.remove('hit-cur');
  var row = chatHits[chatHitIdx];
  row.classList.add('hit-cur');
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  $('chatNavPos').textContent = (chatHitIdx + 1) + '/' + chatHits.length;
}
function scrollBottom() { chatSmooth.glide($('chatList').scrollHeight); }

function renderMessage(m, animate) {
  var empty = $('chatList').querySelector('.empty-chat');
  if (empty) empty.remove();
  // mine 由服务端按设备 Cookie 判定：本设备靠右，同账号的其他设备靠左
  var mine = m.mine !== false;
  var wrap = document.createElement('div');
  wrap.className = 'msg' + (mine ? ' mine' : '') + (animate ? ' msg-in' : '');
  wrap.dataset.mid = m.id;
  wrap.dataset.kind = (m.kind === 'file') ? 'file' : 'text';
  if (m.file) wrap._file = m.file;
  wrap._msg = m;                        // 长按 / 右键菜单要用
  var av = document.createElement('div'); av.className = 'avatar' + (mine ? '' : ' avatar-other');
  if (mine) {
    av.innerHTML = avDefIcon(state.user);
  } else {
    av.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8m-4-4v4"/></svg>';
  }
  var body = document.createElement('div'); body.className = 'msg-body';
  var meta = document.createElement('div'); meta.className = 'msg-meta';
  meta.textContent = (mine ? '' : '其他设备 · ') + fmtTime(m.created_at);
  body.appendChild(meta);
  var bubble = document.createElement('div'); bubble.className = 'bubble';

  if (m.kind === 'file' && m.file && m.cleaned) {
    // 原文件已被清理：记录留着，不再给下载按钮
    var cf = m.file;
    bubble.className = 'bubble file-bubble cleaned-bubble';
    if (isImage(cf.mime)) {
      // 图片：留一张模糊小图（看得出是什么，读不出内容），点了只提示，不能存
      bubble.className = 'bubble img-bubble cleaned-bubble';
      var gb = document.createElement('div');
      gb.className = 'gone-thumb';
      var gi = document.createElement('img');
      gi.alt = ''; gi.draggable = false; gi.src = '/api/thumb/' + cf.id;
      gi.onload = function () { gb.classList.add('has-img'); };
      gi.onerror = function () {
        gb.classList.add('no-img');
        if (gi.parentNode) gi.parentNode.removeChild(gi);
      };
      var gm = document.createElement('span');
      gm.className = 'gone-mask'; gm.textContent = '原文件已清除';
      gb.appendChild(gi); gb.appendChild(gm);
      gb.onclick = function (e) {
        e.stopPropagation();
        toast('原文件已被清除，只留下这张模糊小图');
      };
      bubble.appendChild(gb);
    } else {
      bubble.innerHTML = '<div class="file-card cleaned">' +
        '<div class="file-info"><div class="file-name">' + esc(cf.name) + '</div>' +
        '<div class="file-size">' + (cf.size ? fmtSize(cf.size) + ' · ' : '') + '原文件已清除</div></div>' +
        '<div class="file-tag cleaned-tag">已清理</div></div>';
    }
    bubble.classList.add('menu-bubble');
    bubble.onclick = function (e) {
      var w = bubble.closest('.msg');
      if (!w) return;
      e.stopPropagation();
      if (ctxJustClosed === w) { ctxJustClosed = null; return; }
      if (ctxEl && ctxWrap === w) { closeMsgMenu(); return; }
      openMsgMenu(w, e.clientX, e.clientY);
    };
  } else if (m.kind === 'file' && m.file) {
    var f = m.file;
    if (isImage(f.mime)) {
      bubble.className = 'bubble img-bubble';
      var img = document.createElement('img');
      img.src = '/api/files/' + f.id; img.alt = f.name; img.loading = 'lazy';
      img.onclick = (function (file) { return function () { openViewer(file); }; })(f);
      // 图片/视频加载不出来时，探一下是不是文件已经没了：是就粉碎掉这条
      img.onerror = (function (file, w) { return function () {
        fileAlive(file.id).then(function (alive) { if (!alive) fileGone(file, w); });
      }; })(f, wrap);
      bubble.appendChild(img);
    } else if (isVideo(f.mime)) {
      bubble.className = 'bubble video-bubble';
      var v = document.createElement('video');
      v.src = '/api/files/' + f.id; v.controls = true; v.preload = 'metadata';
      v.onerror = (function (file, w) { return function () {
        fileAlive(file.id).then(function (alive) { if (!alive) fileGone(file, w); });
      }; })(f, wrap);
      bubble.appendChild(v);
    } else {
      bubble.className = 'bubble file-bubble';
      body.classList.add('has-file');   // 给气泡右侧的圆按钮预留位置
      var tg = fileTypeTag(f.mime, f.name);
      // 卡片里只放文字和类型标；圆按钮挂在气泡外面（CSS 绝对定位到远离头像的一侧）
      bubble.innerHTML = '<div class="file-card">' +
        '<div class="file-info"><div class="file-name">' + esc(f.name) + '</div>' +
        '<div class="file-size">' + fmtSize(f.size) + '</div></div>' +
        '<div class="file-tag" style="background:' + tg.color + '">' + tg.tag + '</div></div>' +
        '<button type="button" class="file-get" title="下载">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5v9.5"/><path d="M7.6 10.4l4.4 4.4 4.4-4.4"/><path d="M5.5 19.5h13"/></svg>' +
        '</button>';
      // 绿圆：直接下载（不弹菜单）
      bubble.querySelector('.file-get').onclick = function (e) {
        e.stopPropagation();
        download(f, wrap);
      };
      // 卡片其余位置单击：弹出和长按 / 右键一样的菜单
      bubble.classList.add('menu-bubble');
      bubble.onclick = function (e) {
        var w = bubble.closest('.msg');
        if (!w) return;
        e.stopPropagation();
        if (ctxJustClosed === w) { ctxJustClosed = null; return; }  // 这次点击本意是关菜单
        if (ctxEl && ctxWrap === w) { closeMsgMenu(); return; }
        openMsgMenu(w, e.clientX, e.clientY);
      };
    }
  } else {
    bubble.textContent = m.text || '';
  }
  body.appendChild(bubble);
  wrap.appendChild(av); wrap.appendChild(body);
  $('chatList').appendChild(wrap);
}

var MSG_ICON = {
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M15 5.5H6.5A2.5 2.5 0 0 0 4 8v8.5"/></svg>',
  dl: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10m0 0 3.6-3.6M12 14l-3.6-3.6"/><path d="M5 17.5h14"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M9.5 7V4.8h5V7"/><path d="M6.5 7l.9 12.2h9.2L17.5 7"/></svg>'
};

/* ---------- 微信式：长按 / 右键弹出小窗 ---------- */
var ctxEl = null, ctxWrap = null, ctxOpenedAt = 0, ctxSuppressClick = 0, ctxJustClosed = null;

function closeMsgMenu() {
  if (ctxEl) { ctxEl.remove(); ctxEl = null; }
  if (ctxWrap) { ctxWrap.classList.remove('ctx-open'); ctxWrap = null; }
}

/* 取聊天区里当前被选中的文字（没有选中就返回空串） */
function chatSelectionText() {
  var sel = window.getSelection && window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return '';
  var txt = (sel.toString() || '').replace(/\u00a0/g, ' ').trim();
  if (!txt) return '';
  var list = $('chatList');
  var node = sel.anchorNode;
  if (node && list) {
    var el = node.nodeType === 3 ? node.parentNode : node;
    if (!list.contains(el)) return '';
  }
  return txt;
}

function openMsgMenu(wrap, px, py) {
  closeMsgMenu();
  var m = wrap._msg;
  if (!m) return;
  var isFile = (m.kind === 'file' && m.file && !m.cleaned);
  var selText = chatSelectionText();     // 页面上已选中的文字
  var items = [];
  if (isFile) items.push({ act: 'dl', text: '下载', icon: MSG_ICON.dl });
  items.push({ act: 'copy', text: selText ? '复制选中' : '复制', icon: MSG_ICON.copy });
  items.push({ act: 'del', text: '删除', icon: MSG_ICON.trash });
  var box = document.createElement('div');
  box.className = 'wx-menu';
  box.innerHTML = items.map(function (it) {
    return '<button type="button" data-act="' + it.act + '">' + it.icon + '<span>' + it.text + '</span></button>';
  }).join('') + '<i class="wx-arrow"></i>';
  box.addEventListener('click', function (e) {
    e.stopPropagation();
    var b = e.target.closest('button[data-act]');
    if (!b) return;
    var act = b.getAttribute('data-act');
    closeMsgMenu();
    if (act === 'copy') {
      if (selText) copyText(selText, function () { toast('已复制选中的' + selText.length + '个字'); });
      else if (m.file) copyText(m.file.name, function () { toast('已复制文件名'); });
      else copyText(m.text || '', function () { toast('已复制'); });
    } else if (act === 'dl') download(m.file, wrap);
    else if (act === 'del') confirmDeleteMessage(m);
  });
  document.body.appendChild(box);

  // 定位：默认贴着气泡上方居中，上方空间不够就翻到下方
  var r = wrap.getBoundingClientRect();
  var bw = box.offsetWidth, bh = box.offsetHeight;
  var cx = px || (r.left + r.width / 2);
  var left = Math.min(Math.max(8, cx - bw / 2), window.innerWidth - bw - 8);
  var top = r.top - bh - 11, below = false;
  if (top < 8) { top = r.bottom + 11; below = true; }
  if (top + bh > window.innerHeight - 8) top = Math.max(8, window.innerHeight - bh - 8);
  box.style.left = Math.round(left) + 'px';
  box.style.top = Math.round(top) + 'px';
  var arrow = box.querySelector('.wx-arrow');
  if (arrow) {
    arrow.style.left = Math.round(Math.min(Math.max(13, cx - left - 6), bw - 26)) + 'px';
    if (below) arrow.classList.add('up');
  }

  ctxEl = box; ctxWrap = wrap; ctxOpenedAt = Date.now();
  wrap.classList.add('ctx-open');
  if (navigator.vibrate) { try { navigator.vibrate(15); } catch (_) {} }
}

function bindMsgMenu() {
  var list = $('chatList');
  if (!list || list._menuBound) return;
  list._menuBound = true;

  // 电脑：右键
  list.addEventListener('contextmenu', function (e) {
    var wrap = e.target.closest('.msg');
    if (!wrap) return;
    e.preventDefault();
    openMsgMenu(wrap, e.clientX, e.clientY);
  });

  // 手机：长按 0.48 秒
  var timer = null, sx = 0, sy = 0, pressed = null;
  var cancel = function () { clearTimeout(timer); timer = null; pressed = null; };
  list.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse') return;
    var wrap = e.target.closest('.msg');
    if (!wrap) return;
    pressed = wrap; sx = e.clientX; sy = e.clientY;
    clearTimeout(timer);
    timer = setTimeout(function () {
      timer = null;
      if (!pressed) return;
      var hadSel = !!chatSelectionText();
      openMsgMenu(pressed, sx, sy);
      if (!hadSel) {
        var sel = window.getSelection && window.getSelection();
        if (sel && sel.removeAllRanges) sel.removeAllRanges();
      }
      ctxSuppressClick = Date.now() + 500;   // 吞掉松手后补的那次 click
      pressed = null;
    }, 480);
  }, { passive: true });
  list.addEventListener('pointermove', function (e) {
    if (!timer) return;
    if (Math.abs(e.clientX - sx) > 9 || Math.abs(e.clientY - sy) > 9) cancel();
  }, { passive: true });
  list.addEventListener('pointerup', cancel, { passive: true });
  list.addEventListener('pointercancel', cancel, { passive: true });
  list.addEventListener('scroll', function () { cancel(); closeMsgMenu(); }, { passive: true });

  // 点空白 / 滚动 / 缩放窗口都关闭
  document.addEventListener('pointerdown', function (e) {
    if (!ctxEl) return;
    if (e.target.closest('.wx-menu')) return;
    if (Date.now() - ctxOpenedAt < 400) return;
    // 点在原来那条消息上：记下来，随后的 click 只负责“关”，不要重新弹
    // 点在“原来弹菜单那条”消息上：记下来，随后的 click 只负责关，不要再弹一次
    var hit = e.target.closest('.msg');
    ctxJustClosed = (hit && hit === ctxWrap) ? hit : null;
    setTimeout(function () { ctxJustClosed = null; }, 600);
    closeMsgMenu();
  }, true);
  window.addEventListener('resize', closeMsgMenu);
  window.addEventListener('scroll', closeMsgMenu, true);

  // 长按松手后浏览器补的 click（会误触下载 / 打开图片）直接拦掉
  document.addEventListener('click', function (e) {
    if (Date.now() < ctxSuppressClick && !e.target.closest('.wx-menu')) {
      e.preventDefault(); e.stopPropagation();
    }
  }, true);
}

function confirmDeleteMessage(m) {
  var isFile = (m.kind === 'file' && m.file);
  var text;
  if (m.cleaned) text = '原文件已清除，删除后这条记录就没有了，确定要删除吗？';
  else if (isFile) text = '消息记录和已上传的文件都会被一起删除，删除后无法恢复。';
  else text = '消息删除后无法恢复，确定要删除吗？';
  askDialog({
    title: '删除这条消息',
    text: text,
    okText: '删除', cancelText: '取消', danger: true
  }).then(function (ok) {
    if (!ok) return;
    var el = $('chatList').querySelector('.msg[data-mid="' + m.id + '"]');
    deleteMessage(m.id, el);
  });
}

/* ---------- 复制 / 删除 ---------- */
function copyText(text, cb) {
  var done = function () { if (cb) cb(); else toast('已复制'); };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
  } else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;top:-999px;opacity:0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); done(); } catch (_) { toast('复制失败'); }
  ta.remove();
}
function deleteMessage(mid, wrapEl) {
  api('/api/message/delete', { method: 'POST', body: { id: mid } })
    .then(function () {
      if (wrapEl && wrapEl.remove) wrapEl.remove();
      toast('已删除');
      syncAfterDelete();          // 文件消息：文件库里那条也一起没
    })
    .catch(function (e) { toast(e.message); });
}
/* 探活：只取 2 个字节，404 才算“文件没了”；
   网络错误、416（0 字节文件）、未登录都不当“没了”，避免误删记录 */
function fileAlive(fid) {
  return fetch('/api/files/' + fid, { headers: { Range: 'bytes=0-1' }, cache: 'no-store' })
    .then(function (r) {
      if (r.body && r.body.cancel) { try { r.body.cancel(); } catch (_) {} }
      return r.status !== 404;
    }, function () { return true; });
}

/* 点了下载/点开图片，才发现原文件已经被清理。
   处理：只把这条失效的文件记录清掉，聊天记录保留下来变成「已清理」灰卡片。 */
var goneBusy = false;
function download(file, wrap) {
  if (!file) return;
  fileAlive(file.id).then(function (alive) {
    if (alive) { startDownload(file); return; }
    fileGone(file, wrap);
  });
}
function startDownload(file) {
  var a = document.createElement('a');
  a.href = '/api/files/' + file.id + '?dl=1'; a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
}

function fileGone(file, wrap) {
  if (goneBusy) return;
  goneBusy = true;
  toast('原文件已被清除，这条记录保留');
  // 文件库删文件 = 只清文件，消息留着（服务端会存好文件名，前端渲染成「已清理」）
  api('/api/files/delete', { method: 'POST', body: { ids: [file.id] } })
    .catch(function () {})
    .then(function () {
      goneBusy = false;
      if (wrap && wrap.parentNode) {
        var m = wrap._msg || {};
        m.cleaned = true;                       // 先本地标一下，重拉回来更稳
        syncAfterDelete();
      } else {
        loadLibrary(); reloadChatSoft(); loadUsage();
      }
    });
}

function openViewer(file) {
  var inner = $('viewerInner');
  if (isImage(file.mime)) inner.innerHTML = '<img src="/api/files/' + file.id + '" alt="' + esc(file.name) + '">';
  else inner.innerHTML = '<video src="/api/files/' + file.id + '" controls autoplay></video>';
  $('viewer').classList.remove('hidden');
}
function closeViewer() { $('viewerInner').innerHTML = ''; $('viewer').classList.add('hidden'); }

function sendText() {
  var inp = $('msgInput');
  var text = inp.value.replace(/\s+$/, '');
  if (!text) return;
  if (text.length > 1000) {
    // 超过 1000 字：前端生成 TXT 文件，走上传流程
    var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    var ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    uploadBlob(blob, '消息_' + ts + '.txt');
    inp.value = ''; autoHeight(inp);
    return;
  }
  api('/api/message', { method: 'POST', body: { text: text } })
    .then(function () { inp.value = ''; autoHeight(inp); loadMessages(); })
    .catch(function (e) { toast(e.message); });
}
function autoHeight(el) { el.style.height = 'auto'; el.style.height = Math.min(130, el.scrollHeight) + 'px'; }
/* 输入框提示语：窄屏放不下长句会折行错位，窄屏只留短提示 */
function fitComposerPh() {
  var el = $('msgInput'); if (!el) return;
  el.placeholder = window.innerWidth >= 560
    ? '输入消息…（超过 1000 字将自动存为 TXT 文件）'
    : '输入消息…';
  el.title = '超过 1000 字将自动存为 TXT 文件发送';
}

/* ---------- 搜索：消息内容 + 文件名 ---------- */
var searchState = { q: '', type: 'all', timer: 0, seq: 0 };

function openSearch() {
  var bar = document.querySelector('.topbar'), panel = $('searchPanel');
  $('app').classList.add('searching');
  $('searchBar').classList.remove('hidden');
  panel.classList.remove('hidden');
  /* 顶栏上方可能还挂着安全提醒条，所以位置现算，不写死 60px */
  panel.style.top = (bar.offsetTop + bar.offsetHeight) + 'px';
  var inp = $('searchInput');
  inp.value = searchState.q || '';
  $('sbClear').classList.toggle('hidden', !inp.value);
  setTimeout(function () { inp.focus(); }, 30);
  if (!searchState.q) renderSearchHint(); else renderSearchResults(searchState.lastItems || [], searchState.lastTotal || 0, searchState.q);
}

function closeSearch() {
  srMulti.on = false; srMulti.sel = {};
  if ($('srMultiBar')) $('srMultiBar').classList.add('hidden');
  if ($('btnSrMulti')) $('btnSrMulti').classList.remove('active');
  $('app').classList.remove('searching');
  $('searchBar').classList.add('hidden');
  $('searchPanel').classList.add('hidden');
  $('searchInput').blur();
}

function renderSearchHint() {
  $('searchCount').textContent = '';
  $('searchResults').innerHTML = '<div class="sr-hint">输入关键词，搜聊天消息和文件名<br>' +
    '<span style="opacity:.75">也可以直接按 Ctrl+F 打开</span></div>';
}

/* 先转义再构造正则，保证和要替换的文本同一套变形 */
function hlStr(str, q) {
  var t = esc(str == null ? '' : String(str));
  if (!q) return t;
  var kw = esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try { return t.replace(new RegExp('(' + kw + ')', 'gi'), '<mark>$1</mark>'); }
  catch (e) { return t; }
}
/* 截取关键词附近的一段做摘要 */
function snip(text, q, pad) {
  text = String(text || '');
  pad = pad || 24;
  var i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (i < 0) return text.length > 90 ? text.slice(0, 90) + '…' : text;
  var st = Math.max(0, i - pad), en = Math.min(text.length, i + q.length + pad);
  return (st > 0 ? '…' : '') + text.slice(st, en) + (en < text.length ? '…' : '');
}

function runSearch() {
  var q = ($('searchInput').value || '').trim();
  searchState.q = q;
  $('sbClear').classList.toggle('hidden', !q);
  if (!q) { renderSearchHint(); return; }
  var seq = ++searchState.seq;
  $('searchResults').innerHTML = '<div class="sr-hint">搜索中…</div>';
  api('/api/search?q=' + encodeURIComponent(q) + '&type=' + searchState.type)
    .then(function (d) {
      if (seq !== searchState.seq) return;   /* 打字快时只认最后一次 */
      renderSearchResults(d.items || [], d.total || 0, q);
    })
    .catch(function (e) {
      if (seq !== searchState.seq) return;
      $('searchCount').textContent = '';
      $('searchResults').innerHTML = '<div class="sr-empty">搜索失败：' + esc(e.message) + '</div>';
    });
}

var SR_ARROW = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>';
var SR_DL = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10m0 0 3.6-3.6M12 14l-3.6-3.6"/><path d="M5 17.5h14"/></svg>';
var SR_TRASH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9.5 7V5.2A1.2 1.2 0 0 1 10.7 4h2.6a1.2 1.2 0 0 1 1.2 1.2V7"/><path d="M6.5 7l.8 12.1a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7"/><path d="M10.3 11v6M13.7 11v6"/></svg>';

function renderSearchResults(items, total, q) {
  searchState.lastItems = items; searchState.lastTotal = total;
  var box = $('searchResults');
  $('searchCount').textContent = total ? ('共 ' + total + ' 条') : '';
  if (!items.length) {
    box.innerHTML = '<div class="sr-empty">没有找到「' + esc(q) + '」<br>换个词，或把筛选切到「全部」试试</div>';
    srSync();
    return;
  }
  var html = '<div class="sr-tip">点文件直接下载 · 点文字复制内容</div>';
  html += items.map(function (it) {
    if (it.kind === 'file' && it.file) {
      var f = it.file, tg = fileTypeTag(f.mime, f.name);
      if (it.cleaned) {
        return '<div class="sr-item sr-cleaned" data-kind="file">' +
          '<div class="sr-ico" style="background:#9aa3ad">' + esc(tg.tag) + '</div>' +
          '<div class="sr-main"><div class="sr-title">' + hlStr(f.name, q) + '</div>' +
          '<div class="sr-sub">已清理 · ' + esc(fmtTime(it.created_at)) +
          (it.mine ? '' : ' · 其他设备') + '</div></div>' +
          '<button class="sr-del" type="button" title="删除' + (it.cleaned ? '记录' : '文件') + '">' + SR_TRASH + '</button>' +
          '<div class="sr-go">' + SR_ARROW + '</div></div>';
      }
      return '<div class="sr-item" data-kind="file">' +
        '<div class="sr-ico" style="background:' + tg.color + '">' + esc(tg.tag) + '</div>' +
        '<div class="sr-main"><div class="sr-title">' + hlStr(f.name, q) + '</div>' +
        '<div class="sr-sub">' + fmtSize(f.size) + ' · ' + esc(fmtTime(it.created_at)) +
        (it.mine ? '' : ' · 其他设备') + '</div></div>' +
        '<button class="sr-del" type="button" title="删除文件">' + SR_TRASH + '</button>' +
        '<div class="sr-go">' + SR_DL + '</div></div>';
    }
    return '<div class="sr-item" data-kind="text">' +
      '<div class="sr-ico" style="background:#7c8b9c">文</div>' +
      '<div class="sr-main"><div class="sr-title sr-text">' + hlStr(snip(it.text, q), q) + '</div>' +
      '<div class="sr-sub">' + esc(fmtTime(it.created_at)) + (it.mine ? '' : ' · 其他设备') + '</div></div>' +
      '<button class="sr-del" type="button" title="删除记录">' + SR_TRASH + '</button>' +
      '<div class="sr-go">' + SR_ARROW + '</div></div>';
  }).join('');
  box.innerHTML = html;
  var els = box.querySelectorAll('.sr-item');
  if (srMulti.on) {
    els.forEach(function (el, i) {
      var it = items[i], k = srKey(it);
      el._item = it;
      el.classList.toggle('selected', !!srMulti.sel[k]);
      var dz = el.querySelector('.sr-del');
      if (dz) dz.remove();               /* 多选模式下用底部批量删除，行内不再留个点不动的按钮 */
      var cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = !!srMulti.sel[k]; cb.className = 'sr-cb';
      el.insertBefore(cb, el.firstChild);
      el.onclick = function (e) {
        if (e.target !== cb) cb.checked = !cb.checked;
        if (cb.checked) srMulti.sel[k] = 1; else delete srMulti.sel[k];
        el.classList.toggle('selected', cb.checked);
        srSync();
      };
    });
    srSync();
    return;
  }
  els.forEach(function (el, i) {
    var it = items[i];
    el._item = it;            /* 高亮后 innerHTML 里拿不到原文，所以绑在元素上 */
    var del = el.querySelector('.sr-del');
    if (del) del.onclick = function (e) { e.stopPropagation(); delSearchItem(it); };
    el.onclick = function () { onResultClick(el); };
  });
}

/* ---------- 搜索结果的「多选」：全选 / 反选 / 批量删文件 ---------- */
var srMulti = { on: false, sel: {} };
function srKey(it) { return (it.kind === 'file' && it.file) ? ('f' + it.file.id) : ('m' + it.id); }
function srSync() {
  var items = searchState.lastItems || [];
  var n = items.filter(function (it) { return srMulti.sel[srKey(it)]; }).length;
  if ($('srMultiCount')) $('srMultiCount').textContent = '已选 ' + n + ' / ' + items.length;
  if ($('btnSrDel')) {
    $('btnSrDel').disabled = !n;
    $('btnSrDel').textContent = n ? '删除 (' + n + ')' : '删除';
  }
}
function srSetOn(on) {
  srMulti.on = on;
  if (!on) srMulti.sel = {};
  $('srMultiBar').classList.toggle('hidden', !on);
  $('btnSrMulti').classList.toggle('active', on);
  renderSearchResults(searchState.lastItems || [], searchState.lastTotal || 0, searchState.q);
}
function srAll(on) {
  srMulti.sel = {};
  (searchState.lastItems || []).forEach(function (it) { if (on) srMulti.sel[srKey(it)] = 1; });
  renderSearchResults(searchState.lastItems || [], searchState.lastTotal || 0, searchState.q);
}
function srInvert() {
  var items = searchState.lastItems || [], next = {};
  items.forEach(function (it) {
    var k = srKey(it);
    if (!srMulti.sel[k]) next[k] = 1;
  });
  srMulti.sel = next;
  renderSearchResults(items, searchState.lastTotal || 0, searchState.q);
}
function srDelete() {
  var items = searchState.lastItems || [];
  var ids = [], texts = 0;
  items.forEach(function (it) {
    if (!srMulti.sel[srKey(it)]) return;
    if (it.kind === 'file' && it.file && !it.cleaned) ids.push(it.file.id);
    else texts++;
  });
  if (!ids.length) return toast(texts ? '只支持批量删除文件；文字消息请到聊天里删' : '还没选东西');
  askDialog({
    title: '删除文件',
    text: '确定删除选中的 ' + ids.length + ' 个文件？此操作不可恢复。' +
          (texts ? '\n（另有 ' + texts + ' 条文字/已清理记录不会删除）' : ''),
    okText: '删除', danger: true
  }).then(function (ok) {
    if (!ok) return;
    api('/api/files/delete', { method: 'POST', body: { ids: ids } })
      .then(function (d) {
        toast('已删除 ' + d.deleted + ' 个文件');
        srMulti.sel = {};
        syncAfterDelete();
        setTimeout(runSearch, 500);
      })
      .catch(function (e) { toast(e.message); });
  });
}

/* 搜索结果行尾的删除：真文件删文件（聊天留「已清理」），文字/已清理删记录 */
function delSearchItem(it) {
  if (!it) return;
  var isFile = it.kind === 'file' && it.file && !it.cleaned;
  var name = isFile ? it.file.name : (it.text ? ('「' + snip(it.text, '') + '」') : '这条记录');
  askDialog({
    title: isFile ? '删除文件' : '删除记录',
    text: isFile ? ('确定删除「' + name + '」？文件会从服务器删掉，聊天里留一条「已清理」。')
                 : ('确定删除 ' + name + '？不可恢复。'),
    okText: '删除', danger: true
  }).then(function (ok) {
    if (!ok) return;
    var req = isFile
      ? api('/api/files/delete', { method: 'POST', body: { ids: [it.file.id] } })
      : api('/api/message/delete', { method: 'POST', body: { id: it.id } });
    req.then(function () {
      toast(isFile ? '文件已删除' : '记录已删除');
      syncAfterDelete();
      setTimeout(runSearch, 400);
    }).catch(function (e) { toast(e.message); });
  });
}

/* 跳到聊天里那条消息并闪一下；找不到（太老没加载进来）返回 false */
function jumpToMsg(id) {
  var el = $('chatList').querySelector('.msg[data-mid="' + id + '"]');
  if (!el) return false;
  closeSearch();
  if (state.tab !== 'chat') switchTab('chat');
  setTimeout(function () {
    el.scrollIntoView({ block: 'center' });
    el.classList.remove('msg-flash');
    void el.offsetWidth;                    /* 强制重排，让动画能重播 */
    el.classList.add('msg-flash');
    setTimeout(function () { el.classList.remove('msg-flash'); }, 1600);
  }, 120);                                  /* 等切页签时的列表刷新先跑完 */
  return true;
}

function onResultClick(el) {
  var it = el._item; if (!it) return;
  if (it.kind === 'file' && it.file) {
    if (it.cleaned) {                      // 原文件已清理：只跳到那条记录，别再试着下载
      var j0 = jumpToMsg(it.id);
      toast('原文件已被清除，这条记录还在');
      if (!j0) closeSearch();
      return;
    }
    var jumped = jumpToMsg(it.id);
    download(it.file);
    toast(jumped ? '已开始下载' : '已开始下载（这条较早，未跳转）');
    if (!jumped) closeSearch();
    return;
  }
  var txt = it.text || '';
  var jumped2 = jumpToMsg(it.id);
  copyText(txt, function () { toast(jumped2 ? '已复制，并跳到原消息' : '已复制（这条较早，未跳转）'); });
  if (!jumped2) closeSearch();
}

function bindSearch() {
  $('btnSearch').onclick = openSearch;
  $('btnSrMulti').onclick = function () { srSetOn(!srMulti.on); };
  $('btnSrAll').onclick = function () { srAll(true); };
  $('btnSrInv').onclick = srInvert;
  $('btnSrDel').onclick = srDelete;
  $('btnSrDone').onclick = function () { srSetOn(false); };
  $('sbCancel').onclick = closeSearch;
  $('sbBack').onclick = closeSearch;
  $('sbClear').onclick = function () {
    var inp = $('searchInput');
    inp.value = ''; searchState.q = '';
    $('sbClear').classList.add('hidden');
    renderSearchHint(); inp.focus();
  };
  $('searchInput').oninput = function () {
    var v = this.value;
    $('sbClear').classList.toggle('hidden', !v);
    clearTimeout(searchState.timer);
    searchState.timer = setTimeout(runSearch, 250);
  };
  $('searchInput').onkeydown = function (e) {
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
    else if (e.key === 'Enter') { e.preventDefault(); clearTimeout(searchState.timer); runSearch(); }
  };
  document.querySelectorAll('.sf').forEach(function (b) {
    b.onclick = function () {
      document.querySelectorAll('.sf').forEach(function (x) { x.classList.remove('active'); });
      b.classList.add('active');
      searchState.type = b.getAttribute('data-type');
      if ($('searchInput').value.trim()) runSearch();
    };
  });
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault();
      if (!$('app').classList.contains('hidden')) openSearch();
    }
  });
}

/* ---------- 小猫：常驻缩小、永远贴在某条边；点一下临时放大吃条小鱼 ---------- */
var catMoved = false;
function catEat() {
  var cat = $('catMascot');
  if (!cat || cat.classList.contains('eating')) return;
  cat.classList.add('eating');
  catGrow(true);   /* 吃鱼这一下回到原尺寸 */
  sendText();
  setTimeout(function () {
    cat.classList.remove('eating');
    catGrow(false); /* 吃完缩回去继续贴边 */
  }, 1400);
}

var CAT_W = 88, CAT_H = 97, CAT_M = 6, CAT_SMALL = 0.62;
var catPos = { x: 0, y: 0, s: CAT_SMALL, edge: 'bottom', ready: false };
var catDrag = { id: null, sx: 0, sy: 0, ox: 0, oy: 0, moved: false };
function catHost() { return document.querySelector('.composer'); }
/* 活动范围 = 输入框上方的聊天区，坐标用的是 composer 坐标系 */
function catArea() {
  var list = $('chatList'), host = catHost();
  if (!list || !host) return null;
  var lr = list.getBoundingClientRect(), hr = host.getBoundingClientRect();
  if (!lr.width || !lr.height) return null;
  return { left: lr.left - hr.left, right: lr.right - hr.left, top: lr.top - hr.top, bottom: lr.bottom - hr.top };
}
function catSize(s) {
  s = (s === undefined) ? catPos.s : s;
  return { w: Math.round(CAT_W * s), h: Math.round(CAT_H * s) };
}
function catFit() {
  var a = catArea(); if (!a) return;
  var b = catSize();
  var minX = a.left + CAT_M, maxX = a.right - b.w - CAT_M;
  var minY = a.top + CAT_M, maxY = a.bottom - b.h - CAT_M; /* 底边永远压在输入框上沿之上 */
  if (maxX < minX) maxX = minX;
  if (maxY < minY) maxY = minY;
  catPos.x = Math.max(minX, Math.min(maxX, catPos.x));
  catPos.y = Math.max(minY, Math.min(maxY, catPos.y));
}
function catApply() {
  var cat = $('catMascot'); if (!cat) return;
  cat.style.setProperty('--cat-x', Math.round(catPos.x) + 'px');
  cat.style.setProperty('--cat-y', Math.round(catPos.y) + 'px');
  cat.style.setProperty('--cat-s', catPos.s);
  cat.classList.toggle('docked', !!catPos.edge);
  cat.setAttribute('data-edge', catPos.edge || '');
}
/* 沿某条边贴齐（不改尺寸） */
function catDockTo(edge) {
  var a = catArea(); if (!a) return;
  var b = catSize();
  catPos.edge = edge;
  if (edge === 'left') catPos.x = a.left + CAT_M;
  if (edge === 'right') catPos.x = a.right - b.w - CAT_M;
  if (edge === 'top') catPos.y = a.top + CAT_M;
  if (edge === 'bottom') catPos.y = a.bottom - b.h - CAT_M;
  catFit();
}
/* 永远吸到最近的一条边：中间不允许停留 */
function catSnap() {
  var a = catArea(); if (!a) return;
  var b = catSize();
  var g = {
    left: catPos.x - a.left,
    right: a.right - (catPos.x + b.w),
    top: catPos.y - a.top,
    bottom: a.bottom - (catPos.y + b.h)
  };
  var edge = 'bottom', best = Infinity;
  ['left', 'right', 'top', 'bottom'].forEach(function (k) { if (g[k] < best) { best = g[k]; edge = k; } });
  var cx = catPos.x + b.w / 2, cy = catPos.y + b.h / 2;
  catPos.edge = edge;
  if (edge === 'left' || edge === 'right') catPos.y = cy - b.h / 2;
  else catPos.x = cx - b.w / 2;
  catDockTo(edge);
}
/* 默认位置：底边居中 */
function catHome() {
  var a = catArea(); if (!a) return;
  catPos.s = CAT_SMALL;
  var b = catSize();
  catPos.x = a.left + (a.right - a.left - b.w) / 2;
  catPos.y = a.bottom - b.h - CAT_M;
  catPos.edge = 'bottom';
  catFit();
}
/* 临时换尺寸（吃鱼时放大），中心点不动、原贴的边继续贴 */
function catGrow(big) {
  if (!catArea()) return;
  var b0 = catSize(), cx = catPos.x + b0.w / 2, cy = catPos.y + b0.h / 2;
  catPos.s = big ? 1 : CAT_SMALL;
  var b1 = catSize();
  catPos.x = cx - b1.w / 2;
  catPos.y = cy - b1.h / 2;
  if (catPos.edge) catDockTo(catPos.edge); else catFit();
  catApply();
}
function catSavePos() {
  try {
    localStorage.setItem('ltCatX', Math.round(catPos.x));
    localStorage.setItem('ltCatY', Math.round(catPos.y));
    localStorage.setItem('ltCatEdge', catPos.edge || 'bottom');
  } catch (e) { }
}
function catRestorePos() {
  var x = NaN, y = NaN;
  try {
    x = parseFloat(localStorage.getItem('ltCatX'));
    y = parseFloat(localStorage.getItem('ltCatY'));
  } catch (e) { }
  catPos.s = CAT_SMALL;
  if (!isFinite(x) || !isFinite(y)) { catHome(); catApply(); catPos.ready = true; return; }
  catPos.x = x; catPos.y = y;
  catSnap(); /* 旧位置可能停在中间，加载时直接吸回最近的边 */
  catApply(); catPos.ready = true;
}
/* 登录页阶段聊天区是隐藏的（宽高为 0），定位会全部落空、猫停在 (0,0)。
   这时先把猫藏起来，等进入应用、聊天区有尺寸后再摆到默认位 / 存档位。 */
function catReposition() {
  var cat = $('catMascot'); if (!cat) return;
  if (!catPos.ready || catPos.placed) return;
  if (!catArea()) { requestAnimationFrame(catReposition); return; }
  catPos.placed = true;
  var saved = null;
  try { saved = localStorage.getItem('ltCatX'); } catch (e) { }
  if (saved === null) catHome(); else catSnap();
  catApply();
  cat.style.visibility = '';
}
function catBindDrag() {
  var cat = $('catMascot');
  if (!cat || !window.PointerEvent) return;
  /* 首帧定位不要过渡，否则会看到它从输入框里滑出来 */
  cat.style.transition = 'none';
  catRestorePos();
  /* 聊天区还没尺寸（登录页 / 隐藏中）时先藏起来，等 enterApp 后再摆位 */
  if (!catArea()) { cat.style.visibility = 'hidden'; catPos.placed = false; }
  requestAnimationFrame(function () { requestAnimationFrame(function () { cat.style.transition = ''; }); });
  cat.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    catDrag.id = e.pointerId;
    catDrag.sx = e.clientX; catDrag.sy = e.clientY;
    catDrag.ox = catPos.x; catDrag.oy = catPos.y;
    catDrag.moved = false;
    try { cat.setPointerCapture(e.pointerId); } catch (err) { }
  });
  cat.addEventListener('pointermove', function (e) {
    if (catDrag.id !== e.pointerId) return;
    if (!catDrag.moved && Math.abs(e.clientX - catDrag.sx) + Math.abs(e.clientY - catDrag.sy) < 5) return;
    if (!catDrag.moved) {
      catDrag.moved = true;
      cat.classList.add('dragging');
      cat.classList.remove('docked');
      catPos.edge = ''; /* 拖动期间不贴边 */
    }
    catPos.x = catDrag.ox + (e.clientX - catDrag.sx);
    catPos.y = catDrag.oy + (e.clientY - catDrag.sy);
    catFit(); catApply();
    e.preventDefault();
  });
  function endDrag(e) {
    if (catDrag.id !== e.pointerId) return;
    catDrag.id = null;
    cat.classList.remove('dragging');
    if (catDrag.moved) {
      catMoved = true;
      setTimeout(function () { catMoved = false; }, 320);
      catSnap(); catApply(); catSavePos(); /* 松手必贴边，不会停在中间 */
    }
  }
  cat.addEventListener('pointerup', endDrag);
  cat.addEventListener('pointercancel', endDrag);
  var refit = function () {
    if (!catPos.ready) return;
    catSnap(); catApply();
  };
  window.addEventListener('resize', refit);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', refit);
}
function uploadBlob(blob, name) {
  var hint = $('uploadHint');
  hint.textContent = '正在上传 ' + name + ' …';
  var q = '/api/upload?name=' + encodeURIComponent(name) + '&type=' + encodeURIComponent(blob.type || 'application/octet-stream');
  api(q, { method: 'PUT', body: blob, raw: true, headers: { 'Content-Type': blob.type || 'application/octet-stream' } })
    .then(function () { hint.textContent = ''; loadMessages(); loadMySpace(); })
    .catch(function (e) { hint.textContent = ''; toast('上传失败：' + e.message); loadMySpace(); });
}
function onFilesPicked(files) {
  var fs = Array.prototype.slice.call(files || []);
  if (!fs.length) return;
  var need = 0;
  for (var i = 0; i < fs.length; i++) need += fs[i].size || 0;
  // 上传前整批预检：装不下就整体退回，一个都不发，避免部分上传
  api('/api/quota/precheck', { method: 'POST', body: { sizes: fs.map(function (f) { return f.size || 0; }) } })
    .then(function (d) {
      if (d.ok) { for (var i = 0; i < fs.length; i++) uploadBlob(fs[i], fs[i].name || 'file'); return; }
      askDialog({
        title: '空间不足，本批全部退回',
        text: '这批 ' + fs.length + ' 个文件共 ' + fmtSize(need) + '，' +
          (d.free_bytes != null ? '剩余空间只有 ' + fmtSize(d.free_bytes) + '，装不下。' : '超出配额。') +
          '未上传任何文件，删掉部分文件腾出空间后再传。',
        okText: '知道了'
      });
    })
    .catch(function () { for (var i = 0; i < fs.length; i++) uploadBlob(fs[i], fs[i].name || 'file'); });
}

/* ---------- 文件库 ---------- */
var DIR_ICON = {
  asc: '<svg viewBox="0 0 24 24"><path d="M4 12l1.41 1.41L11 7.83V20h2V7.83l5.58 5.59L20 12l-8-8-8 8z"/></svg>',
  desc: '<svg viewBox="0 0 24 24"><path d="M20 12l-1.41-1.41L13 16.17V4h-2v12.17l-5.58-5.59L4 12l8 8 8-8z"/></svg>'
};
function libSortItem(v) {
  for (var i = 0; i < LIB_SORTS.length; i++) if (LIB_SORTS[i].v === v) return LIB_SORTS[i];
  return LIB_SORTS[0];
}
function refreshLibSortUI() {
  $('libSortLabel').textContent = libSortItem(state.libSort).text;
  $('btnLibDir').innerHTML = DIR_ICON[state.libOrder] || DIR_ICON.desc;
  $('libSortMenu').innerHTML = LIB_SORTS.map(function (it) {
    return '<button type="button" data-v="' + it.v + '" class="' +
      (it.v === state.libSort ? 'on' : '') + '">' + esc(it.text) + '</button>';
  }).join('');
}
function closeSortMenu() {
  $('libSortMenu').classList.add('hidden');
  $('ddLibSort').classList.remove('open');
}
function closeThemeMenu() {
  $('themeMenu').classList.add('hidden');
  $('ddTheme').classList.remove('open');
}
function closeUserMenu() {
  $('userMenu').classList.add('hidden');
  $('ddUser').classList.remove('open');
}
function closeAllMenus() {
  closeSortMenu();
  closeThemeMenu();
  closeUserMenu();
}

function loadLibrary() {
  var box = $('libList');
  box.innerHTML = '<div class="lib-empty">加载中…</div>';
  return api('/api/library?sort=' + state.libSort + '&order=' + state.libOrder).then(function (d) {
    state.libFiles = d.files || [];
    state.libTotal = d.total;
    renderLibrary();
  }).catch(function (e) { box.innerHTML = '<div class="lib-empty">加载失败：' + esc(e.message) + '</div>'; });
}
function libFiltered() {
  var q = (state.libQuery || '').trim().toLowerCase();
  if (!q) return state.libFiles;
  return state.libFiles.filter(function (f) { return (f.name || '').toLowerCase().indexOf(q) !== -1; });
}
function renderLibrary() {
  var box = $('libList');
  var files = state.libFiles, q = (state.libQuery || '').trim();
  var shown = libFiltered();
  state.libShown = shown;
  $('libCount').textContent = files.length;
  $('libSummary').textContent = q
    ? ('匹配 ' + shown.length + ' / ' + files.length + ' 个 · 占用 ' + fmtSize(state.libTotal))
    : ('共 ' + files.length + ' 个文件 · 占用 ' + fmtSize(state.libTotal));
  $('libSearchClear').classList.toggle('hidden', !q);
  libHits = []; libHitIdx = -1;
  $('libNavWrap').classList.toggle('hidden', !(q && shown.length));
  $('libNavPos').textContent = '';
  Array.from(state.selected).forEach(function (id) {
    if (!files.some(function (f) { return f.id === id; })) state.selected.delete(id);
  });
  refreshLibSortUI();
  if (!files.length) {
    box.innerHTML = '<div class="lib-empty">还没有文件。发送的文件会集中显示在这里。</div>';
    updateMultiUI();
    return;
  }
  if (!shown.length) {
    box.innerHTML = '<div class="lib-empty">没有匹配「' + esc(q) + '」的文件</div>';
    updateMultiUI();
    return;
  }
  box.innerHTML = '';
  shown.forEach(function (f) {
    var row = document.createElement('div');
    row.className = 'lib-item' + (state.selected.has(f.id) ? ' selected' : '');
    row.dataset.id = f.id;
    row.innerHTML =
      (state.multi ? '<input type="checkbox" ' + (state.selected.has(f.id) ? 'checked' : '') + '>' : '') +
      fileIcon(f.mime, f.name) +
      '<div class="lib-main"><div class="lib-name">' + esc(f.name) + '</div>' +
      '<div class="lib-sub">' + fmtSize(f.size) + ' · ' + fmtTime(f.created_at) + '</div></div>' +
      '<button class="lib-dl" title="下载"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg></button>' +
      '<button class="lib-del" title="删除"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M3 6h18m-2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>';
    var cb = row.querySelector('input');
    if (cb) cb.onchange = function () { toggleSel(f.id, cb.checked); };
    row.querySelector('.lib-main').onclick = function () {
      // 多选模式下点条目切换选中；普通模式下点名字不做任何事，下载请点右侧按钮
      if (state.multi) toggleSel(f.id, !state.selected.has(f.id));
    };
    row.querySelector('.lib-dl').onclick = function () { download(f); };
    row.querySelector('.lib-del').onclick = function () { confirmDelete([f.id]); };
    box.appendChild(row);
  });
  // 搜索时给命中项加黄色高亮，配合 ▲▼ 定位；保留当前定位（重拉列表不打断）
  if (q) {
    var prevLib = box.querySelector('.lib-item.hit-cur');
    var prevLibId = prevLib ? prevLib.dataset.id : null;
    libHits = Array.prototype.slice.call(box.querySelectorAll('.lib-item'));
    libHits.forEach(function (r) { r.classList.add('hit'); });
    var keep = -1;
    if (prevLibId !== null) {
      for (var i = 0; i < libHits.length; i++) {
        if (libHits[i].dataset.id === prevLibId) { keep = i; break; }
      }
    }
    if (keep < 0 && libHits.length) keep = 0;
    if (keep >= 0) {
      libHitIdx = keep;
      libHits[keep].classList.add('hit-cur');
      $('libNavPos').textContent = (keep + 1) + '/' + libHits.length;
    }
  }
  updateMultiUI();
}
/* 文件库 ▲▼ 定位（与聊天搜索一致，循环跳转） */
var libHits = [], libHitIdx = -1;
function libNav(dir) {
  if (!libHits.length) return;
  libHitIdx = libHitIdx < 0
    ? (dir > 0 ? 0 : libHits.length - 1)
    : (libHitIdx + dir + libHits.length) % libHits.length;
  var cur = $('libList').querySelector('.lib-item.hit-cur');
  if (cur) cur.classList.remove('hit-cur');
  var row = libHits[libHitIdx];
  row.classList.add('hit-cur');
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  $('libNavPos').textContent = (libHitIdx + 1) + '/' + libHits.length;
}
function toggleSel(id, on) {
  if (on) state.selected.add(id); else state.selected.delete(id);
  updateMultiUI();
}
function updateMultiUI() {
  var total = state.libFiles.length;
  $('multiBar').classList.toggle('hidden', !state.multi);
  $('btnMulti').classList.toggle('active', state.multi);
  $('multiCount').textContent = '已选 ' + state.selected.size + ' / ' + total;
  $('btnDelSel').disabled = state.selected.size === 0;
  $('btnDelSel').textContent = state.selected.size ? '删除 (' + state.selected.size + ')' : '删除';
  var rows = $('libList').querySelectorAll('.lib-item');
  Array.prototype.forEach.call(rows, function (row) {
    var id = Number(row.dataset.id), on = state.selected.has(id);
    row.classList.toggle('selected', on);
    var cb = row.querySelector('input');
    if (cb) cb.checked = on;
  });
}
/* 删掉文件 / 消息之后，聊天和文件库必须一起变：
   轮询是「since=lastMsgId 往后追加」，删掉的历史它永远不会自己消失，
   所以这里把聊天整段重拉一次，文件库也跟着重拉。 */
function reloadChatSoft() {
  var box = $('chatList');
  if (!box) return Promise.resolve();
  var st = box.scrollTop;
  var atBottom = (box.scrollHeight - box.scrollTop - box.clientHeight) < 48;
  state.lastMsgId = 0;
  box.innerHTML = '';
  return loadMessages().then(function () { if (!atBottom) box.scrollTop = st; });
}
function syncAfterDelete() {
  reloadChatSoft();
  loadLibrary();
  loadUsage();
  loadMySpace();
  if ($('storageStat')) loadStorageInfo();
}

function confirmDelete(ids) {
  // 单个 / 多个删除不要密码，点一下确认即可；只有「清空文件」才输密码
  askDialog({
    title: '删除文件',
    text: ids.length > 1
      ? ('确定删除选中的 ' + ids.length + ' 个文件？此操作不可恢复。')
      : '确定删除这个文件？此操作不可恢复。',
    okText: '删除', danger: true
  }).then(function (ok) {
    if (!ok) return;
    api('/api/files/delete', { method: 'POST', body: { ids: ids } }).then(function (d) {
      toast('已删除 ' + d.deleted + ' 个文件（聊天记录保留，标为已清理）');
      state.selected.clear();
      syncAfterDelete();          // 聊天里对应的那条也一起消失
    }).catch(function (e) { toast(e.message); });
  });
}

/* ---------- 设置 ---------- */
function loadSettings() {
  api('/api/settings').then(function (d) {
    var s = d.settings; state.settings = s;
    var _sh = String(s.session_hours || '');
    if (['5', '24', '72', '168'].indexOf(_sh) < 0) _sh = '24';
    $('setSessionHours').value = _sh;
    $('setLanGuard').checked = s.lan_guard !== '0';
    if ($('setUpdateMirror')) $('setUpdateMirror').value = s.update_mirrors || '';
    // 存储目录输入框默认留空 = 没改；真实位置用灰色占位字回显（见 syncStorageHint）
    $('setStorage').value = '';
    state.storageLocked = s.storage_locked === '1';
    $('setStorage').disabled = state.storageLocked;
    $('btnSaveStorage').disabled = state.storageLocked;
    $('btnSaveStorage').title = state.storageLocked ? '容器部署：文件目录由卷挂载决定' : '';
    syncStorageHint();
    var admin = !!(state.user && state.user.is_admin);
    if (admin) {
      loadUsers(); loadUsage();
    } else {
      // 2026-12-10：只剩「1 位管理员 + 若干普通用户」两层。
      // 普通用户只保留「聊天」「偏好设置」「关于（只有版本号与项目地址）」：
      // 存储设置整块、关于里的更新三件套、账号管理里的新建/搜索/列表，全部不下放。
      $('panelStorage').classList.add('hidden');
      $('userGroups').hidden = true;
      $('btnCheckUpdate').hidden = true;
      $('btnMirrorCfg').hidden = true;
      $('btnApplyUpdate').classList.add('hidden');
      $('aboutStatus').hidden = true;
      $('aboutHint').hidden = true;
    }
    loadStorageInfo();          // 统计块已挪到「偏好设置」，普通用户也要看自己的占用
    loadMyPrefs();
  }).catch(function (e) { toast(e.message); });
}
/* 我的清理偏好：定期清理像清手机缓存，人人可改、只作用于自己的文件 */
function loadMyPrefs() {
  api('/api/me/prefs').then(function (d) {
    var p = d.prefs || {};
    $('setCleanDays').value = p.cleanup_days;
    $('setCleanMb').value = p.cleanup_max_mb;
    $('setCleanIv').value = p.cleanup_interval_hours;
    $('setMaxUp').value = p.max_upload_mb;
    $('setThumbKeep').checked = !!p.thumb_keep;
    // 访问与安全：每个人的登录习惯各管各的
    $('setSessionHours').value = String(p.session_hours || 24);
    $('setLanGuard').checked = !!p.lan_guard;
  }).catch(function () {});
}
function saveMyPrefs() {
  var body = {
    cleanup_days: +$('setCleanDays').value || 0,
    cleanup_max_mb: +$('setCleanMb').value || 0,
    cleanup_interval_hours: +$('setCleanIv').value || 24,
    max_upload_mb: +$('setMaxUp').value || 0,
    thumb_keep: $('setThumbKeep').checked,
    session_hours: +$('setSessionHours').value || 24,
    lan_guard: $('setLanGuard').checked
  };
  api('/api/me/prefs', { method: 'POST', body: body })
    .then(function () { toast('偏好已保存（只影响你自己的账号）'); loadMyPrefs(); })
    .catch(function (e) { toast(e.message); });
}
function quotaLabel(mb) {
  if (!mb || mb <= 0) return '不限';
  var gb = mb / 1024;
  return (gb >= 100 ? Math.round(gb) : Math.round(gb * 10) / 10) + ' GB';
}
function loadUsers() {
  api('/api/usage').then(function (d) {
    state.usageData = d;
    renderUserGroups();
  }).catch(function () {
    /* 弱网下拉取失败：1.5 秒后自动重试一次；界面靠乐观更新保持正确 */
    if (!loadUsers._retrying) {
      loadUsers._retrying = true;
      setTimeout(function () { loadUsers._retrying = false; loadUsers(); }, 1500);
    }
  });
}
/* 本地乐观更新：先改缓存立即回显，再后台拉一次真相源同步 */
function mutateUsageLocal(fn) {
  var d = state.usageData;
  if (d && d.per_user) { fn(d); renderUserGroups(); }
  loadUsers();
}
/* 用户列表渲染：默认整组收起（一行都不显示），按钮「展开 N 个 ▾」；搜索时自动展开过滤 */
function renderUserGroups() {
  var wrap = $('userGroups');
  if (!wrap || !state.user) return;
  var d = state.usageData;
  var isAdmin = !!state.user.is_admin;
  wrap.hidden = !isAdmin;
  if (!isAdmin) return;
  if (!state.grp) state.grp = { admin: false, user: false, q: '' };
  var all = (d && d.per_user) || [];
  var q = (state.grp.q || '').toLowerCase();
  var f = function (u) { return !q || u.username.toLowerCase().indexOf(q) >= 0; };
  // 2026-12-10：只有一位管理员（本人），列表里只列普通用户
  var normal = all.filter(function (u) { return !u.is_owner && !u.is_admin; }).filter(f);
  $('grpAdminWrap').hidden = true;
  renderGroup('grpUserWrap', 'grpUserBar', 'grpUserList', normal, 'user', q);
}
function renderGroup(wrapId, barId, listId, rows, key, q) {
  var wrapEl = $(wrapId), bar = $(barId), list = $(listId);
  if (!rows.length) { wrapEl.hidden = true; return; }
  wrapEl.hidden = false;
  list.innerHTML = '';
  rows.forEach(function (u) { list.appendChild(userRow(u, !!u.is_owner)); });
  var open = !!state.grp[key] || !!q;          // 搜索非空时强制展开
  list.classList.toggle('hidden', !open);
  bar.textContent = open ? '收起 ▴' : ('展开 ' + rows.length + ' 个 ▾');
  bar.onclick = function () { state.grp[key] = !state.grp[key]; renderUserGroups(); };
}
function userRow(u, isOwnerSelf) {
  var self = (u.username === state.user.username);
  var row = document.createElement('div');
  row.className = 'user-row' + (!self && !isOwnerSelf ? ' clickable' : '');
  /* 角色标识：管理员金色 VIP，普通用户灰色 USER */
  var isVip = !!(u.is_owner || u.is_admin);
  row.innerHTML = '<span class="un">' + esc(u.username) + '</span>' +
    '<span class="role-tag ' + (isVip ? 'vip' : 'user') + '">' + (isVip ? 'VIP' : 'USER') + '</span>' +
    (self ? '<span class="badge">我</span>' : '') +
    '<span class="sp"></span>' +
    '<span class="u-quota">' + quotaLabel(u.quota_mb) + '</span>' +
    '<span class="u-stat">' + u.count + ' 个 · ' + fmtSize(u.size) + '</span>';
  if (!self && !isOwnerSelf) row.onclick = function () { openUserOp(u); };
  return row;
}
/* 账号操作弹窗：改配额 / 升降级 / 删除，全部收纳在这里 */
function openUserOp(u) {
  state.opUser = u;
  $('opName').textContent = u.username;
  var roleTxt = u.is_owner ? '第一管理员' : (u.is_admin ? '管理员' : '普通用户');
  $('opRole').textContent = roleTxt; $('opRole').style.display = '';
  $('opStat').textContent = u.count + ' 个文件 · 已用 ' + fmtSize(u.size);
  $('opQuota').value = u.quota_mb > 0 ? Math.round(u.quota_mb / 102.4) / 10 : 0;
  var np = $('opNewPass'), np2 = $('opNewPass2');
  if (np) np.value = '';
  if (np2) np2.value = '';
  $('opPassErr').classList.add('hidden');
  $('userOpModal').classList.remove('hidden');
}
/* 两次密码比对：不一致就在框下方出红字，按钮始终可点 */
function opPassCheck() {
  var a = ($('opNewPass').value || '').trim();
  var b = ($('opNewPass2').value || '').trim();
  var bad = b.length > 0 && a !== b;
  $('opPassErr').classList.toggle('hidden', !bad);
  return bad;
}
function closeUserOp() { $('userOpModal').classList.add('hidden'); }
function loadMySpace() {
  var row = $('mySpaceCard');
  if (!row || !state.user) return;
  /* 资料行（合并卡片上行） */
  var nm = $('profileName');
  if (nm) nm.textContent = state.user.username;
  var rb = $('profileRole');
  if (rb) {
    var isVipSelf = !!(state.user.is_owner || state.user.is_admin);
    rb.textContent = isVipSelf ? 'VIP' : 'USER';
    rb.className = 'role-tag ' + (isVipSelf ? 'vip' : 'user');
    rb.hidden = false;
  }
  /* 空间行（合并卡片下行）：单行排完 label + 数值 + 进度条 + 剩余 + 百分比 */
  api('/api/quota').then(function (d) {
    var used = d.used_bytes || 0, qmb = d.quota_mb || 0;
    if (qmb <= 0) {
      row.innerHTML = '<span class="ms-t">我的空间</span>' +
        '<span class="ps-num">' + fmtSize(used) + '<span class="ms-sub"> / 不限</span></span>' +
        '<span class="ps-flex"></span>' +
        '<span class="ms-sub2">磁盘剩余 ' + fmtSize(d.disk_free || 0) + '</span>';
      return;
    }
    var limit = qmb * 1024 * 1024;
    var pct = Math.min(100, (used / limit) * 100);
    var cls = pct >= 100 ? 'ms-red' : (pct >= 90 ? 'ms-amber' : 'ms-green');
    var free = Math.max(0, limit - used);
    var note = pct >= 100 ? ' · 已满' : (pct >= 90 ? ' · 即将用尽' : '');
    row.innerHTML = '<span class="ms-t">我的空间</span>' +
      '<span class="ps-num">' + fmtSize(used) + '<span class="ms-sub"> / ' + fmtSize(limit) + '</span></span>' +
      '<span class="ms-bar"><i class="' + cls + '" style="width:' + pct.toFixed(1) + '%"></i></span>' +
      '<span class="ms-sub2">剩余 ' + fmtSize(free) + note + '</span>' +
      '<span class="ms-pct ' + cls + '">' + pct.toFixed(0) + '%</span>';
  }).catch(function () { row.innerHTML = ''; });
}
function loadUsage() {
  // 偏好设置里的「账号 X 个 · 消息 X 条」汇总行已删，管理端仍靠 loadUsers 拉列表
  var box = $('usageBox');
  if (!box) return;
  api('/api/usage').then(function (d) {
    box.innerHTML = '账号 <b>' + d.users + '</b> 个 · 消息 <b>' + d.messages + '</b> 条 · 文件共 <b>' + fmtSize(d.total_bytes) + '</b>';
  }).catch(function () {});
}
function syncStorageHint() {
  var el = $('setStorage');
  if (!el || el.value) return;               // 用户正在填新路径就不覆盖
  var head = state.storageLocked ? '容器部署，固定在：' : '当前保存在：';
  el.placeholder = head + (state.storageRoot || '读取中…');
}
function loadStorageInfo() {
  api('/api/storage/info').then(function (d) {
    state.storageCount = d.file_count;
    state.storageRoot = d.root || '';
    syncStorageHint();
    var pct = d.disk_total ? Math.min(100, (d.disk_used / d.disk_total) * 100) : 0;
    $('storageStat').innerHTML =
      '<div class="st-bar"><i style="width:' + pct.toFixed(1) + '%"></i></div>' +
      '<div class="st-sub">' +
        '<span class="stc">共 ' + d.file_count + ' 个文件</span>' +
        '<span class="stc">已用 ' + fmtSize(d.used_bytes) + '</span>' +
        '<span class="stc">剩余 ' + fmtSize(d.disk_free) + '</span>' +
      '</div>';
  }).catch(function () { $('storageStat').innerHTML = '<div class="st-sub">占用信息读取失败</div>'; });
}
/* ---------- 备份导出 / 恢复 ---------- */
function exportBackup() {
  var btn = $('btnBackupExport'), old = btn.textContent;
  btn.disabled = true; btn.textContent = '正在打包…';
  fetch('/api/backup/export', { credentials: 'same-origin' }).then(function (r) {
    if (!r.ok) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        throw new Error(d.error || ('导出失败 ' + r.status));
      });
    }
    var cd = r.headers.get('Content-Disposition') || '';
    var m = /filename="([^"]+)"/.exec(cd);
    var name = m ? m[1] : ('ifreetrans-backup-' + Date.now() + '.zip');
    return r.blob().then(function (b) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(b); a.download = name;
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
      toast('备份已开始下载');
    });
  }).catch(function (e) { toast(e.message); })
    .then(function () { btn.disabled = false; btn.textContent = old; });
}

function restoreBackup(input) {
  var f = input.files && input.files[0];
  input.value = '';                       /* 允许重复选同一个文件 */
  if (!f) return;
  if (!/\.zip$/i.test(f.name || '') && (f.type || '').indexOf('zip') < 0) {
    return toast('请选择导出的 .zip 备份包');
  }
  if (f.size > 128 * 1024 * 1024) return toast('备份包不能超过 128 MB');
  askDialog({
    title: '恢复备份',
    text: '用「' + f.name + '」覆盖当前的账号、聊天记录和设置？\n恢复后服务会自动重启，当前页面要重新加载；旧库会留一份在配置目录里。',
    okText: '确认恢复', danger: true
  }).then(function (ok) {
    if (!ok) return;
    var xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/backup/restore');
    xhr.setRequestHeader('Content-Type', 'application/zip');
    xhr.onload = function () {
      var d = {};
      try { d = JSON.parse(xhr.responseText); } catch (e) {}
      if (xhr.status === 200 && d.ok !== false) {
        toast('恢复完成，正在重启…');
        waitRestartSoft();
      } else {
        toast(d.error || ('恢复失败 ' + xhr.status));
      }
    };
    xhr.onerror = function () { toast('网络中断，恢复没有完成'); };
    xhr.send(f);
  });
}

function waitRestartSoft() {
  var tries = 0, oks = 0;
  var tick = function () {
    tries++;
    fetch('/api/health', { cache: 'no-store' }).then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.ok) {
          oks++;
          if (oks >= 2) { location.reload(); return; }
        } else { oks = 0; }
        retry();
      }).catch(function () { oks = 0; retry(); });
  };
  var retry = function () {
    if (tries > 60) return toast('服务没有起来，请手动重启应用');
    setTimeout(tick, 900);
  };
  setTimeout(tick, 1800);
}

/* ---------- 一键整理文字：对话框里看得见的文字合并成一个 txt ---------- */
var SWEEP_LIMIT = 1000;
var SWEEP_STAR = '*******************************************';
var SWEEP_MARK = '\u21e9\u21e9';
function msgText(el) {
  var b = el.querySelector('.bubble');
  var t = (b ? (b.innerText || b.textContent || '') : '');
  return t.replace(/^\s+/, '').replace(/\s+$/, '');
}
function msgTs(el) {
  var m = el._msg;
  return (m && m.created_at) ? Number(m.created_at) : 0;
}
function visibleChatItems() {
  var list = $('chatList');
  if (!list) return [];
  var box = list.getBoundingClientRect();
  var nodes = list.querySelectorAll('.msg[data-kind="text"]');
  var out = [];
  if (box.height > 0) {
    for (var i = 0; i < nodes.length; i++) {
      var r = nodes[i].getBoundingClientRect();
      if (!r.height) continue;
      if (r.bottom <= box.top + 1 || r.top >= box.bottom - 1) continue;  // 完全在可视区外
      var t = msgText(nodes[i]);
      if (t) out.push({ ts: msgTs(nodes[i]), text: t });
    }
    return out;
  }
  // 聊天页当前没显示（比如停在设置页）：从最新一条往前取，凑够上限为止
  var total = 0;
  for (var j = nodes.length - 1; j >= 0; j--) {
    var s = msgText(nodes[j]);
    if (!s) continue;
    out.unshift({ ts: msgTs(nodes[j]), text: s });
    total += s.length + 24;                       // 24 约等于一行「时间xxx ⇩⇩」的长度
    if (total >= SWEEP_LIMIT) break;
  }
  return out;
}
function buildSweepTxt(items) {
  var head = '##时间跨度##   ' + fmtTime(items[0].ts) + '至' + fmtTime(items[items.length - 1].ts);
  var body = '', used = 0, cut = false;
  for (var i = 0; i < items.length; i++) {
    var blk = '\n时间' + fmtTime(items[i].ts) + ' ' + SWEEP_MARK + '\n' + items[i].text;
    if ((head.length + 1 + SWEEP_STAR.length + body.length + blk.length) > SWEEP_LIMIT) { cut = true; break; }
    body += blk; used++;
  }
  if (!used) {                                     // 第一条就超了，硬切
    var room = SWEEP_LIMIT - head.length - 1 - SWEEP_STAR.length - 24;
    body = '\n时间' + fmtTime(items[0].ts) + ' ' + SWEEP_MARK + '\n' +
           items[0].text.slice(0, Math.max(20, room));
    used = 1; cut = true;
  }
  return { text: head + '\n' + SWEEP_STAR + body, count: used, cut: cut };
}
function sweepVisibleText() {
  var items = visibleChatItems();
  if (!items.length) { toast('对话框里没有可见的文字'); return; }
  var r = buildSweepTxt(items);
  var d = new Date();
  var name = '对话框文字_' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) +
             '-' + p2(d.getHours()) + p2(d.getMinutes()) + '.txt';
  var blob = new Blob(['\ufeff' + r.text], { type: 'text/plain;charset=utf-8' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  toast('已整理 ' + r.count + ' 条文字' + (r.cut ? '（到 ' + SWEEP_LIMIT + ' 字符为止）' : '') + '，开始下载');
}

function purgeAll() {
  askDialog({
    title: '清空文件',
    text: '将永久删除当前账号的全部文件（账号与设置保留）。此操作不可恢复，请输入当前账号密码确认。',
    okText: '确认清除', danger: true,
    input: true, inputType: 'password', inputLabel: '当前账号密码', placeholder: '输入密码',
    validate: function (v) { return v ? '' : '请输入密码'; }
  }).then(function (pwd) {
    if (!pwd) return;
    api('/api/storage/clear', { method: 'POST', body: { password: pwd } }).then(function (d) {
      toast('已清空 ' + d.deleted + ' 个文件（聊天记录保留）');
      syncAfterDelete();          // 聊天里的文件消息也一起清掉
    }).catch(function (e) { toast(e.message); });
  });
}

/* ---------- 关于 / 在线更新（做法参考 GhubFreeBox） ---------- */
var aboutTimer = 0;
var PHASE_TEXT = {
  checking: '正在查询最新版本…', downloading: '正在下载新版本…',
  installing: '正在校验并安装…', done: '安装完成，正在重启…'
};

function aboutStatus(text, kind) {
  var el = $('aboutStatus'); if (!el) return;
  el.textContent = text;
  el.className = 'about-status' + (kind ? ' ' + kind : '');
}

function loadAbout() {
  var ver = (state.settings && state.settings.version) || '';
  if (ver) $('aboutVer').textContent = ver;
  api('/api/update/status').then(function (d) {
    $('aboutVer').textContent = d.current || ver || '—';
    var a = $('aboutRepo');
    if (a) { a.href = d.repo_url || '#'; a.title = d.repo || ''; }
    renderMirrorChips(d.mirror_presets || []);
    // 在线更新仅管理员：普通用户只看到版本号与项目地址，连检查都不发
    if (!state.user || !state.user.is_admin) {
      $('btnApplyUpdate').classList.add('hidden');
      return;
    }
    checkUpdate(false, true);          // 进来先静默查一次（服务端有 5 分钟缓存）
  }).catch(function () {});
}

/* 加速源：预设一键追加，也可以手填/删空＝直连 */
function renderMirrorChips(presets) {
  var box = $('mirrorChips');
  if (!box || box.childElementCount) return;
  (presets.length ? presets : [
    { name: 'gh-proxy.com', prefix: 'https://gh-proxy.com/' },
    { name: 'ghfast.top', prefix: 'https://ghfast.top/' },
    { name: 'ghproxy.net', prefix: 'https://ghproxy.net/' }
  ]).forEach(function (p) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'chip'; b.textContent = '+ ' + p.name;
    b.onclick = function () { addMirror(p.prefix); };
    box.appendChild(b);
  });
  var c = document.createElement('button');
  c.type = 'button'; c.className = 'chip'; c.textContent = '清空（直连）';
  c.onclick = function () { $('setUpdateMirror').value = ''; };
  box.appendChild(c);
}
function addMirror(prefix) {
  var el = $('setUpdateMirror');
  var lines = el.value.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
  if (lines.indexOf(prefix) < 0) lines.push(prefix);
  el.value = lines.join('\n');
}
function saveMirror() {
  var raw = $('setUpdateMirror').value.trim();
  api('/api/settings', { method: 'POST', body: { update_mirrors: raw } })
    .then(function (d) {
      state.settings.update_mirrors = raw;
      $('setUpdateMirror').value = d.mirrors ? d.mirrors.join('\n') : raw;
      toast(raw ? '加速源已保存' : '已改为直连');
      closeMirrorModal();
    })
    .catch(function (e) { toast(e.message); });
}
/* 加速设置弹窗（收纳在「检查更新」右侧按钮里） */
function openMirrorModal() { $('mirrorModal').classList.remove('hidden'); }
function closeMirrorModal() { $('mirrorModal').classList.add('hidden'); }

function checkUpdate(force, silent) {
  if (!silent) aboutStatus('正在检查更新…');
  var btn = $('btnApplyUpdate');
  api('/api/update/check' + (force ? '?force=1' : '')).then(function (d) {
    if (d.error) { if (!silent) aboutStatus(d.error, 'err'); return; }
    if (d.available) {
      aboutStatus('发现新版本 v' + d.latest + '（当前 v' + d.current + '）', 'ok');
      btn.textContent = '立即更新到 v' + d.latest;
      btn.classList.remove('hidden');
      var notes = $('aboutNotes');
      if (d.notes) { notes.textContent = d.notes; notes.classList.remove('hidden'); }
      else notes.classList.add('hidden');
    } else {
      aboutStatus('当前已是最新版本（v' + d.current + '）', 'ok');
      btn.classList.add('hidden');
      $('aboutNotes').classList.add('hidden');
    }
  }).catch(function (e) { if (!silent) aboutStatus('检查失败：' + e.message, 'err'); });
}

function applyUpdate() {
  var btn = $('btnApplyUpdate');
  btn.disabled = true;
  aboutStatus('开始更新…');
  api('/api/update/apply', { method: 'POST', body: {} }).then(function () {
    pollUpdate();
  }).catch(function (e) { btn.disabled = false; aboutStatus(e.message, 'err'); });
}

function pollUpdate() {
  clearTimeout(aboutTimer);
  api('/api/update/status').then(function (d) {
    var p = d.progress || {};
    var txt = PHASE_TEXT[p.phase] || p.message || '正在更新…';
    if (p.phase === 'downloading' && p.done) {
      txt += ' ' + (p.done / 1048576).toFixed(1) + (p.total ? '/' + (p.total / 1048576).toFixed(1) : '') + ' MB';
    }
    if (p.phase === 'error') { aboutStatus(p.message || '更新失败', 'err'); $('btnApplyUpdate').disabled = false; return; }
    if (p.phase === 'idle') { aboutStatus(p.message || '当前已是最新版本', 'ok'); $('btnApplyUpdate').disabled = false; return; }
    aboutStatus(txt);
    if (p.phase === 'done') { waitRestart(); return; }
    aboutTimer = setTimeout(pollUpdate, 900);
  }).catch(function () { aboutTimer = setTimeout(pollUpdate, 1200); });
}

/* 升级后 execv 重启，等服务真的换成新版本再刷新页面 */
function waitRestart() {
  var tries = 0;
  var tick = function () {
    tries++;
    fetch('/api/health', { cache: 'no-store' }).then(function (r) { return r.json(); })
      .then(function (d) {
        var now = (state.settings && state.settings.version) || '';
        if (d && d.ok && (d.version !== now || tries > 12)) { location.reload(); return; }
        retry();
      }).catch(retry);
  };
  var retry = function () {
    if (tries > 60) { aboutStatus('服务没有起来，请手动重启应用', 'err'); return; }
    setTimeout(tick, 1000);
  };
  aboutStatus('重启中，稍等几秒…');
  setTimeout(tick, 1200);
}

/* ---------- 轮询 ---------- */
var pollTimer = null, reconcileTimer = null;
function startPolling() {
  stopPolling();
  pollTimer = setInterval(function () {
    if (state.tab === 'chat' && !document.hidden) loadMessages();
  }, 2500);
  // 轻量对账：30 秒只问一句「多少条 / 最大 id」，对不上才整段重拉。
  // 别的设备删了消息、文件库清了文件，靠这个同步过来；平时几乎不传数据，页面也不会闪。
  reconcileTimer = setInterval(reconcileChat, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) reconcileChat(); });
}
function stopPolling() {
  if (pollTimer) clearInterval(pollTimer); pollTimer = null;
  if (reconcileTimer) clearInterval(reconcileTimer); reconcileTimer = null;
}

function reconcileChat() {
  if (!state.user || state.tab !== 'chat' || document.hidden) return Promise.resolve();
  if (state.reconciling) return Promise.resolve();
  state.reconciling = true;
  return api('/api/messages/head').then(function (d) {
    state.reconciling = false;
    if (state.headTotal === null) return;            // 还没完成首次加载，别急着重画
    var shown = Math.min(d.total || 0, 500);
    var local = $('chatList').querySelectorAll('.msg').length;
    if (d.total === state.headTotal && d.max_id === state.headMax && shown === local) return;
    return reloadChatSoft();
  }).catch(function () { state.reconciling = false; });
}

/* ---------- Tab 切换 ---------- */
/* 离开功能页＝取消搜索：清空两条搜索条并复原列表 */
function resetSearches() {
  var cs = $('chatSearch'), ls = $('libSearch');
  if (cs.value || state.chatQuery) {
    cs.value = ''; state.chatQuery = '';
    applyChatFilter();
  }
  if (ls.value || state.libQuery) {
    ls.value = ''; state.libQuery = '';
    renderLibrary();
  }
}

function switchTab(name) {
  if (state.tab !== name) resetSearches();
  state.tab = name;
  document.querySelectorAll('.tab').forEach(function (x) {
    x.classList.toggle('active', x.getAttribute('data-tab') === name);
  });
  ['chat', 'library', 'settings'].forEach(function (v) {
    $('view-' + v).classList.toggle('hidden', v !== name);
  });
  if (name === 'library') { state.selected.clear(); state.multi = false; loadLibrary(); }
  if (name === 'settings') { loadSettings(); loadAbout(); loadMySpace(); }
  if (name === 'chat') loadMessages();
}

/* ---------- 修改密码弹窗 ---------- */
function openPwdModal() {
  $('pwdOld').value = ''; $('pwdNew').value = ''; $('pwdNew2').value = '';
  $('pwdModal').classList.remove('hidden');
  setTimeout(function () { $('pwdOld').focus(); }, 30);
}
function closePwdModal() { $('pwdModal').classList.add('hidden'); }

/* ---------- 公共电脑模式：10 分钟无操作（鼠标/点击/滚轮/按键/触摸）自动退出 ---------- */
var IDLE_LOGOUT_MS = 10 * 60 * 1000, idleTimer = null;
function publicPC() {
  try { return localStorage.getItem('ltPublicPC') === '1'; } catch (e) { return false; }
}
function armIdleLogout() {
  clearTimeout(idleTimer);
  if (!publicPC() || !state.user) { idleTimer = null; return; }
  idleTimer = setTimeout(function () {
    idleTimer = null;
    if (!state.user || !publicPC()) return;
    doLogout();
    toast('已因 10 分钟无操作自动退出');
  }, IDLE_LOGOUT_MS);
}

function doLogout() {
  clearTimeout(idleTimer); idleTimer = null;
  api('/api/logout', { method: 'POST' }).then(function () {
    state.user = null; stopPolling(); showAuth(false);
    resetSearches();
    // 退出＝清掉密码（只读拦截浏览器回填），账号名保留回显
    var au = $('authUser'), ap = $('authPass');
    au.value = ''; ap.value = '';
    $('authRemember').checked = false;
    ap.readOnly = true;
    setTimeout(function () {
      ap.readOnly = false;
      try { var lu = localStorage.getItem('ltLoginUser'); if (lu) au.value = lu; } catch (e) { }
      au.focus();
    }, 80);
  }).catch(function () {});
}

/* ---------- 事件绑定 ---------- */
function bind() {
  // 登录
  $('authForm').onsubmit = function (e) {
    e.preventDefault();
    var u = $('authUser').value.trim(), p = $('authPass').value;
    var err = $('authErr'); err.textContent = '';
    var path = state.needSetup ? '/api/setup' : '/api/login';
    var pub = !state.needSetup && publicPC();
    var body = { username: u, password: p };
    /* 公共电脑模式：永远不走记住密码（免登录 cookie 会留下来），浏览器也不许保存密码 */
    if (!state.needSetup) body.remember = !pub && $('authRemember').checked;
    if (pub) {
      if ($('authRemember').checked) { $('authRemember').checked = false; }
      var ap = $('authPass');
      /* 提交瞬间就清空并把类型摘成 text + 只读：浏览器抓不到凭据、也不会自动回填 */
      ap.value = ''; ap.type = 'text'; ap.setAttribute('readonly', 'readonly');
    }
    api(path, { method: 'POST', body: body }).then(function (d) {
      state.user = d.user; $('authPass').value = '';
      /* 记在本地（公共电脑模式不记）：账号名总是回显；勾了记住密码则连密码一起存 */
      if (!pub) {
        try {
          localStorage.setItem('ltLoginUser', u);
          if (!state.needSetup && $('authRemember').checked) {
            localStorage.setItem('ltSavedUser', u);
            localStorage.setItem('ltSavedPass', btoa(encodeURIComponent(p)));
          } else {
            localStorage.removeItem('ltSavedUser');
            localStorage.removeItem('ltSavedPass');
          }
        } catch (e) { }
      }
      enterApp();
    }).catch(function (e2) {
      err.textContent = e2.message;
      if (pub) { var ap = $('authPass'); ap.type = 'password'; ap.removeAttribute('readonly'); ap.focus(); }
    });
  };

  // 公共电脑选项：勾选状态记在 localStorage，重开页面/重启浏览器都保留
  var apub = $('authPublic');
  apub.checked = publicPC();
  apub.onchange = function () {
    try { localStorage.setItem('ltPublicPC', this.checked ? '1' : '0'); } catch (e) { }
    armIdleLogout();
  };
  // 无操作计时：鼠标移动/点击/滚轮/按键/触摸都算活动，有动静就重置十分钟
  ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'].forEach(function (ev) {
    document.addEventListener(ev, function () {
      if (publicPC() && state.user) armIdleLogout();
    }, { passive: true });
  });

  // 清除密码：删掉本地记住的密码，下次登录需重新输入（账号名保留）
  $('btnClearSaved').onclick = function () {
    askDialog({
      title: '清除密码',
      text: '确定清除记住的密码？下次登录需要重新输入（账号名保留）。',
      okText: '清除', danger: true
    }).then(function (ok) {
      if (!ok) return;
      try {
        localStorage.removeItem('ltSavedPass');
        localStorage.removeItem('ltSavedUser');
      } catch (e) { }
      $('authPass').value = '';
      $('authRemember').checked = false;
      $('btnClearSaved').classList.add('hidden');
      toast('已清除记住的密码，下次登录需重新输入');
    });
  };

  // Tab
  var brand = document.querySelector('.brand');
  if (brand) {
    brand.style.cursor = 'pointer';
    brand.title = '回到传输（聊天）';
    brand.onclick = function () {
      closeSearch();
      switchTab('chat');
    };
  }
  document.querySelectorAll('.tab').forEach(function (t) {
    t.onclick = function () { switchTab(t.getAttribute('data-tab')); };
  });

  // 聊天
  $('btnSend').onclick = sendText;
  chatSmooth.bind();
  bindMsgMenu();
  $('catMascot').onclick = function () { if (catMoved) { catMoved = false; return; } catEat(); };
  catBindDrag();
  bindSearch();
  $('msgInput').oninput = function () { autoHeight(this); };
  fitComposerPh();
  window.addEventListener('resize', fitComposerPh);
  $('msgInput').onkeydown = function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); }
  };
  $('btnAttach').onclick = function () { $('fileInput').click(); };
  $('fileInput').onchange = function () { onFilesPicked(this.files); this.value = ''; };

  // 文件库：排序下拉（就地展开）+ 升降序 + 多选
  $('ddLibSort').querySelector('.dd-btn').onclick = function (e) {
    e.stopPropagation();
    var menu = $('libSortMenu');
    var wasOpen = !menu.classList.contains('hidden');
    closeSortMenu();
    if (wasOpen) return;
    refreshLibSortUI();
    menu.classList.remove('hidden');
    $('ddLibSort').classList.add('open');
  };
  $('libSortMenu').onclick = function (e) {
    var b = e.target.closest('button[data-v]');
    if (!b) return;
    e.stopPropagation();
    state.libSort = b.getAttribute('data-v');
    state.libOrder = libSortItem(state.libSort).dir;   // 换排序项时回到该项的自然方向
    try { localStorage.setItem('lt_libsort', state.libSort); localStorage.setItem('lt_libdir', state.libOrder); } catch (_) {}
    closeSortMenu();
    loadLibrary();
  };
  $('btnLibDir').onclick = function (e) {
    e.stopPropagation();
    state.libOrder = state.libOrder === 'desc' ? 'asc' : 'desc';
    try { localStorage.setItem('lt_libdir', state.libOrder); } catch (_) {}
    refreshLibSortUI();
    loadLibrary();
  };
  document.addEventListener('click', closeAllMenus);
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeAllMenus(); closePwdModal(); closeAccentModal();
      var au = $('addUserModal'), rn = $('renameModal');
      if (au) au.classList.add('hidden');
      if (rn) rn.classList.add('hidden'); }
  });

  $('btnMulti').onclick = function () {
    state.multi = !state.multi;
    if (!state.multi) state.selected.clear();
    loadLibrary();
  };
  $('btnSelDone').onclick = function () {
    state.multi = false; state.selected.clear(); loadLibrary();
  };
  $('btnSelAll').onclick = function () {
    var list = state.libShown || state.libFiles;
    var all = list.length > 0 && list.every(function (f) { return state.selected.has(f.id); });
    state.selected.clear();
    if (!all) list.forEach(function (f) { state.selected.add(f.id); });
    updateMultiUI();
  };
  $('btnSelInv').onclick = function () {
    (state.libShown || state.libFiles).forEach(function (f) {
      if (state.selected.has(f.id)) state.selected.delete(f.id);
      else state.selected.add(f.id);
    });
    updateMultiUI();
  };
  $('btnDelSel').onclick = function () {
    if (!state.selected.size) return;
    confirmDelete(Array.from(state.selected));
  };

  // 文件库搜索（与聊天搜索一致：即时过滤 + ▲▼ 定位 + ↑↓ 键）
  $('libSearch').oninput = function () {
    state.libQuery = this.value;
    renderLibrary();
  };
  $('libSearch').onkeydown = function (e) {
    if (e.key === 'ArrowUp') { e.preventDefault(); libNav(-1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); libNav(1); }
  };
  $('libNavUp').onclick = function () { libNav(-1); };
  $('libNavDn').onclick = function () { libNav(1); };
  $('libSearchClear').onclick = function () {
    $('libSearch').value = '';
    state.libQuery = '';
    renderLibrary();
    $('libSearch').focus();
  };

  // 聊天顶部搜索（输入即时过滤消息；↑↓ 定位命中项）
  $('chatSearch').oninput = function () {
    state.chatQuery = this.value;
    applyChatFilter();
  };
  $('chatSearch').onkeydown = function (e) {
    if (e.key === 'ArrowUp') { e.preventDefault(); chatNav(-1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); chatNav(1); }
  };
  $('chatNavUp').onclick = function () { chatNav(-1); };
  $('chatNavDn').onclick = function () { chatNav(1); };
  $('chatSearchClear').onclick = function () {
    $('chatSearch').value = '';
    state.chatQuery = '';
    applyChatFilter();
    $('chatSearch').focus();
  };

  // 账号菜单：账户设置 / 修改密码 / 退出登录
  $('ddUser').querySelector('.dd-btn').onclick = function (e) {
    e.stopPropagation();
    var menu = $('userMenu');
    var wasOpen = !menu.classList.contains('hidden');
    closeAllMenus();
    if (wasOpen) return;
    menu.classList.remove('hidden');
    $('ddUser').classList.add('open');
  };
  $('userMenu').onclick = function (e) {
    // 顶部用户名区与「账户设置」按钮共用 data-act，均指向账户设置
    var b = e.target.closest('[data-act]');
    if (!b) return;
    e.stopPropagation();
    var act = b.getAttribute('data-act');
    closeAllMenus();
    if (act === 'account') {
      switchTab('settings');
      setTimeout(function () {
        var p = $('panelAccount');
        if (p && p.scrollIntoView) p.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }, 60);
    } else if (act === 'password') {
      openPwdModal();
    } else if (act === 'logout') {
      doLogout();
    }
  };

  // 修改密码弹窗
  $('pwdClose').onclick = closePwdModal;
  $('pwdCancel').onclick = closePwdModal;
  $('pwdModal').onclick = function (e) { if (e.target === this) closePwdModal(); };
  $('pwdSubmit').onclick = function () {
    var o = $('pwdOld').value, n = $('pwdNew').value, n2 = $('pwdNew2').value;
    if (!o) return toast('请输入原密码');
    if (n.length < 6) return toast('新密码至少 6 位');
    if (n !== n2) return toast('两次输入的新密码不一致');
    api('/api/me/password', { method: 'POST', body: { old: o, new: n } })
      .then(function () { closePwdModal(); toast('密码已修改'); })
      .catch(function (e2) { toast(e2.message); });
  };
  // ---- 账号：三行入口，点开才弹窗 ----
  function openAddUser() {
    var owner = !!(state.user && state.user.is_owner);
    $('newUser').value = ''; $('newPass').value = ''; $('newAdmin').checked = false;
    $('newQuota').value = 150;
    $('newAdminRow').classList.toggle('hidden', !owner);
    $('newQuotaHint').textContent = owner
      ? '普通用户默认 150 GB；勾选「设为管理员」自动改为 500 GB，均可手改'
      : '默认 150 GB，可手改；0 = 不限';
    api('/api/quota').then(function (d) {
      $('addUserDisk').textContent = '磁盘剩余 ' + fmtSize(d.disk_free || 0) + ' · 配额只做上限，不预扣空间';
    }).catch(function () { $('addUserDisk').textContent = ''; });
    $('addUserModal').classList.remove('hidden');
    setTimeout(function () { $('newUser').focus(); }, 30);
  }
  function closeAddUser() { $('addUserModal').classList.add('hidden'); }
  function openRename() {
    $('myName').value = (state.user && state.user.username) || '';
    $('renameModal').classList.remove('hidden');
    setTimeout(function () { $('myName').focus(); $('myName').select(); }, 30);
  }
  function closeRename() { $('renameModal').classList.add('hidden'); }

  $('rowAddUser').onclick = openAddUser;
  $('rowMyPass').onclick = openPwdModal;
  // 资料卡用户名旁的笔形按钮 → 改名弹窗
  var rpen = $('btnRenameInline');
  if (rpen) rpen.onclick = openRename;
  $('userSearch').oninput = function () {
    if (!state.grp) state.grp = { admin: false, user: false, q: '' };
    state.grp.q = this.value.trim().toLowerCase();
    renderUserGroups();
  };
  $('addUserClose').onclick = closeAddUser;
  $('addUserCancel').onclick = closeAddUser;
  $('addUserModal').onclick = function (e) { if (e.target === this) closeAddUser(); };
  $('newAdmin').onchange = function () {
    var cur = $('newQuota').value;
    if (this.checked && cur === '150') $('newQuota').value = 500;
    if (!this.checked && cur === '500') $('newQuota').value = 150;
  };

  /* 账号操作弹窗绑定 */
  $('userOpClose').onclick = closeUserOp;
  $('userOpCancel').onclick = closeUserOp;
  $('userOpModal').onclick = function (e) { if (e.target === this) closeUserOp(); };
  $('opQuotaSave').onclick = function () {
    var u = state.opUser; if (!u) return;
    var quotaMb = Math.max(0, parseInt($('opQuota').value, 10) || 0) * 1024;
    api('/api/users/' + u.id + '/quota', { method: 'POST', body: { quota_mb: quotaMb } })
      .then(function () {
        closeUserOp();
        toast('配额已更新为 ' + quotaLabel(quotaMb));
        mutateUsageLocal(function (d) {
          d.per_user.forEach(function (x) { if (x.id === u.id) x.quota_mb = quotaMb; });
        });
        loadUsage();
        if (u.id === state.user.id || u.username === state.user.username) loadMySpace();
      })
      .catch(function (e) { toast(e.message); });
  };
  $('opNewPass').oninput = opPassCheck;
  $('opNewPass2').oninput = opPassCheck;
  $('opReset').onclick = function () {
    var u = state.opUser; if (!u) return;
    var pw = ($('opNewPass').value || '').trim();
    var pw2 = ($('opNewPass2').value || '').trim();
    if (!pw) { toast('先填新密码'); return; }
    if (pw.length < 6) { toast('新密码至少 6 位'); return; }
    if (pw !== pw2) { $('opPassErr').classList.remove('hidden'); toast('两次密码不一致'); return; }
    $('opPassErr').classList.add('hidden');
    askDialog({
      title: '重置密码',
      text: '把「' + u.username + '」的登录密码改掉？他下次登录要用新密码，旧密码立即失效。',
      okText: '确认重置'
    }).then(function (ok) {
      if (!ok) return;
      api('/api/users/' + u.id + '/password', { method: 'POST', body: { password: pw } })
        .then(function () { closeUserOp(); toast('密码已重置'); })
        .catch(function (e) { toast(e.message); });
    });
  };
  $('opDelete').onclick = function () {
    var u = state.opUser; if (!u) return;
    askDialog({
      title: '删除账号',
      text: '删除账号「' + u.username + '」及其所有文件？不可恢复。',
      okText: '确认删除', danger: true
    }).then(function (ok) {
      if (!ok) return;
      api('/api/users/' + u.id + '/delete', { method: 'POST', body: {} })
        .then(function () {
          closeUserOp(); toast('已删除');
          mutateUsageLocal(function (d) {
            d.per_user = d.per_user.filter(function (x) { return x.id !== u.id; });
          });
          loadUsage();
        })
        .catch(function (e) { toast(e.message); });
    });
  };
  $('renameClose').onclick = closeRename;
  $('renameCancel').onclick = closeRename;
  $('renameModal').onclick = function (e) { if (e.target === this) closeRename(); };

  $('btnAddUser').onclick = function () {
    var u = $('newUser').value.trim(), p = $('newPass').value;
    if (u.length < 2) return toast('用户名至少 2 字');
    if (/[\\\/\.\s]/.test(u)) return toast('用户名不能含空格 / \\ .');
    if (p.length < 6) return toast('密码至少 6 位');
    var wantAdmin = $('newAdmin').checked;
    var quotaMb = Math.max(0, parseInt($('newQuota').value, 10) || 0) * 1024;
    function submit(confirmPw) {
      api('/api/users', { method: 'POST', body: {
        username: u, password: p, is_admin: wantAdmin, quota_mb: quotaMb, confirm: confirmPw || ''
      } })
      .then(function () {
        closeAddUser();
        toast('账号已创建'); loadUsers(); loadUsage(); loadMySpace();
      })
      .catch(function (e) { toast(e.message); });
    }
    if (wantAdmin && state.user && state.user.is_owner) {
      // 建管理员需输入自己的登录密码确认
      askDialog({
        title: '创建管理员', text: '将「' + u + '」设为管理员，需输入你的登录密码确认。',
        input: true, inputType: 'password', inputLabel: '登录密码', okText: '确认创建',
        validate: function (v) { return (v || '').length ? '' : '请输入登录密码'; }
      }).then(function (pw) { if (pw) submit(pw); });
    } else submit('');
  };
  $('btnRenameMe').onclick = function () {
    var v = ($('myName').value || '').trim();
    if (v.length < 2) return toast('用户名至少 2 字');
    if (/[\\\/\.\s]/.test(v)) return toast('不能含空格 / \\ .');
    if (v === (state.user.username || '')) return toast('和现在的用户名一样');
    api('/api/me/username', { method: 'POST', body: { username: v } })
        .then(function (d) {
          closeRename();
          state.user.username = d.username;
          refreshAvatarBlock(); renderUserAvatar(); loadMySpace();
          $('chatList').innerHTML = ''; state.lastMsgId = 0; loadMessages();
          loadUsers(); loadUsage();
          toast('已改名为 ' + d.username);
        })
        .catch(function (e) { toast(e.message); });
  };
  // 访问与安全：改完即存，不留保存按钮（后端是部分更新，只提交这两项，
  // 未点保存的定期清理输入不会被顺带写进去）
  // 两道去重：① 和上次已存的值完全一样就不发请求（同一选项反复点不会写库）；
  //           ② 300ms 内连续操作合并成一次，避免连点/来回切产生一串写操作
  var _accessTimer = null, _accessLast = null;
  function accessSnapshot() {
    return String($('setSessionHours').value) + '|' + ($('setLanGuard').checked ? '1' : '0');
  }
  function saveAccessPrefs() {
    var snap = accessSnapshot();
    if (snap === _accessLast) return;
    if (_accessTimer) clearTimeout(_accessTimer);
    _accessTimer = setTimeout(function () {
      _accessTimer = null;
      if (snap === _accessLast) return;
      api('/api/me/prefs', { method: 'POST', body: {
        session_hours: +$('setSessionHours').value || 24,
        lan_guard: $('setLanGuard').checked
      }}).then(function () { _accessLast = snap; toast('已保存'); })
        .catch(function (e) { toast(e.message); loadMyPrefs(); });
    }, 300);
  }
  $('setSessionHours').onchange = saveAccessPrefs;
  $('setLanGuard').onchange = saveAccessPrefs;
  var _saveBtns = document.querySelectorAll('.btn-save-all');
  for (var _si = 0; _si < _saveBtns.length; _si++) _saveBtns[_si].onclick = saveMyPrefs;
  $('btnCleanNow').onclick = function () {
    askDialog({
      title: '立即清理',
      text: '立即按当前清理规则执行一次？只清理你自己账号的文件，不影响其他账号；符合条件的文件会被永久删除。',
      okText: '立即清理', danger: true
    }).then(function (ok) {
      if (!ok) return;
      api('/api/cleanup', { method: 'POST', body: {} })
        .then(function (d) { toast('已清理 ' + d.deleted + ' 个文件'); syncAfterDelete(); })
        .catch(function (e) { toast(e.message); });
    });
  };
  $('btnSaveStorage').onclick = function () {
    var root = $('setStorage').value.trim();
    if (!root) return toast('留空表示不修改；要换目录请填新的绝对路径');
    askDialog({
      title: '切换存储目录',
      text: '把存储目录切到 ' + root + ' 并把各账号的文件搬过去？请确认路径正确且可写。',
      okText: '确认切换', danger: true
    }).then(function (ok) {
      if (!ok) return;
      api('/api/settings', { method: 'POST', body: { storage_root: root } })
        .then(function (d) {
          $('setStorage').value = '';
          toast('已切换，搬移 ' + d.moved + ' 项'); loadSettings();
        })
        .catch(function (e) { toast(e.message); });
    });
  };
  $('btnPurgeAll').onclick = purgeAll;
  $('btnBackupExport').onclick = exportBackup;
  $('btnBackupImport').onclick = function () { $('fileBackup').click(); };
  $('fileBackup').onchange = function () { restoreBackup(this); };
  $('btnCheckUpdate').onclick = function () { checkUpdate(true); };
  $('btnApplyUpdate').onclick = applyUpdate;
  $('btnMirrorCfg').onclick = openMirrorModal;
  $('mirrorClose').onclick = closeMirrorModal;
  $('mirrorCancel').onclick = closeMirrorModal;
  $('mirrorModal').onclick = function (e) { if (e.target === this) closeMirrorModal(); };
  $('btnSaveMirror').onclick = saveMirror;
  // 各设置区块折叠：默认收起，点标题行按钮展开/收起
  function bindSecFold(btnId, boxId) {
    $(btnId).onclick = function () {
      var folded = $(boxId).classList.toggle('hidden');
      this.textContent = folded ? '展开 ▾' : '收起 ▴';
    };
  }
  bindSecFold('btnCleanFold', 'cleanFields');
  bindSecFold('btnSpaceFold', 'spaceFields');
  bindSecFold('btnSecAccess', 'secAccessFields');
  bindSecFold('btnStorageFold', 'storageFields');
  bindSecFold('btnBackupFold', 'backupFields');
  bindSecFold('btnAcctFold', 'acctFields');
  // 灰字说明改为悬浮弹层：点标题右侧的 i 弹出，点空白处 / 滚动即关
  var _hintPop = null, _hintBtn = null;
  function closeHintPop() {
    if (_hintPop) { _hintPop.remove(); _hintPop = null; }
    if (_hintBtn) { _hintBtn.classList.remove('on'); _hintBtn = null; }
    document.removeEventListener('click', _hintOutside, true);
    window.removeEventListener('scroll', closeHintPop, true);
    window.removeEventListener('resize', closeHintPop);
  }
  function _hintOutside(e) {
    if (!_hintPop) return;
    if (_hintPop.contains(e.target)) return;
    if (_hintBtn && (_hintBtn === e.target || _hintBtn.contains(e.target))) return;
    closeHintPop();
  }
  function showHintPop(btn, key) {
    closeHintPop();
    var srcs = document.querySelectorAll('.hint[data-help="' + key + '"]');
    if (!srcs.length) return;
    var pop = document.createElement('div');
    pop.className = 'hint-pop';
    pop.setAttribute('role', 'dialog');
    var html = '';
    srcs.forEach(function (el) { html += '<p>' + el.innerHTML + '</p>'; });
    pop.innerHTML = '<div class="hint-pop-body">' + html + '</div>';
    pop.style.left = '0px';
    pop.style.top = '0px';
    pop.style.visibility = 'hidden';
    document.body.appendChild(pop);

    var r = btn.getBoundingClientRect();
    var vw = window.innerWidth, vh = window.innerHeight;
    var pw = Math.min(pop.offsetWidth, vw - 24);
    pop.style.width = pw + 'px';
    var ph = pop.offsetHeight;
    var left = Math.max(12, Math.min(r.left + r.width / 2 - pw / 2, vw - pw - 12));
    var top = r.bottom + 10, above = false;
    if (top + ph > vh - 12) { top = r.top - ph - 10; above = true; }
    if (top < 12) { top = 12; above = false; }
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
    pop.style.setProperty('--ax', Math.round(r.left + r.width / 2 - left) + 'px');
    pop.classList.toggle('above', above);
    pop.style.visibility = '';
    _hintPop = pop;
    _hintBtn = btn;
    btn.classList.add('on');
    setTimeout(function () {
      document.addEventListener('click', _hintOutside, true);
      window.addEventListener('scroll', closeHintPop, true);
      window.addEventListener('resize', closeHintPop);
    }, 0);
  }
  document.querySelectorAll('.hint-toggle').forEach(function (btn) {
    btn.onclick = function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (btn.classList.contains('on')) { closeHintPop(); return; }
      showHintPop(btn, btn.getAttribute('data-help-btn'));
    };
  });
  $('btnSweepText').onclick = sweepVisibleText;
  $('ddTheme').querySelector('.dd-btn').onclick = function (e) {
    e.stopPropagation();
    var menu = $('themeMenu');
    var wasOpen = !menu.classList.contains('hidden');
    closeAllMenus();
    if (wasOpen) return;
    refreshThemeUI();
    menu.classList.remove('hidden');
    $('ddTheme').classList.add('open');
  };
  $('themeMenu').onclick = function (e) {
    var ap = e.target.closest('button[data-act="appearance"]');
    if (ap) {
      e.stopPropagation();
      closeAllMenus();
      openAppearance(apCurrent);   // 「外观设置」：记住上次的页签
      return;
    }
    var b = e.target.closest('button[data-v]');
    if (b) {
      e.stopPropagation();
      applyTheme(b.getAttribute('data-v'), true);
      closeAllMenus();
    }
  };
  // 外观设置统一面板
  $('appearanceClose').onclick = closeAppearance;
  $('appearanceDone').onclick = closeAppearance;
  $('bgcPick').onclick = function () { $('chatBgInput').click(); };
  $('appearanceModal').onclick = function (e) { if (e.target === this) closeAppearance(); };
  $('appearanceTabs').onclick = function (e) {
    var b = e.target.closest('button[data-ap]');
    if (b) openAppearance(b.getAttribute('data-ap'));
  };
  $('appearanceReset').onclick = function () {
    if (apCurrent === 'accent') { applyAccent('', true); updateAccentWheelUI(); }
    else if (apCurrent === 'bg') { saveChatBg({ preset: '' }); }
    else if (apCurrent === 'glass') {
      try { localStorage.removeItem('lt_glass'); } catch (e) {}
      applyGlass(GLASS_DEF); renderGlassPanel();
    } else if (apCurrent === 'meta') {
      try { localStorage.removeItem('lt_meta'); } catch (e) {}
      applyMeta(META_DEF); renderMetaPanel();
    }
  };
  $('chatBgInput').onchange = function () { onChatBgPicked(this.files[0]); this.value = ''; };
  // 头像上传：选图 → 裁剪弹窗
  $('avatarInput').onchange = function () { onAvatarPicked(this.files[0]); this.value = ''; };
  // 消息右键 / 长按菜单
  applyAccent();             // 应用已保存的主题色
  applyGlass();              // 应用已保存的玻璃参数
  applyMeta();               // 应用已保存的时间文字样式
  refreshThemeUI();
  // 跟随系统：系统主题切换时实时生效
  if (window.matchMedia) {
    var mqDark = matchMedia('(prefers-color-scheme: dark)');
    var onSysTheme = function () { if (themePref() === 'auto') applyTheme('auto', false); };
    if (mqDark.addEventListener) mqDark.addEventListener('change', onSysTheme);
    else if (mqDark.addListener) mqDark.addListener(onSysTheme);
  }

  // 拖拽上传
  document.addEventListener('dragover', function (e) { if (state.tab === 'chat') e.preventDefault(); });
  document.addEventListener('drop', function (e) {
    if (state.tab !== 'chat') return;
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files.length) onFilesPicked(e.dataTransfer.files);
  });

  // 粘贴上传图片
  document.addEventListener('paste', function (e) {
    if (state.tab !== 'chat' || document.activeElement === $('msgInput')) return;
    var items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (var i = 0; i < items.length; i++) {
      if (items[i].type.indexOf('image/') === 0) {
        var f = items[i].getAsFile();
        if (f) { uploadBlob(f, '粘贴图片_' + Date.now() + '.png'); e.preventDefault(); }
      }
    }
  });
}

window.closeViewer = closeViewer;
document.addEventListener('DOMContentLoaded', function () { bind(); boot(); });
})();


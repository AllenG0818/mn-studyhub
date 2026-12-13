/* MN Card Color 0.8.9 · 三插件共享的「MN 原生卡片颜色」识别层
 * ---------------------------------------------------------------------------
 * 2026-11-15 真机量化修正：此前内置的 0..13 是 iOS 系统色，与 MarginNote
 * 自有色号语义完全不同（例如 colorIndex=7 真机是正红 #FA0000，旧值算成粉色）。
 * 现以 Bridge 权威接口 GET /study-sets/{id}/note-palette 的实测 16 色为准：
 *   colorIndex -1        → 未着色（真机 680 / 4084 个节点为此值）
 *   colorIndex  0..15    → 下表 displayColor.hex
 *   colorNumber 1..16    → 与 colorIndex 相差 1，仅在缺 colorIndex 时兜底
 *   displayColor/baseColor → { hex, rgba:{r,g,b,a} }，真机色板接口原样返回
 *   fillIndex            → 是否填充（0/1/2/-1），不是颜色，不参与归一
 *
 * 真机 tree 节点顶层没有任何颜色字段，全部藏在 node.metadata 里；sources()
 * 会展开 metadata，因此 read(node) 与 read(node.metadata) 结果一致。
 *
 * 本模块只做一件小事：把任意一种写法归一成
 *   { hex, key, label, index, source }
 * 供刷题脑图行 / 图谱节点 / 分析页知识卡片、背诵知识点列表与背诵卡片共用。
 *
 * 硬约束（与工程其它只读模块一致）：
 *   · 纯函数、无身份占位符、三插件字节完全一致；
 *   · 不写 localStorage、不发网络请求、不改业务 DOM、不改数据结构；
 *   · 只提供归一与色标 HTML，颜色如何呈现由各视图自己决定；
 *   · 读不到颜色返回 null，调用方一律回退到原有中性样式，绝不编造颜色。
 */
(function (global) {
  'use strict';

  /* 十六进制 / CSS 颜色字段：优先于数值索引，因为它是真实色值。
     0.8.9 增加 displayColor / baseColor：note-palette 与部分 MN 版本用它们。 */
  var HEX_FIELDS = [
    'color', 'fillColor', 'nodeColor', 'cardColor', 'titleColor',
    'bgColor', 'backgroundColor', 'excerptColor', 'strokeColor',
    'colorHex', 'hexColor', 'displayColor', 'baseColor'
  ];
  /* 索引 / 名称字段：数值索引走可校准色板，字符串可能是颜色名或色值 */
  var INDEX_FIELDS = ['colorIndex', 'colorStyle', 'colorName', 'style'];
  /* colorNumber 与 colorIndex 相差 1，必须单独处理，不能并进 INDEX_FIELDS */
  var NUMBER_FIELDS = ['colorNumber'];

  /* MarginNote 原生默认 16 色板（displayColor.hex），取自真机
     GET /study-sets/{id}/note-palette，source=default，colorIndexRange=0..15。
     索引含义因 MN 版本 / 用户自定义色板而异，宿主可用 setIndexMap({...})
     或 localStorage['mnhub.mesh.v2.card.color.index'] 覆盖，绝不擅自改写。 */
  var INDEX_PALETTE = {
    0:  '#FAF598',   /* 浅黄 */
    1:  '#BAF5AA',   /* 浅绿 */
    2:  '#AACAE4',   /* 浅蓝 */
    3:  '#FAA3AA',   /* 浅红 */
    4:  '#FAF500',   /* 黄 */
    5:  '#00F500',   /* 绿 */
    6:  '#00B7E4',   /* 青蓝 */
    7:  '#FA0000',   /* 红 */
    8:  '#FA7B00',   /* 橙 */
    9:  '#007B39',   /* 深绿 */
    10: '#003CA0',   /* 深蓝 */
    11: '#CB1A0F',   /* 深红 */
    12: '#FAF5E4',   /* 米白（MN 默认卡片底色，仍是有效颜色） */
    13: '#D6D1C3',   /* 浅灰 */
    14: '#B0ADA1',   /* 灰 */
    15: '#BF97C8'    /* 紫 */
  };
  /* 色板项直接给可读语义，避免把米白 / 浅灰按色相误判成黄 / 橙 */
  var INDEX_META = {
    0:  ['yellow', '浅黄'], 1:  ['green', '浅绿'], 2:  ['blue', '浅蓝'],
    3:  ['pink', '浅红'],   4:  ['yellow', '黄色'], 5:  ['green', '绿色'],
    6:  ['teal', '青蓝'],   7:  ['red', '红色'],   8:  ['orange', '橙色'],
    9:  ['green', '深绿'],  10: ['blue', '深蓝'],  11: ['red', '深红'],
    12: ['white', '米白'], 13: ['gray', '浅灰'],  14: ['gray', '灰色'],
    15: ['purple', '紫色']
  };
  var INDEX_OVERRIDE_KEY = 'mnhub.mesh.v2.card.color.index';
  var indexOverride = null;

  var HUE = [
    [16, 'red', '红色'], [40, 'orange', '橙色'], [70, 'yellow', '黄色'],
    [165, 'green', '绿色'], [195, 'teal', '青色'], [255, 'blue', '蓝色'],
    /* 正红只占 0–16°；335–360° 是 MN 里常见的玫红 / 粉色（如 #ff2d55 ≈ 349°） */
    [290, 'purple', '紫色'], [360, 'pink', '粉色'], [361, 'red', '红色']
  ];
  var NAMED = {
    red: '#ff3b30', 红色: '#ff3b30', orange: '#ff9500', 橙色: '#ff9500',
    yellow: '#ffcc00', 黄色: '#ffcc00', green: '#34c759', 绿色: '#34c759',
    teal: '#00c7be', 青色: '#00c7be', blue: '#007aff', 蓝色: '#007aff',
    purple: '#af52de', 紫色: '#af52de', pink: '#ff2d55', 粉色: '#ff2d55',
    brown: '#a2845e', 棕色: '#a2845e', gray: '#8e8e93', grey: '#8e8e93', 灰色: '#8e8e93',
    black: '#1c1c1e', 黑色: '#1c1c1e', white: '#f2f2f7', 白色: '#f2f2f7'
  };

  function str(x) { return String(x == null ? '' : x); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function two(v) { return ('0' + clamp(+v || 0, 0, 255).toString(16)).slice(-2); }
  function rgbaHex(o) {
    if (!o || o.r == null || o.g == null || o.b == null) return null;
    return '#' + two(o.r) + two(o.g) + two(o.b);
  }

  function parseHex(s) {
    var t = str(s).trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(t)) {
      t = t[0] + t[0] + t[1] + t[1] + t[2] + t[2];
    }
    if (!/^[0-9a-f]{6}$/i.test(t)) return null;
    return '#' + t.toLowerCase();
  }

  function parseRgb(s) {
    var m = /^rgba?\(\s*(\d+)\s*[,\s]+\s*(\d+)\s*[,\s]+\s*(\d+)/i.exec(str(s).trim());
    if (!m) return null;
    function two(v) { return ('0' + clamp(+v, 0, 255).toString(16)).slice(-2); }
    return '#' + two(m[1]) + two(m[2]) + two(m[3]);
  }

  function hueOf(hex) {
    var r = parseInt(hex.slice(1, 3), 16) / 255,
        g = parseInt(hex.slice(3, 5), 16) / 255,
        b = parseInt(hex.slice(5, 7), 16) / 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    if (d < 0.06) return null;                  /* 近灰 */
    var h = mx === r ? ((g - b) / d + 6) % 6
      : (mx === g ? (b - r) / d + 2 : (r - g) / d + 4);
    return h * 60;
  }

  function keyOf(hex) {
    var h = hueOf(hex), i;
    if (h === null) {
      var lum = (parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16)
        + parseInt(hex.slice(5, 7), 16)) / 3;
      return lum < 60 ? 'black' : (lum > 225 ? 'white' : 'gray');
    }
    for (i = 0; i < HUE.length; i++) if (h < HUE[i][0]) return HUE[i][1];
    return 'red';
  }

  function labelOf(key) {
    var map = {
      red: '红色', orange: '橙色', yellow: '黄色', green: '绿色',
      teal: '青色', blue: '蓝色', purple: '紫色', pink: '粉色',
      brown: '棕色', gray: '灰色', white: '白色', black: '黑色'
    };
    return map[key] || '已着色';
  }

  function fromHex(hex, source, index, meta) {
    if (!hex) return null;
    var key = meta ? meta[0] : keyOf(hex);
    return { hex: hex, key: key, label: meta ? meta[1] : labelOf(key),
             index: index == null ? null : index, source: source || 'hex' };
  }

  function loadOverride() {
    if (indexOverride) return indexOverride;
    indexOverride = {};
    try {
      var ls = global.localStorage;
      if (ls) {
        var o = JSON.parse(ls.getItem(INDEX_OVERRIDE_KEY) || '{}');
        if (o && typeof o === 'object') indexOverride = o;
      }
    } catch (e) { /* 存储不可用时只用内置色板 */ }
    return indexOverride;
  }

  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  /** colorIndex → 归一颜色。-1 / null 是 MN 的「未着色」，绝不编造颜色。 */
  function fromIndex(v) {
    var ov = loadOverride(), k = str(v).trim();
    if (k === '' || k === '-1' || k === 'null' || k === 'undefined') return null;
    var raw = hasOwn(ov, k) ? ov[k]
      : (hasOwn(INDEX_PALETTE, k) ? INDEX_PALETTE[k] : null);
    if (!raw) return null;
    if (typeof raw === 'object' && raw.hex) raw = raw.hex;
    var parsed = parseHex(raw) || parseRgb(raw) || NAMED[str(raw).toLowerCase()];
    if (!parsed) return null;
    var idx = isFinite(+k) ? +k : null;
    /* 宿主覆盖色板时不再套内置语义，避免把用户自定义色说成别的颜色 */
    var meta = (idx != null && !hasOwn(ov, k) && hasOwn(INDEX_META, idx))
      ? INDEX_META[idx] : null;
    return fromHex(parsed, 'index', idx, meta);
  }

  /** colorNumber(1..16) 比 colorIndex(0..15) 大 1；null / 0 视为未着色。 */
  function fromNumber(v) {
    var n = Number(v);
    if (!isFinite(n) || n < 1) return null;
    return fromIndex(n - 1);
  }

  function fromValue(v, field) {
    if (v == null || v === '') return null;
    if (typeof v === 'object') {
      /* note-palette 的 displayColor / baseColor：{ hex, rgba:{r,g,b,a} } */
      var h = parseHex(v.hex) || parseRgb(v.hex) || rgbaHex(v.rgba) ||
        parseHex(v.color) || parseRgb(v.color);
      return h ? fromHex(h, field || 'hex') : null;
    }
    var s = str(v).trim().toLowerCase();
    if (NAMED[s]) return fromHex(NAMED[s], field || 'name');
    var hex = parseHex(s) || parseRgb(s);
    if (hex) return fromHex(hex, field || 'hex');
    /* 纯数字字符串按索引处理（MN 有时把 colorIndex 序列化成字符串） */
    if (/^\d+$/.test(s)) return fromIndex(s);
    return null;
  }

  function sources(obj) {
    var out = [obj], i, keys = ['metadata', 'raw', 'node', 'style', 'card',
      'displayColor', 'baseColor'];
    for (i = 0; i < keys.length; i++) {
      if (obj[keys[i]] && typeof obj[keys[i]] === 'object') out.push(obj[keys[i]]);
    }
    return out;
  }

  /* fillIndex 是「是否填充」的开关（0/1/2/-1），不是颜色；colorNumber 与
     colorIndex 差 1，必须单独换算。两者都不能落进「任意颜色字段」兜底，
     否则 colorIndex=-1（未着色）会被 fillIndex=1 误判成浅绿。 */
  function isNonColorKey(k) {
    var s = str(k).toLowerCase();
    return s === 'fillindex' || s === 'fillstyle' || s === 'colornumber' ||
      s === 'colorindex' || s === 'colorstyle' || s === 'colorname';
  }

  /** 从 MN 节点 / 目录项读取原生颜色；读不到返回 null。 */
  function read(obj) {
    if (!obj || typeof obj !== 'object') return null;
    /* 已经是归一结果（例如目录项里存过 cardColor） */
    if (obj.cardColor && typeof obj.cardColor === 'object' && obj.cardColor.hex) {
      return obj.cardColor;
    }
    var srcs = sources(obj), i, j, src, v, got;
    /* ① 先扫真实色值字段（含 displayColor / baseColor 对象） */
    for (i = 0; i < srcs.length; i++) {
      src = srcs[i];
      for (j = 0; j < HEX_FIELDS.length; j++) {
        v = src[HEX_FIELDS[j]];
        if (v == null || v === '') continue;
        got = fromValue(v, HEX_FIELDS[j]);
        if (got) return got;
      }
    }
    /* ② 再扫 colorIndex / 名称字段（metadata 已由 sources 展开） */
    for (i = 0; i < srcs.length; i++) {
      src = srcs[i];
      for (j = 0; j < INDEX_FIELDS.length; j++) {
        v = src[INDEX_FIELDS[j]];
        if (v == null || v === '' || typeof v === 'object') continue;
        if (typeof v === 'number' || /^\d+$/.test(str(v).trim())) {
          got = fromIndex(v);
          if (got) return got;
        } else {
          got = fromValue(v, INDEX_FIELDS[j]);
          if (got) return got;
        }
      }
    }
    /* ③ colorNumber(1..16) 兜底：只在没有 colorIndex 时生效 */
    for (i = 0; i < srcs.length; i++) {
      src = srcs[i];
      for (j = 0; j < NUMBER_FIELDS.length; j++) {
        v = src[NUMBER_FIELDS[j]];
        if (v == null || v === '' || typeof v === 'object') continue;
        got = fromNumber(v);
        if (got) return got;
      }
    }
    /* ④ 兜底：任意其它含 color / fill 的标量字段（MN 版本差异），
       显式排除已处理过的索引字段与 fillIndex 开关 */
    for (i = 0; i < srcs.length; i++) {
      try {
        var ks = Object.keys(srcs[i]);
        for (j = 0; j < ks.length; j++) {
          if (!/colou?r|fill/i.test(ks[j]) || isNonColorKey(ks[j])) continue;
          got = fromValue(srcs[i][ks[j]], ks[j]);
          if (got) return got;
        }
      } catch (e) {}
    }
    return null;
  }

  /** 目录项 / 图谱节点统一入口：兼容只有 colorIndex 的旧目录。 */
  function readItem(it) { return read(it); }

  /** 把色值变成半透明底色（给胶囊节点用），不覆盖描边用的实色。 */
  function tint(hex, alpha) {
    var h = parseHex(hex) || parseRgb(hex);
    if (!h) return 'rgba(255,255,255,.92)';
    var a = isFinite(alpha) ? clamp(alpha, 0, 1) : 0.9;
    return 'rgba(' + parseInt(h.slice(1, 3), 16) + ',' + parseInt(h.slice(3, 5), 16)
      + ',' + parseInt(h.slice(5, 7), 16) + ',' + a + ')';
  }

  /** 色标 HTML：无颜色时返回空串，调用方保持原样式。 */
  function swatch(obj, extraClass) {
    var c = read(obj);
    if (!c) return '';
    return '<span class="mn-card-dot ' + str(extraClass || '') + '" style="background:' + c.hex +
      '" title="MN 原生卡片颜色：' + c.label + '"></span>';
  }

  /** 宿主可覆盖索引色板（只读内存，不写存储）。 */
  function setIndexMap(map) {
    if (!map || typeof map !== 'object') return;
    var ov = loadOverride(), k;
    for (k in map) if (Object.prototype.hasOwnProperty.call(map, k)) ov[k] = map[k];
  }

  global.MNCardColor = {
    version: '0.8.11',
    read: read,
    readItem: readItem,
    fromHex: fromHex,
    fromIndex: fromIndex,
    fromNumber: fromNumber,
    fromValue: fromValue,
    tint: tint,
    swatch: swatch,
    setIndexMap: setIndexMap,
    indexPalette: INDEX_PALETTE,
    indexMeta: INDEX_META
  };
})(typeof window !== 'undefined' ? window
  : (typeof globalThis !== 'undefined' ? globalThis : this));

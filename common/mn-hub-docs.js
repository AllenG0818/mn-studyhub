/* MN Hub Docs v1 · 学习中枢「三插件文档中心」（0.7.12）
 * ---------------------------------------------------------------------------
 * 把刷题 / 背诵助手 / 学习中枢三个插件各自的「教程」与「开发日志」合并重组，
 * 统一迁到学习中枢，作为唯一的离线文档入口；子插件面板只保留一条指向这里的说明。
 *
 * 复用中枢原生教程面板（.tut-mask / TOC / 搜索 / 上一下一章 / Esc）：
 *   window.StudyHub.tutorialChapters 与内部 TUT_CHAPTERS 是同一个数组引用，
 *   splice 原地替换即可让 tutTocHtml / tutRender / 章数上限自动跟随，
 *   不需要改动中枢 800KB 的主脚本，也不重复注入中枢自带的 13 章正文。
 *
 * DOC 由 build.py 从 assets/merged-docs.json 注入（唯一数据源）：
 *   groups[].chapters[].ref 引用中枢原有章节（运行时取 .h，零重复），
 *   其余章节 .h 是从刷题 / 背诵助手教程抽出的真实 HTML；
 *   changelog 是三个插件更新日志合并去重后的倒序表；
 *   protocol 是后续插件接入中枢的协议说明。
 * 运行时不联网、不读其它面板 DOM、不发任何外部请求。
 */
(function (global) {
  'use strict';

  var DOC = __MERGED_DOCS__;
  var VER = '1.0.0';
  var doc = global.document;
  var ORIGINAL = null;      /* 替换前的中枢原生章节，供 ref 复用 */
  var attached = false;

  function str(x) { return String(x == null ? '' : x); }
  function esc(x) {
    return str(x).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function num(x) { x = Number(x); return isFinite(x) ? x : 0; }

  function originals() {
    if (ORIGINAL) return ORIGINAL;
    var h = global.StudyHub;
    ORIGINAL = (h && Array.isArray(h.tutorialChapters))
      ? h.tutorialChapters.slice() : [];
    return ORIGINAL;
  }

  function pluginName(p) {
    return p === 'quiz' ? '刷题' : p === 'vocab' ? '背诵助手' :
      p === 'hub' ? '学习中枢' : '三插件通用';
  }

  /* 把原文里的旧章号抹平：合并后章节统一重新编号 */
  function renumber(html, n) {
    return str(html).replace(/(<span class="tut-num">)\s*\d+\s*(<\/span>)/g, '$1' + n + '$2');
  }

  function chapterHtml(c, n, groupTitle) {
    var body = c.h;
    if (body == null && typeof c.ref === 'number') {
      var src = originals()[c.ref];
      body = src ? src.h : '';
    }
    return '<h2><span class="tut-num">' + n + '</span>' + esc(c.t) + '</h2>' +
      '<p class="tut-lede"><span class="md-badge md-' + esc(c.plugin || 'all') + '">' +
      esc(pluginName(c.plugin)) + '</span> ' + esc(groupTitle) +
      ' · 三插件文档已合并重组，统一在学习中枢查阅</p>' +
      renumber(body, n);
  }

  function changelogHtml() {
    var rows = DOC.changelog || [], out = '', i;
    out += '<table class="md-log"><tr><th>版本</th><th>插件</th><th>变更</th></tr>';
    for (i = 0; i < rows.length; i++) {
      var r = rows[i];
      out += '<tr><td><b>' + esc(r.v) + '</b></td>' +
        '<td><span class="md-badge md-' + esc(r.p) + '">' + esc(pluginName(r.p)) + '</span></td>' +
        '<td>' + str(r.t) + '</td></tr>';
    }
    out += '</table>';
    out += '<div class="tut-tip">本表由三个插件各自的内置日志合并去重而来，按版本倒序；' +
      '标注「无记录」的版本沿用各插件原始文档的说明，不补写推测内容。' +
      '子插件面板内只保留一条指向本中心的说明，不再各自维护教程与日志。</div>';
    return out;
  }

  /* 合并重组后的章节：先「迁移说明」，再按主题分组（不按插件各讲一遍），
     最后「全插件开发日志」与「接入协议」。 */
  function chapters() {
    var out = [], n = 0, i, j;
    var groups = DOC.groups || [];
    n++;
    out.push({
      id: 'md-migrate', n: n, t: '文档中心 · 教程与开发日志已迁到学习中枢',
      h: '<h2><span class="tut-num">' + n + '</span>文档中心 · 教程与开发日志已迁到学习中枢</h2>' +
        '<p class="tut-lede">刷题 / 背诵助手 / 学习中枢三个插件的教程与开发日志已合并重组，' +
        '这里是唯一入口。</p><div class="md-migrate">' + str(DOC.migrate || '') + '</div>'
    });
    for (i = 0; i < groups.length; i++) {
      var g = groups[i], cs = g.chapters || [];
      for (j = 0; j < cs.length; j++) {
        n++;
        var c = cs[j] || {};
        out.push({
          id: c.id || ('md-' + n), n: n,
          t: g.title + ' · ' + str(c.t),
          h: chapterHtml(c, n, g.title)
        });
      }
    }
    n++;
    out.push({
      id: 'merged-changelog', n: n, t: '开发日志 · 全插件合并时间线',
      h: '<h2><span class="tut-num">' + n + '</span>开发日志 · 全插件合并时间线</h2>' +
        '<p class="tut-lede">刷题 / 背诵助手 / 学习中枢的更新日志已合并到本页，按版本倒序；' +
        '没有记录的版本保持「无记录」，不编造。</p>' + changelogHtml()
    });
    n++;
    out.push({
      id: 'merged-protocol', n: n, t: '接入协议 · 后续插件如何接入中枢',
      h: '<h2><span class="tut-num">' + n + '</span>接入协议 · 后续插件如何接入中枢</h2>' +
        '<p class="tut-lede">中枢是星型中继的唯一转发节点，注册表免白名单，' +
        '后续插件一行即可接入；本页同时列出可用的总线动作。</p>' + str(DOC.protocol || '')
    });
    return out;
  }

  var CSS = [
    '.md-badge{display:inline-block;font-size:10px;line-height:1.5;border-radius:6px;',
    'padding:1px 7px;margin-right:6px;background:var(--slot,rgba(118,118,128,.12));',
    'color:var(--muted,#6e6e73);vertical-align:middle;white-space:nowrap}',
    '.md-quiz{background:rgba(0,122,255,.13);color:#007aff}',
    '.md-vocab{background:rgba(94,92,230,.14);color:#5e5ce6}',
    '.md-hub{background:rgba(52,199,89,.15);color:#248a3d}',
    '.md-all{background:rgba(255,149,0,.16);color:#c77700}',
    '.md-log{border-collapse:collapse;width:100%;font-size:12px;margin:10px 0}',
    '.md-log th,.md-log td{border-bottom:1px solid var(--hairline,rgba(60,60,67,.13));',
    'padding:7px 8px;text-align:left;vertical-align:top;line-height:1.55}',
    '.md-log th{color:var(--muted,#6e6e73);font-weight:600;white-space:nowrap}',
    '.md-log td:first-child{white-space:nowrap;color:var(--fg,#1c1c1e)}',
    '.md-log td:nth-child(2){white-space:nowrap}',
    '.md-log code,.md-migrate code{font-size:11px}',
    '.md-migrate{border:1px solid rgba(0,122,255,.28);background:rgba(0,122,255,.07);',
    'border-radius:12px;padding:14px 16px;font-size:13px;line-height:1.8;color:var(--fg,#1c1c1e)}',
    '.md-migrate b{color:#007aff}',
    '.md-migrate ul,.md-migrate ol{padding-left:20px;margin:6px 0}',
    '.md-sec{border-top:1px solid var(--hairline,rgba(60,60,67,.13));margin:16px 0 8px}'
  ].join('');

  function installCss() {
    if (!doc || !doc.head) return;
    if (doc.getElementById('mnhd-css')) return;
    var s = doc.createElement('style');
    s.id = 'mnhd-css';
    s.textContent = CSS;
    doc.head.appendChild(s);
  }

  function decorate(list) {
    try {
      var b = doc.querySelector('.tut-title b');
      if (b) b.textContent = '三插件文档中心 · 教程与开发日志';
      var f = doc.querySelector('.tut-foot-note');
      if (f) f.textContent = list.length + ' 章全文已合并内置 · 无需联网 · Esc 关闭';
      var cnt = doc.getElementById('tut-count');
      if (cnt) cnt.textContent = '第 1 / ' + list.length + ' 章';
      var btn = doc.getElementById('btn-tutorial');
      if (btn) { btn.title = '三插件文档中心：教程 + 开发日志'; btn.setAttribute('aria-label', btn.title); }
    } catch (e) {}
  }

  /* 原地替换中枢教程数组：保持同一个引用，内部 TUT_CHAPTERS 同步生效 */
  function attach() {
    var hub = global.StudyHub;
    if (!hub || !hub.tutorialChapters || !Array.isArray(hub.tutorialChapters)) return false;
    installCss();
    if (attached) { decorate(hub.tutorialChapters); return true; }
    originals();                       /* 先留存中枢 13 章原文，ref 才能复用 */
    var list = chapters();
    var arr = hub.tutorialChapters;
    arr.splice.apply(arr, [0, arr.length].concat(list));
    attached = true;
    decorate(arr);
    return true;
  }

  function open(id) {
    if (!attach()) return false;
    var hub = global.StudyHub, idx = 0, i;
    if (id) {
      for (i = 0; i < hub.tutorialChapters.length; i++) {
        if (hub.tutorialChapters[i].id === id) { idx = i; break; }
      }
    }
    try { hub.tutorialOpen(idx); } catch (e) { return false; }
    return true;
  }

  global.MNHubDocs = {
    version: VER,
    open: open,
    attach: attach,
    chapters: chapters,
    indexOf: function (id) {
      var hub = global.StudyHub, a = hub && hub.tutorialChapters || [];
      for (var i = 0; i < a.length; i++) if (a[i].id === id) return i;
      return -1;
    },
    stats: function () {
      return { chapters: chapters().length, changelog: (DOC.changelog || []).length,
        groups: (DOC.groups || []).length, originals: originals().length,
        version: VER, injected: DOC.stats || {} };
    }
  };

  /* 主脚本内联同步执行，DOM 就绪与延迟两路各试一次，保证替换成功 */
  function boot() { try { attach(); } catch (e) {} }
  if (doc && doc.readyState === 'loading') {
    try { doc.addEventListener('DOMContentLoaded', boot); } catch (e) { boot(); }
  } else boot();
  try { global.setTimeout(boot, 800); } catch (e) {}
  try { global.setTimeout(boot, 3000); } catch (e) {}
})(typeof window !== 'undefined' ? window : this);

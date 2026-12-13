/* MN Rich Core v1 · 纯函数富文本内核（ES5 / 零依赖 / 不发任何网络请求）
 * ---------------------------------------------------------------------------
 * MarginNote 的 texts[].text 实测是「Markdown + 原始 HTML 混排」：
 *   - 划重点：文本选区里的 **重点片段** / __片段__ / ==片段==，整段标 excerpt:true
 *   - 挖空：{{答案}}
 *   - 富文本：## 标题、- 列表、<table style="...">…</table>、<b>/<u>/<mark>
 * 旧插件用 esc() 一律当纯文本输出，于是截图里出现裸 <table> 与裸 **重点**。
 *
 * 本文件提供：
 *   plain()       → 把混排内容洗成可读纯文本（供题干解析 / 目录标签 / 搜索用）
 *   render()      → 安全渲染成 HTML（白名单标签 + 白名单 CSS 属性，剥脚本/事件/外链）
 *   renderOr()    → 有富文本标记才渲染，否则交回原来的 esc() 结果
 *   extract()     → 抽出划重点 / 挖空片段，作为背诵对象
 *   cardHtml()    → 从 batch-get 原始卡片组装题干 / 答案的富文本
 *   priority()    → 划重点优先、错题关联加权的排程分
 *   srs()         → 三档自评的复习间隔
 *
 * 只挂在 window.MNRich 上，不触碰 DOM、不读 localStorage，可在 Node VM 里直接测。
 */
(function (global) {
  'use strict';

  var ALLOW = {
    p: 1, div: 1, span: 1, br: 1, b: 1, strong: 1, i: 1, em: 1, u: 1,
    mark: 1, s: 1, del: 1, sub: 1, sup: 1, small: 1, hr: 1,
    ul: 1, ol: 1, li: 1, dl: 1, dt: 1, dd: 1,
    table: 1, caption: 1, thead: 1, tbody: 1, tfoot: 1, tr: 1, th: 1, td: 1,
    h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1,
    blockquote: 1, pre: 1, code: 1, section: 1, article: 1, figure: 1, figcaption: 1,
    a: 1, img: 1
  };
  var VOID = { br: 1, hr: 1, img: 1 };
  var CSS_OK = {
    'color': 1, 'background': 1, 'background-color': 1, 'border': 1,
    'border-collapse': 1, 'border-color': 1, 'border-width': 1, 'border-style': 1,
    'border-top': 1, 'border-bottom': 1, 'border-left': 1, 'border-right': 1,
    'padding': 1, 'margin': 1, 'text-align': 1, 'vertical-align': 1,
    'font-size': 1, 'font-weight': 1, 'font-style': 1, 'font-family': 1,
    'line-height': 1, 'width': 1, 'height': 1, 'max-width': 1, 'min-width': 1,
    'white-space': 1, 'text-decoration': 1, 'display': 1, 'list-style': 1
  };

  function str(x) { return String(x == null ? '' : x); }

  function esc(s) {
    return str(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function decode(s) {
    return str(s)
      .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&apos;/gi, "'")
      .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(Number(n)); })
      .replace(/&amp;/gi, '&');
  }

  /* 混排 → 纯文本。保留文字本身，去掉标记与标签，表格单元格用空格隔开。 */
  function plain(raw) {
    var s = str(raw).replace(/\r\n?/g, '\n');
    s = s.replace(/<!--[\s\S]*?-->/g, '');
    s = s.replace(/<\s*(script|style|iframe|object|embed|svg|math)\b[\s\S]*?<\/\s*\1\s*>/gi, '');
    s = s.replace(/<\s*br\s*\/?\s*>/gi, '\n');
    s = s.replace(/<\s*\/\s*(p|div|li|tr|h[1-6]|table|ul|ol|dl|blockquote|pre)\s*>/gi, '\n');
    s = s.replace(/<\s*\/\s*(td|th|dt|dd)\s*>/gi, '  ');
    s = s.replace(/<[^>]*>/g, '');
    s = decode(s);
    s = s.replace(/\{\{([^}]*)\}\}/g, '$1');
    s = s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1')
      .replace(/==([^=]+)==/g, '$1');
    s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '').replace(/^\s*\d+[.)]\s+/gm, '')
      .replace(/^\s*>\s?/gm, '');
    s = s.replace(/`([^`]*)`/g, '$1');
    s = s.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n');
    return s.trim();
  }

  /* 只保留白名单属性：style 逐条过滤 CSS 属性，剥掉所有 on* / javascript: / 外链图片 */
  function safeAttrs(tag, attrs) {
    var out = '', srcOk = false;
    var re = /([a-zA-Z_:][-a-zA-Z0-9_:]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    var m;
    while ((m = re.exec(attrs))) {
      var k = m[1].toLowerCase(), v = str(m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]));
      if (/^on/i.test(k) || k === 'id' || k === 'name' || k === 'srcdoc' || k === 'formaction') continue;
      if (k === 'style') {
        var css = [], cr = /([a-z-]+)\s*:\s*([^;]+)/gi, c, n = 0;
        while ((c = cr.exec(v))) {
          var prop = c[1].toLowerCase(), val = c[2].trim();
          if (!CSS_OK[prop] || n >= 24) continue;
          if (/url\s*\(|expression|behavior|@import|[<>]|\\/i.test(val)) continue;
          css.push(prop + ':' + val.replace(/"/g, ''));
          n++;
        }
        if (css.length) out += ' style="' + esc(css.join(';')) + '"';
        continue;
      }
      if (k === 'colspan' || k === 'rowspan' || k === 'border' || k === 'cellpadding' || k === 'cellspacing') {
        if (/^\d{1,3}$/.test(v)) out += ' ' + k + '="' + v + '"';
        continue;
      }
      if (k === 'align' || k === 'valign') {
        if (/^(left|right|center|top|middle|bottom|justify)$/i.test(v)) out += ' ' + k + '="' + v.toLowerCase() + '"';
        continue;
      }
      if (k === 'width' || k === 'height') {
        if (/^\d{1,4}(px|%)?$/.test(v)) out += ' ' + k + '="' + v + '"';
        continue;
      }
      if (k === 'title') { out += ' title="' + esc(decode(v)) + '"'; continue; }
      if (k === 'src') {
        if (/^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(v) && v.length < 400000) {
          out += ' src="' + v + '" alt=""'; srcOk = true;
        }
        continue;
      }
      if (k === 'href') {
        if (/^(https?:\/\/|mailto:)/i.test(v) && !/[\x00-\x1f]/.test(v)) {
          out += ' href="' + esc(v) + '" target="_blank" rel="noopener noreferrer"';
        }
        continue;
      }
    }
    return { html: out, srcOk: srcOk };
  }

  /* 白名单标签序列化：文本段一律重新转义，未知标签连标签一起丢掉但保留内部文字 */
  function sanitize(raw) {
    var s = str(raw), out = [], last = 0, m;
    var TAG = /<!--[\s\S]*?-->|<\s*(\/)?\s*([a-zA-Z][a-zA-Z0-9]*)([^>]*?)>/g;
    while ((m = TAG.exec(s))) {
      out.push(esc(decode(s.slice(last, m.index))));
      last = TAG.lastIndex;
      var slash = m[1], tag = m[2].toLowerCase(), attrs = m[3] || '';
      if (!ALLOW[tag]) continue;
      if (slash) { if (!VOID[tag]) out.push('</' + tag + '>'); continue; }
      var a = safeAttrs(tag, attrs);
      if (tag === 'img' && !a.srcOk) continue;
      out.push('<' + tag + a.html + (VOID[tag] ? '/>' : '>'));
    }
    out.push(esc(decode(s.slice(last))));
    return out.join('');
  }

  /* Markdown 行内：**重点** 渲染成高亮标记，{{答案}} 渲染成可点击挖空 */
  function inlineMd(s) {
    var t = esc(decode(str(s))), codes = [];
    t = t.replace(/`([^`]+)`/g, function (_, c) {
      codes.push('<code>' + c + '</code>');
      return '\u0001' + (codes.length - 1) + '\u0001';
    });
    t = t.replace(/\*\*([^*]+)\*\*/g, '<mark class="mn-key">$1</mark>');
    t = t.replace(/__([^_]+)__/g, '<mark class="mn-key">$1</mark>');
    t = t.replace(/==([^=]+)==/g, '<mark class="mn-key">$1</mark>');
    t = t.replace(/\{\{([^}]+)\}\}/g, function (_, a) {
      return '<span class="mn-cloze" data-mnr-cloze="' + esc(a) + '">' + a + '</span>';
    });
    t = t.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    t = t.replace(/\u0001(\d+)\u0001/g, function (_, i) { return codes[Number(i)] || ''; });
    return t;
  }

  function hasRich(s) {
    var t = str(s);
    return /\*\*|__|==|\{\{|<\/?[a-zA-Z][^>]*>|^\s*#{1,6}\s|^\s*[-*+]\s|^\s*\d+[.)]\s|^\s*>\s/m.test(t);
  }

  /* Markdown 块：标题 / 列表 / 引用 / 分隔线 / 代码块 / 段落 */
  function mdToHtml(raw) {
    var lines = str(raw).replace(/\r\n?/g, '\n').split('\n');
    var out = [], para = [], list = null, code = [], inCode = false, i, l, m;
    function flushPara() {
      if (!para.length) return;
      out.push('<p>' + para.join('<br>') + '</p>');
      para = [];
    }
    function closeList() { if (list) { out.push('</' + list + '>'); list = null; } }
    for (i = 0; i < lines.length; i++) {
      l = lines[i];
      if (/^\s*```/.test(l)) {
        if (inCode) { out.push('<pre><code>' + code.join('\n') + '</code></pre>'); code = []; inCode = false; }
        else { flushPara(); closeList(); inCode = true; }
        continue;
      }
      if (inCode) { code.push(esc(l)); continue; }
      if (/^\s*$/.test(l)) { flushPara(); closeList(); continue; }
      if ((m = l.match(/^\s*(#{1,6})\s+(.*)$/))) {
        flushPara(); closeList();
        var n = m[1].length;
        out.push('<h' + n + '>' + inlineMd(m[2]) + '</h' + n + '>');
        continue;
      }
      if (/^\s*([-*_])\s*\1\s*\1\s*$/.test(l)) { flushPara(); closeList(); out.push('<hr>'); continue; }
      if ((m = l.match(/^\s*(\d+)[.)]\s+(.*)$/))) {
        flushPara();
        if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
        out.push('<li>' + inlineMd(m[2]) + '</li>');
        continue;
      }
      if ((m = l.match(/^\s*[-*+]\s+(.*)$/))) {
        flushPara();
        if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
        out.push('<li>' + inlineMd(m[1]) + '</li>');
        continue;
      }
      if ((m = l.match(/^\s*>\s?(.*)$/))) {
        flushPara(); closeList();
        out.push('<blockquote>' + inlineMd(m[1]) + '</blockquote>');
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(l)) {          /* GFM 表格：只做最小支持 */
        flushPara(); closeList();
        var cells = l.trim().replace(/^\||\|$/g, '').split('|'), row = '';
        for (var c = 0; c < cells.length; c++) row += '<td>' + inlineMd(cells[c].trim()) + '</td>';
        out.push('<table><tbody><tr>' + row + '</tr></tbody></table>');
        continue;
      }
      closeList();
      para.push(inlineMd(l));
    }
    if (inCode && code.length) out.push('<pre><code>' + code.join('\n') + '</code></pre>');
    flushPara(); closeList();
    return out.join('');
  }

  function tagDepth(line) {
    var d = 0, m, re = /<\s*(\/)?\s*([a-zA-Z][a-zA-Z0-9]*)([^>]*?)>/g;
    while ((m = re.exec(line))) {
      var t = m[2].toLowerCase();
      if (VOID[t] || /\/\s*$/.test(m[3] || '')) continue;
      d += m[1] ? -1 : 1;
    }
    return d;
  }

  /* 混排渲染：按行把 HTML 块与 Markdown 块拆开分别处理 */
  function render(raw) {
    var s = str(raw).replace(/\r\n?/g, '\n');
    if (!/<[a-zA-Z][^>]*>/.test(s)) return '<div class="mnr-rich">' + mdToHtml(s) + '</div>';
    var lines = s.split('\n'), out = [], hb = [], mb = [], depth = 0;
    function flushMd() { if (mb.length) { out.push(mdToHtml(mb.join('\n'))); mb = []; } }
    function flushHtml() { if (hb.length) { out.push(sanitize(hb.join('\n'))); hb = []; } }
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (/^<\/?[a-zA-Z]/.test(t) || depth > 0) {
        flushMd();
        hb.push(lines[i]);
        depth += tagDepth(lines[i]);
        if (depth <= 0) { flushHtml(); depth = 0; }
      } else {
        flushHtml();
        mb.push(lines[i]);
      }
    }
    flushMd(); flushHtml();
    return '<div class="mnr-rich">' + out.join('') + '</div>';
  }

  function renderOr(raw, fallback) {
    return hasRich(raw) ? render(raw) : fallback;
  }
  /* 供发布包里替换原来的 esc(内容)：无标记时与 esc 完全一致 */
  function richText(raw) { return renderOr(raw, esc(raw)); }

  /* 抽出划重点 / 挖空：这些就是「重点背诵对象」 */
  function extract(raw) {
    var s = str(raw), out = [], seen = {}, m;
    function add(t, kind) {
      var v = plain(t).replace(/\s+/g, ' ').trim();
      if (!v || v.length > 300 || seen[v]) return;
      seen[v] = 1;
      out.push({ text: v, kind: kind });
    }
    var re = /\*\*([^*\n]{1,200})\*\*|__([^_\n]{1,200})__|==([^=\n]{1,200})==|\{\{([^}\n]{1,200})\}\}/g;
    while ((m = re.exec(s))) {
      add(m[1] || m[2] || m[3] || m[4], m[4] ? 'cloze' : 'mark');
    }
    var re2 = /<(?:mark|u)(?:\s[^>]*)?>([\s\S]*?)<\/(?:mark|u)>/gi;
    while ((m = re2.exec(s))) add(m[1], 'tag');
    return out;
  }

  /* 挖空提示：把重点片段在上下文里替换成 【____】，用于背诵时先自己回忆 */
  function maskSentence(raw, phrase) {
    var p = plain(raw).replace(/\s+/g, ' ');
    var q = plain(phrase).replace(/\s+/g, ' ').trim();
    if (!q) return p.slice(0, 160);
    var at = p.indexOf(q);
    if (at < 0) return q;
    var a = Math.max(0, at - 70), b = Math.min(p.length, at + q.length + 70);
    return (a ? '…' : '') + p.slice(a, at) + '【____】' + p.slice(at + q.length, b) + (b < p.length ? '…' : '');
  }

  /* 从 batch-get 原始卡片取题干 / 答案的富文本（不走被清洗过的 stemOf/answerOf） */
  function cardHtml(card, which) {
    if (!card) return '';
    var raw = card.raw || card, parts = [], seen = {};
    function push(x) {
      var v = str(x);
      if (!v.trim() || seen[v]) return;
      seen[v] = 1; parts.push(v.slice(0, 12000));
    }
    if (which !== 'answer') {
      push(raw.title);
      var tx = raw.texts || [];
      for (var i = 0; i < tx.length; i++) push(tx[i] && tx[i].text);
    } else {
      var S = global.S;
      var kids = card.children || [];
      for (var j = 0; j < kids.length; j++) {
        var k = S && S.cards && S.cards[kids[j]];
        if (!k) continue;
        var kr = k.raw || k;
        push(kr.title);
        var kt = kr.texts || [];
        for (var t = 0; t < kt.length; t++) push(kt[t] && kt[t].text);
      }
      var cs = raw.comments || [];
      for (var c = 0; c < cs.length; c++) push(cs[c] && cs[c].text);
    }
    var joined = parts.join('\n\n');
    if (!joined.trim() || !hasRich(joined)) return '';
    return render(joined);
  }

  /* 排程分：划重点 > 手写圈注 > 错题关联 > 普通知识点；掌握度高 / 已背会降级 */
  function priority(item, opt) {
    opt = opt || {};
    var s = 0;
    if (item.type === 'highlight') s += 120;
    else if (item.type === 'ink') s += 95;
    else s += 30;
    if (item.kind === 'cloze') s += 20;
    if (item.linkedWrong) s += Math.min(80, 12 * item.linkedWrong + 3 * (item.wrongTotal || 0));
    if (item.wrongTotal) s += Math.min(40, 2 * item.wrongTotal);
    if (item.marks) s += Math.min(30, 6 * item.marks);
    if (item.source === 'document') s += 10;
    if (item.pin) s += 200;
    if (opt.priorityHighlight !== false && item.type !== 'highlight') s -= 40;
    if (opt.priorityWrong && !item.linkedWrong) s -= 25;
    var m = item._srs;
    if (m) {
      if (m.due && m.due <= (opt.now || Date.now())) s += 60;
      if (m.reps >= 3) s -= Math.min(60, m.reps * 8);
      if (m.lapses >= 2) s += 25;
    }
    return s;
  }

  /* 三档自评 → 复习排程（简单 Leitner/SM-2 混合，纯本地） */
  function srs(prev, grade, now) {
    now = now || Date.now();
    var p = prev || { reps: 0, lapses: 0, due: 0, ease: 2.5, at: 0 };
    var o = { reps: Number(p.reps) || 0, lapses: Number(p.lapses) || 0, ease: Number(p.ease) || 2.5, due: 0, at: now, lastGrade: grade };
    if (grade === 'again') {
      o.reps = 0; o.lapses += 1; o.ease = Math.max(1.3, o.ease - 0.2);
      o.due = now + 10 * 60 * 1000;
    } else if (grade === 'hard') {
      o.reps += 1; o.due = now + (o.reps <= 1 ? 12 : 24) * 60 * 60 * 1000;
    } else {
      o.reps += 1;
      var days = o.reps <= 1 ? 1 : o.reps === 2 ? 3 : Math.min(30, Math.round(7 * Math.pow(1.6, o.reps - 3)));
      o.due = now + days * 24 * 60 * 60 * 1000;
    }
    return o;
  }

  /* ============================================================ v2 划重点
   * 真机实测：重点除了 **片段**，还有 <b>/<strong>（常带 ★★★ 前缀）、<mark>/<u>、==片段==、
   * {{挖空}}。旧 extract() 只认前几种，且 maskSentence() 只挖一个空，于是：
   *   - 一屏里其余重点直接泄题；
   *   - 原生文档摘录里没有标记的整句被当成重点（1397 条里大量空串 / 整句噪声）。
   * 下面这组函数是 additive 的，旧 API 行为保持不变。
   * ---------------------------------------------------------------------- */
  var STOP = /^(?:的|了|是|在|和|与|等|中|为|以|对|及|或|有|可|能|将|把|被|从|到|由|这|那|其|之|而|且|并|也|都|就|又|还|很|更|最|一|二|三|四|五|a|an|the|of|to|in|on|and|or|is|are|be)$/i;

  function cleanPhrase(v) {
    return plain(String(v == null ? '' : v))
      .replace(/[★☆]{1,6}/g, '').replace(/\s+/g, ' ').trim();
  }
  function goodPhrase(v) {
    if (!v || v.length < 2 || v.length > 120) return false;
    if (!/[\u4e00-\u9fa5A-Za-z0-9]/.test(v)) return false;
    if (STOP.test(v)) return false;
    if (/^[\d\s.,;:!?，。；：！？、·\-—]+$/.test(v)) return false;
    return true;
  }
  /** 是否有「明确」的重点标记；用于过滤原生文档摘录里的整句噪声。 */
  function hasHighlight(raw) {
    var t = String(raw == null ? '' : raw);
    return /\*\*[^*\n]+\*\*|__[^_\n]+__|==[^=\n]+==|\{\{[^}\n]+\}\}/.test(t) ||
      /<(?:mark|u|b|strong)(?:\s[^>]*)?>[\s\S]*?<\/(?:mark|u|b|strong)>/i.test(t) ||
      /★{2,4}/.test(t);
  }
  /** 抽出去重后的重点片段（不含位置）。 */
  function highlightCandidates(raw) {
    var s = String(raw == null ? '' : raw), out = [], seen = {}, m;
    function add(v, kind) {
      var q = cleanPhrase(v);
      if (!goodPhrase(q) || seen[q]) return;
      seen[q] = 1;
      out.push({ text: q, kind: kind });
    }
    var re = /\*\*([^*\n]{1,200})\*\*|__([^_\n]{1,200})__|==([^=\n]{1,200})==|\{\{([^}\n]{1,200})\}\}/g;
    while ((m = re.exec(s))) add(m[1] || m[2] || m[3] || m[4], m[4] ? 'cloze' : 'mark');
    var re2 = /<(?:mark|u|b|strong)(?:\s[^>]*)?>([\s\S]*?)<\/(?:mark|u|b|strong)>/gi;
    while ((m = re2.exec(s))) add(m[1], 'tag');
    var re3 = /★{2,4}\s*(?:<[^>]+>\s*)?([^\s<，。；、：！？]{2,60})/g;
    while ((m = re3.exec(s))) add(m[1], 'star');
    return out;
  }
  function spansOf(text, cands) {
    var spans = [], i, j, q, at, k;
    for (i = 0; i < cands.length; i++) {
      q = cands[i].text; at = 0;
      while ((k = text.indexOf(q, at)) >= 0) {
        spans.push({ start: k, end: k + q.length, text: q, kind: cands[i].kind });
        at = k + q.length;
        if (spans.length > 80) break;
      }
    }
    spans.sort(function (a, b) { return a.start - b.start || b.end - a.end; });
    var out = [], last = -1;
    for (j = 0; j < spans.length; j++) {
      if (spans[j].start < last) continue;      /* 重叠片段只保留最早/最长的一个 */
      out.push(spans[j]); last = spans[j].end;
    }
    return out;
  }
  /** 多空填空：把原文里所有重点一次挖掉，返回带空文本 / 可揭开的 HTML / 答案表。 */
  function cloze(raw, opt) {
    opt = opt || {};
    var maxLen = Number(opt.maxLen) || 560;
    var limit = Number(opt.limit) || 8;
    var p = plain(raw).replace(/\s+/g, ' ').trim();
    if (!p) return { text: '', blanks: [], spans: [], html: '', count: 0, full: '' };
    var spans = spansOf(p, highlightCandidates(raw));
    if (!spans.length) return { text: p.slice(0, maxLen), blanks: [], spans: [], html: '', count: 0, full: p };
    var first = spans[0].start;
    var lo = Math.max(0, first - 140), hi = Math.min(p.length, lo + maxLen);
    if (hi - lo > maxLen) hi = lo + maxLen;
    var chosen = [], c;
    for (c = 0; c < spans.length; c++) {
      if (spans[c].start >= lo && spans[c].end <= hi) chosen.push(spans[c]);
      if (chosen.length >= limit) break;
    }
    if (!chosen.length) chosen = [spans[0]];
    /* MN 的选区常把词尾落在粘着字上（「以**防御反应为**主」），补 1 个汉字成完整词组；
       只在紧邻后是汉字、且不会吃掉下一个空时才补，避免越界猜测。 */
    for (var e = 0; e < chosen.length; e++) {
      var sp = chosen[e], tail = sp.text.charAt(sp.text.length - 1), nx = p.charAt(sp.end);
      var nextStart = e + 1 < chosen.length ? chosen[e + 1].start : p.length;
      if (/[为的与及或是中]/.test(tail) && /[\u4e00-\u9fa5]/.test(nx) && sp.end + 1 <= nextStart) {
        chosen[e] = { start: sp.start, end: sp.end + 1, text: sp.text + nx, kind: sp.kind };
      }
    }
    var text = '', html = '', cursor = lo, blanks = [];
    for (c = 0; c < chosen.length; c++) {
      var s = chosen[c];
      text += p.slice(cursor, s.start) + '【____】';
      html += esc(p.slice(cursor, s.start)) +
        '<span class="mnr-blank" data-mnr-blank="' + esc(s.text) + '">【____】</span>';
      blanks.push(s.text);
      cursor = s.end;
    }
    text += p.slice(cursor, hi);
    html += esc(p.slice(cursor, hi));
    if (lo > 0) { text = '…' + text; html = '…' + html; }
    if (hi < p.length) { text += '…'; html += '…'; }
    return { text: text, blanks: blanks, spans: chosen, html: html, count: blanks.length, full: p };
  }
  /** 从 Markdown / HTML 里取标题，给背诵卡片用。 */
  function titleOf(raw, fallback) {
    var s = String(raw == null ? '' : raw), m = s.match(/^\s*#{1,6}\s+(.+)$/m), t;
    if (m) { t = cleanPhrase(m[1]); if (t) return t.slice(0, 80); }
    m = s.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i);
    if (m) { t = cleanPhrase(m[1]); if (t) return t.slice(0, 80); }
    t = cleanPhrase(String(fallback == null ? '' : fallback));
    return t.slice(0, 80);
  }

  /* ------------------------------------------------------------------ *
   * 习题识别（0.7.9）：脑图里「习题集 / 题库」节点不是知识点。
   * 真机样例：生理病理2000题【炎症习题】、病理解剖学【炎症习题】、
   *           病理学学习指导与习题集【炎症习题】。
   * 规则只做分类、不改动任何 MN 数据；三处消费方（刷题 / 增强层 / 分区）
   * 共用这一份，避免各写一套正则导致漂移。
   * 0.7.10 真机纠错：题卡 #practice/question 与答案卡 #practice/answer 是
   * 父子树（答案卡挂在题卡下），答案卡标签只能用于「归习题分支」，不能判题目。
   * ------------------------------------------------------------------ */
  var EX_TITLE = /【[^】]*(?:习题|题库|试题|真题|题集|练习题)[^】]*】|\d{3,4}\s*题(?:集|库)?|习题集|题库|试题集|真题集|模拟题集|学习指导与习题集/;
  /* 「题目」信号：只有 question / exercise 标签说明这张卡是题。
     0.7.10 真机复现：#practice/answer 是答案子卡的标签，绝不能拿它判题目，
     否则 543 张答案卡会被当成题，报出「题目没有对应答案卡」并挤进刷题序列。 */
  var EX_TAG = /^#practice\/(?:exercise|question)(?:\/|$)/;
  /* 「习题分支」信号：答案卡不是题，但仍属于题库分支、不进知识点目录。 */
  var EX_BRANCH_TAG = /^#practice\/(?:exercise|question|answer)(?:\/|$)/;
  var EX_ANSWER_TAG = /^#practice\/answer(?:\/|$)/;
  var OPT_LINE = /(?:^|\n)\s*([A-H])\s*[）).、．:：]\s*[^\n]{1,160}/g;

  function cardTags(card) {
    var out = [], hs = (card && card.hashtags) || [],
        hp = (card && card.hashtagPaths) || [], i, t;
    for (i = 0; i < hs.length; i++) {
      t = hs[i];
      out.push(str(t && typeof t === 'object' ? (t.hashtag || '') : t));
    }
    for (i = 0; i < hp.length; i++) {
      t = hp[i];
      if (t && typeof t === 'object') out.push(str(t.hashtag || ('#' + str(t.path || ''))));
      else out.push(str(t));
    }
    return out;
  }
  /** 这张卡是不是答案卡（只认标签，不猜正文）。 */
  function isAnswerTag(card) {
    var tags = cardTags(card), i;
    for (i = 0; i < tags.length; i++) if (EX_ANSWER_TAG.test(tags[i])) return true;
    return false;
  }
  function hasBranchTag(card) {
    var tags = cardTags(card), i;
    for (i = 0; i < tags.length; i++) if (EX_BRANCH_TAG.test(tags[i])) return true;
    return false;
  }

  /** 标题是否是「习题来源」节点（书名 / 题集 / 【XX习题】）。 */
  function isExerciseTitle(title) {
    var t = str(title).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) return false;
    if (EX_TITLE.test(t)) return true;
    return /(?:习题|题库|试题|真题|题集)(?:集|库|册|卷)?$/.test(t);
  }

  /** 卡片正文是否是题目（连续选项 / 题号＋答案）。判断题要求更严，避免误伤知识点卡。 */
  function isExerciseCard(card) {
    if (!card) return false;
    var tags = cardTags(card), i;
    /* 答案卡标签是明确的反证：哪怕正文里抄了题干与选项，也不是一道题 */
    if (isAnswerTag(card)) return false;
    for (i = 0; i < tags.length; i++) if (EX_TAG.test(tags[i])) return true;
    var parts = [], ts = card.texts || [];
    for (i = 0; i < ts.length; i++) if (ts[i] && ts[i].text) parts.push(str(ts[i].text));
    var body = parts.join('\n') || str(card.preview || '');
    if (!body) return false;
    var keys = [], m;
    OPT_LINE.lastIndex = 0;
    while ((m = OPT_LINE.exec(body)) !== null) keys.push(m[1].toUpperCase());
    /* 至少 3 个 A→B→C 连续选项才算选择题 */
    var run = 1, best = keys.length ? 1 : 0;
    for (i = 1; i < keys.length; i++) {
      run = (keys[i].charCodeAt(0) === keys[i - 1].charCodeAt(0) + 1) ? run + 1 : 1;
      if (run > best) best = run;
    }
    if (best >= 3) return true;
    if (/^\s*\d{1,4}\s*[、.．]/.test(str(card.title || '')) &&
        /(?:参考|正确|标准)?答案\s*[:：]/.test(body)) return true;
    return false;
  }

  /**
   * 从脑图树算出「习题分支」：来源节点 + 它的全部后代都不再是知识点。
   * nodes 可为数组（tree）或 id→node 对象；返回 { ids, sources, branches, count }。
   */
  function exerciseMap(nodes) {
    var list = [], byId = {}, i, id;
    if (nodes && Array.isArray(nodes)) {
      for (i = 0; i < nodes.length; i++) if (nodes[i] && nodes[i].noteid) list.push(nodes[i]);
    } else if (nodes && typeof nodes === 'object') {
      for (id in nodes) if (Object.prototype.hasOwnProperty.call(nodes, id)) {
        var nn = nodes[id] || {};
        list.push({ noteid: id, parent: nn.parent, title: nn.title || nn.preview,
                    texts: nn.texts, hashtags: nn.hashtags, hashtagPaths: nn.hashtagPaths });
      }
    }
    for (i = 0; i < list.length; i++) byId[str(list[i].noteid)] = list[i];
    var sources = {}, branches = {}, srcList = [];
    for (i = 0; i < list.length; i++) {
      var n = list[i], nid = str(n.noteid);
      if (isExerciseTitle(str(n.title || n.preview || ''))) {
        /* 习题集 / 题库节点才算「来源」，题卡只是它下面的题目 */
        sources[nid] = 1;
        srcList.push({ noteid: nid, title: str(n.title || n.preview || '').slice(0, 120),
                       parent: str(n.parent || '') });
        branches[nid] = 1;
      } else if (isExerciseCard(n) || hasBranchTag(n)) {
        /* 题卡与答案卡都归习题分支，不进知识点目录；但答案卡不是题 */
        branches[nid] = 1;
      }
    }
    /* 传播：父在习题分支里 ⇒ 子也在（BFS，带 guard 防环） */
    var changed = true, guard = 0;
    while (changed && guard++ < 40) {
      changed = false;
      for (i = 0; i < list.length; i++) {
        var p = str(list[i].parent || ''), cid = str(list[i].noteid);
        if (p && branches[p] && !branches[cid]) { branches[cid] = 1; changed = true; }
      }
    }
    return { ids: sources, sources: srcList, branches: branches,
             count: srcList.length, branchCount: Object.keys(branches).length };
  }

  global.MNRich = {
    version: '2.1.1', esc: esc, decode: decode, plain: plain, sanitize: sanitize,
    inlineMd: inlineMd, mdToHtml: mdToHtml, hasRich: hasRich, render: render,
    renderOr: renderOr, block: render, inline: render, extract: extract,
    maskSentence: maskSentence, cardHtml: cardHtml, priority: priority, srs: srs,
    richText: richText,
    hasHighlight: hasHighlight, highlightCandidates: highlightCandidates,
    cloze: cloze, titleOf: titleOf, cleanPhrase: cleanPhrase,
    isExerciseTitle: isExerciseTitle, isExerciseCard: isExerciseCard,
    isAnswerTag: isAnswerTag,
    exerciseMap: exerciseMap, exerciseIn: function (id, map) {
      return !!(map && map.branches && map.branches[str(id)]);
    }
  };
  global.mnrText = richText;
})(typeof window !== 'undefined' ? window : this);

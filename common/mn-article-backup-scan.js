/* Read the article records visible to the exporting panel. */
function scanArticleBackup(storage, indexKey, itemPrefix) {
  var pack = { format: 'vocab.recite.articles', version: 1, items: [] };
  var omitted = [];
  var ids = new Set();
  var coverage = { status: 'unknown', visibleIds: 0, exported: 0, missingIds: [], invalidIds: [], unreadableIds: [] };
  if (!storage) return { pack: pack, omitted: ['外刊：本面板的本地存储不可读'], coverage: coverage };

  function validId(id) { return typeof id === 'string' && id.trim() !== ''; }
  try {
    var index = storage.getItem(indexKey);
    if (index !== null) {
      var rows = JSON.parse(index);
      if (!Array.isArray(rows)) throw new Error('invalid article index');
      rows.forEach(function (row) {
        if (row && validId(row.id)) ids.add(row.id);
        else if (!omitted.includes('外刊：索引含无效条目')) omitted.push('外刊：索引含无效条目');
      });
    }
  } catch (_) { omitted.push('外刊：索引无法读取或解析'); }

  try {
    var count = storage.length;
    for (var i = 0; i < count; i++) {
      var key = storage.key(i);
      if (key && key.indexOf(itemPrefix) === 0) ids.add(key.slice(itemPrefix.length));
    }
  } catch (_) { omitted.push('外刊：无法枚举本面板的正文键'); }

  ids.forEach(function (id) {
    var value;
    try { value = storage.getItem(itemPrefix + id); }
    catch (_) { coverage.unreadableIds.push(id); return; }
    if (value === null) { coverage.missingIds.push(id); return; }
    try {
      var article = JSON.parse(value);
      if (!validId(id) || !article || article.id !== id ||
          typeof article.text !== 'string' || !article.text.trim()) throw new Error('invalid article');
      pack.items.push(article);
    } catch (_) { coverage.invalidIds.push(id); }
  });
  coverage.visibleIds = ids.size;
  coverage.exported = pack.items.length;
  if (coverage.missingIds.length) omitted.push('外刊：缺少正文 ' + coverage.missingIds.length + ' 篇');
  if (coverage.invalidIds.length) omitted.push('外刊：正文无效 ' + coverage.invalidIds.length + ' 篇');
  if (coverage.unreadableIds.length) omitted.push('外刊：正文读取失败 ' + coverage.unreadableIds.length + ' 篇');
  coverage.status = omitted.length ? 'partial' : ids.size ? 'visible-verified' : 'unknown';
  return { pack: pack, omitted: omitted, coverage: coverage };
}

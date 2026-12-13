/* Paper attempts contain only native references and plugin-owned answers. */
(function (global) {
  'use strict';

  const key = 'com.allen.quiz.paper.v1';
  const maxQuestions = 300;
  const maxAnswer = 1000;
  const grades = new Set(['correct', 'wrong', 'review', 'blank']);
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const shape = (value, fields) => object(value) && Object.keys(value).length === fields.length &&
    fields.every(field => Object.prototype.hasOwnProperty.call(value, field));
  const label = (value, limit) => typeof value === 'string' && value.length <= limit;
  const ref = value => label(value, 512) && value.trim().length > 0;
  const fields = ['id', 'source', 'first', 'ids', 'keys', 'answers', 'flagged', 'cursor', 'startedAt', 'submittedAt', 'grades'];

  function objective(text) {
    const value = String(text ?? '').normalize('NFKC').trim().toUpperCase();
    if (/^(对|正确|TRUE|T|√|✓)$/.test(value)) return 'true';
    if (/^(错|错误|FALSE|F|×|✗)$/.test(value)) return 'false';
    if (!/^[A-H](?:[ ,、，]*[A-H])*$/.test(value)) return null;
    return Array.from(new Set(value.match(/[A-H]/g))).sort().join('');
  }

  function idsValid(ids) {
    return Array.isArray(ids) && ids.length > 0 && ids.length <= maxQuestions &&
      ids.every(ref) && new Set(ids).size === ids.length;
  }

  function validate(value) {
    if (!shape(value, ['v', 'sessions']) || value.v !== 1 || !Array.isArray(value.sessions)) return false;
    const seen = new Set();
    return value.sessions.every(entry => {
      const legacy = shape(entry, fields);
      if ((!legacy && !shape(entry, fields.concat('reviewMode', 'answerSource', 'ink'))) ||
          !ref(entry.id) || seen.has(entry.id)) return false;
      seen.add(entry.id);
      const src = entry.source;
      if (!shape(src, ['kind', 'topic', 'id', 'title']) || !ref(src.topic) || !label(src.title, 160) ||
          (src.kind !== 'document' && src.kind !== 'cards')) return false;
      const size = entry.answers?.length;
      if (!Array.isArray(entry.answers) || size < 1 || size > maxQuestions ||
          !entry.answers.every(answer => label(answer, maxAnswer))) return false;
      if (src.kind === 'cards' ? (src.id !== '' && !ref(src.id)) || !idsValid(entry.ids) || entry.ids.length !== size :
          !ref(src.id) || !Array.isArray(entry.ids) || entry.ids.length !== 0) return false;
      if (!legacy && ((entry.reviewMode !== 'after' && entry.reviewMode !== 'anytime') ||
          (entry.answerSource !== null && (!shape(entry.answerSource, ['id', 'title']) ||
            !ref(entry.answerSource.id) || !label(entry.answerSource.title, 160))) ||
          !Array.isArray(entry.ink) || entry.ink.length !== size ||
          !entry.ink.every(value => value === null || (src.kind === 'cards' && (value === true || ref(value)))))) return false;
      return Number.isInteger(entry.first) && entry.first >= 1 && entry.first + size - 1 <= 9999 &&
        Array.isArray(entry.keys) && entry.keys.length === size &&
        entry.keys.every(answer => answer === null || answer === 'true' || answer === 'false' ||
          (typeof answer === 'string' && /^[A-H]{1,8}$/.test(answer) && objective(answer) === answer)) &&
        Array.isArray(entry.flagged) && entry.flagged.length === size && entry.flagged.every(flag => typeof flag === 'boolean') &&
        Number.isInteger(entry.cursor) && entry.cursor >= 0 && entry.cursor < size &&
        Number.isSafeInteger(entry.startedAt) && entry.startedAt > 0 &&
        (entry.submittedAt === null
          ? entry.grades === null
          : Number.isSafeInteger(entry.submittedAt) && entry.submittedAt >= entry.startedAt &&
            Array.isArray(entry.grades) && entry.grades.length === size && entry.grades.every(grade => grades.has(grade)));
    });
  }

  function parseKeys(text, first, count) {
    const result = Array(count).fill(null);
    for (const line of String(text || '').split(/\r?\n/)) {
      const row = line.trim();
      if (!row) continue;
      const match = /^(\d{1,4})\s*[:：=]\s*(.+)$/.exec(row);
      const position = match ? Number(match[1]) - first : -1;
      const answer = match && objective(match[2]);
      if (!answer || position < 0 || position >= count || result[position] !== null) return null;
      result[position] = answer;
    }
    return result;
  }

  function questionText(text) {
    return String(text || '').split(/(?:【\s*)?(?:(?:参考|正确|标准)?答案|解析)(?:\s*】\s*[:：]?|\s*[:：])/)[0].trim();
  }

  function optionsIn(text) {
    const marks = [...String(text || '').matchAll(/(?:^|\s|[。；;])\s*(?:[（(]([A-HＡ-Ｈ])[）)]|([A-HＡ-Ｈ])[）).．、:：])\s*/g)];
    if (marks.length < 2 || marks.length > 8) return null;
    const options = marks.map((mark, i) => ({
      key: (mark[1] || mark[2]).normalize('NFKC'),
      text: text.slice(mark.index + mark[0].length, marks[i + 1]?.index ?? text.length).trim()
    }));
    if (!options.every((option, i) => option.key === String.fromCharCode(65 + i) && option.text)) return null;
    return { stem: text.slice(0, marks[0].index).trim(), options };
  }

  function numberedAnswers(text) {
    const rows = [...String(text || '').matchAll(/^[ \t]*(?:第[ \t]*)?(\d{1,4})[ \t]*(?:题[ \t]*[:：、.)．）]?|[:：、.)．）])[ \t]*(\S[^\r\n]*)/gm)];
    return rows.map((row, i) => {
      const head = row[2].replace(/^(?:【\s*)?(?:参考|正确|标准)?答案(?:\s*】)?\s*[:：]?\s*/, '');
      const key = objective(head.split(/\s*(?:[。；;]|(?:答案)?解析\s*[:：])/)[0]);
      return { number: Number(row[1]), text: text.slice(row.index, rows[i + 1]?.index ?? text.length).trim(), key };
    });
  }

  function start(source, first, last, ids, keysText, id, now, { reviewMode = 'after', answerSource = null } = {}) {
    const count = source.kind === 'cards' ? ids.length : last - first + 1;
    if (!Number.isInteger(count) || count < 1 || count > maxQuestions) return null;
    const keys = parseKeys(keysText, first, count);
    if (!keys) return null;
    const entry = {
      id, source, first, ids, keys, answers: Array(count).fill(''), flagged: Array(count).fill(false),
      cursor: 0, startedAt: now, submittedAt: null, grades: null,
      reviewMode, answerSource, ink: Array(count).fill(null)
    };
    return validate({ v: 1, sessions: [entry] }) ? entry : null;
  }

  function finish(entry, nativeKey, now) {
    if (entry.submittedAt !== null) return false;
    entry.grades = entry.answers.map((answer, i) => {
      if (entry.ink?.[i]) return 'review';
      if (!answer.trim()) return 'blank';
      const expected = entry.keys[i] || ((entry.source.kind === 'cards' || entry.answerSource)
        ? nativeKey(entry.ids[i], entry.first + i, entry) : null);
      if (!expected) return 'review';
      return objective(answer) === expected ? 'correct' : 'wrong';
    });
    entry.submittedAt = Math.max(now, entry.startedAt);
    return true;
  }

  function canReview(entry) {
    return entry.submittedAt !== null || entry.reviewMode === 'anytime';
  }

  function saveInk(entry, index, id) {
    if (entry.submittedAt !== null || !entry.ids[index]) return false;
    if (!entry.ink) {
      entry.ink = Array(entry.answers.length).fill(null);
      entry.reviewMode = 'after';
      entry.answerSource = null;
    }
    entry.ink[index] = ref(id) ? id : (entry.ink[index] || true);
    return true;
  }

  global.MNPaperModel = {
    key, maxQuestions, maxAnswer, objective, validate, start, finish, canReview, saveInk,
    questionText, optionsIn, numberedAnswers
  };
})(typeof window !== 'undefined' ? window : globalThis);

/* Paper workspace. The Quiz panel supplies the live MarginNote index and navigation. */
(function (global) {
  'use strict';
  const model = global.MNPaperModel;
  const empty = { v: 1, sessions: [] };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const statusText = { correct: '答对', wrong: '答错', review: '待自评', blank: '未答' };
  const button = (action, label, extra = '') => '<button type="button" class="btn glass" data-paper-action="' +
    action + '" ' + extra + '>' + esc(label) + '</button>';

  function mount(root, host, store) {
    let topic = '', documents = [], data = empty, selected = '', active = null, loading = false;
    let questionDraft = null, confirming = false, busy = false, message = '', generation = 0;
    let listedDocs = false;
    let review = '', pendingInk = null;
    let writing = null;

    function byId(id) { return data.sessions.find(row => row.id === id && row.source.topic === topic); }
    function input(name) { return root.querySelector('[data-paper-field="' + name + '"]'); }
    function showStatus(text) {
      message = text || '';
      const status = root.querySelector('[data-paper-status]');
      if (status) status.textContent = message;
    }
    function notice() { return '<p class="paper-status" role="status" data-paper-status>' + esc(message) + '</p>'; }
    function documentFor(source) { return documents[Number(source.split(':')[1])]; }
    function cardsFor(source) {
      if (source === 'cards') return host.context().ids;
      if (source.startsWith('doccards:')) return host.cardsFor?.(documentFor(source)?.id) || [];
      return null;
    }
    function history() {
      const rows = data.sessions.filter(row => row.source.topic === topic).slice().reverse();
      if (!rows.length) return '';
      return '<h3>作答记录</h3><ul class="paper-history">' + rows.map(row =>
        '<li><span>' + esc(row.source.title) + ' · ' + row.answers.length + ' 题 · ' +
        esc(new Date(row.startedAt).toLocaleString()) + '</span>' +
        button('resume', row.submittedAt === null ? '续做' : '查看结果', 'data-paper-id="' + esc(row.id) + '"') + '</li>'
      ).join('') + '</ul>';
    }
    function renderLibrary() {
      const ctx = host.context();
      const ids = ctx.ids;
      const option = (value, label) => '<option value="' + esc(value) + '"' + (selected === value ? ' selected' : '') +
        '>' + esc(label) + '</option>';
      const sources = ids.length ? [option('cards', '当前学习集的题卡 · ' + ids.length + ' 题')] : [];
      documents.forEach((doc, i) => {
        if (host.cardsFor?.(doc.id)?.length) sources.push(option('doccards:' + i, doc.title + ' · 题卡'));
        sources.push(option('doc:' + i, doc.title + ' · 原卷'));
      });
      const max = Math.min(cardsFor(selected)?.length || 0, model.maxQuestions) || '';
      root.innerHTML = '<div class="paper-panel"><h2>试卷</h2>' + notice() +
        (!ctx.topic ? '<p>请先打开 MarginNote 学习集。</p>' :
          '<p>' + esc(ctx.title || '当前学习集') + '</p>' +
          '<div class="paper-row">' + button('reload', loading ? '正在读取…' : '刷新原生资料', loading ? 'disabled' : '') + '</div>' +
          (sources.length ? '<label>试卷来源<select data-paper-field="source"><option value="">选择文档或题卡</option>' +
            sources.join('') + '</select></label><div class="paper-row">' +
            '<label>起始题号<input data-paper-field="first" type="number" inputmode="numeric" min="1" max="9999" value="1"></label>' +
            '<label>结束题号<input data-paper-field="last" type="number" inputmode="numeric" min="1" max="9999" value="' + max + '"></label>' +
            '</div><label>答案文档<select data-paper-field="answersource"><option value="">使用题卡已关联的答案</option>' +
            documents.map((doc, i) => '<option value="' + i + '">' + esc(doc.title) + '</option>').join('') +
            '</select></label><label>核对时机<select data-paper-field="reviewmode">' +
            '<option value="after">交卷后核对</option><option value="anytime">作答中也可核对</option></select></label>' +
            '<details><summary>手动录入客观题答案（可选）</summary>' +
            '<label>每行一题，批改时优先使用。例如 1:A、2:AC、3:对<textarea rows="4" maxlength="12000" data-paper-field="keys"></textarea></label></details>' +
            '<div class="paper-row">' + button('start', '开始作答') + '</div>' :
            '<p>' + (loading ? '正在读取原生文档…' : listedDocs ? '当前学习集没有可用原生文档或题卡。' : '暂未读取到可用文档。') + '</p>') +
          history()) + '</div>';
    }
    const answeredAt = (entry, index) => !!(entry.answers[index].trim() || entry.ink?.[index]);
    const reviewId = entry => entry.id + '/' + entry.cursor;
    function navigator(entry) {
      return '<div class="paper-grid" aria-label="答题卡">' + entry.answers.map((_, i) => {
        const answered = answeredAt(entry, i);
        const state = entry.grades ? statusText[entry.grades[i]] : answered ? '已答' : '未答';
        const marked = entry.flagged[i] ? ' · 已标记' : '';
        return button('go', String(entry.first + i) + (entry.flagged[i] ? ' ⚑' : ''),
          'data-paper-index="' + i + '" aria-label="第 ' + (entry.first + i) + ' 题 · ' + state + marked +
          '" aria-current="' + (i === entry.cursor) + '" data-paper-state="' + esc(entry.grades?.[i] || (answered ? 'answered' : 'blank')) + '"');
      }).join('') + '</div>';
    }
    function summary(entry) {
      const counts = { correct: 0, wrong: 0, review: 0, blank: 0 };
      entry.grades.forEach(grade => { counts[grade]++; });
      return '<p>客观题答对 ' + counts.correct + ' · 答错 ' + counts.wrong +
        ' · 待自评 ' + counts.review + ' · 未答 ' + counts.blank + '</p>';
    }
    function choicesFor(question) {
      return question?.type === 'judge' ? [{ key: 'true', text: '对' }, { key: 'false', text: '错' }] :
        (question?.options || []);
    }
    function choiceEditor(question, value) {
      const selected = model.objective(value) || '';
      const matches = key => question.type === 'judge' ? selected === key : selected.includes(key);
      const options = choicesFor(question).map(opt => ({
        ...opt, label: question.type === 'judge' ? opt.text : opt.key + '. ' + opt.text
      }));
      return '<div class="paper-options" role="group" aria-label="作答选项"><p>' +
        (question.type === 'multi' ? '多选题' : question.type === 'judge' ? '判断题' : '单选题') +
        '</p>' + options.map(opt => button('pick', opt.label,
        'data-paper-choice="' + esc(opt.key) + '" aria-pressed="' + matches(opt.key) + '"')).join('') +
        button('clear', '清除本题选择') + '</div>';
    }
    function answerPanel(entry, question, reference) {
      const text = [keyLabel(entry.keys[entry.cursor]), reference?.text || question?.answer].filter(Boolean).join('\n');
      return '<section class="paper-confirm" aria-label="参考答案"><h3>参考答案</h3>' +
        (text ? '<p class="paper-text">' + esc(text) + '</p>' : '<p>本题没有可直接显示的参考答案。</p>') +
        (entry.answerSource ? '<div class="paper-row"><label class="paper-page">答案页码' +
          '<input type="number" min="1" max="9999" value="1" data-paper-field="answerpage"></label>' +
          button('answer-native', '在 MarginNote 打开答案文档 · ' + entry.answerSource.title) + '</div>' : '') + '</section>';
    }
    function renderEntry(entry) {
      const index = entry.cursor;
      const turnedIn = entry.submittedAt !== null;
      const nativeId = entry.ids[index];
      const canReview = model.canReview(entry);
      const showAnswers = turnedIn || (canReview && review === reviewId(entry));
      const question = nativeId ? host.question(nativeId, showAnswers && !entry.answerSource) : null;
      const answer = showAnswers && entry.answerSource ?
        host.reference?.(entry.answerSource.id, entry.first + index, nativeId) : null;
      const reference = nativeId ? button('native', '在 MarginNote 打开题卡') :
        '<label class="paper-page">原卷页码<input type="number" min="1" max="9999" value="1" data-paper-field="page"></label>' +
        button('native', '在 MarginNote 打开原卷');
      const answered = entry.answers.filter((_, i) => answeredAt(entry, i)).length;
      const value = questionDraft ?? entry.answers[index];
      const hasChoices = !!choicesFor(question).length;
      const ink = entry.ink?.[index];
      const canInk = nativeId && question && !hasChoices && host.openInk;
      const editor = hasChoices ? choiceEditor(question, value) : '<label>我的答案<textarea rows="4" maxlength="' + model.maxAnswer +
        '" data-paper-field="answer" placeholder="例如 A、AC、对，或输入文字作答">' +
        esc(value) + '</textarea></label>';
      root.innerHTML = '<div class="paper-panel"><div class="paper-row"><h2>' + esc(entry.source.title) + '</h2>' +
        button('home', turnedIn ? '返回试卷' : '保存并返回') + '</div>' + notice() +
        (turnedIn ? summary(entry) : '<p>已答 ' + answered + '/' + entry.answers.length + '</p>') +
        navigator(entry) + '<h3>第 ' + (entry.first + index) + ' 题</h3>' +
        (question ? '<div class="paper-text">' + (question.rich || esc(question.stem)) + '</div>' : nativeId
          ? '<p>当前目录暂时读不到这张题卡。已有作答可继续查看。</p>' :
          '<p>请打开原卷查看这一题的完整题面和选项。</p>') +
        '<div class="paper-row">' + reference + '</div>' +
        (ink ? '<p>整卡截图批注已保存在 MarginNote 题卡上。</p>' : '') +
        (turnedIn ? '<p><strong>' + statusText[entry.grades[index]] + '</strong> · 我的答案</p><p class="paper-text">' +
          esc(keyLabel(entry.answers[index]) || (ink ? '原生手写作答' : '未填写')) + '</p>' :
          editor + '<div class="paper-row">' + (!hasChoices ? button('save', '保存答案') : '') +
          (canInk ? button('ink', ink ? '打开整卡截图批注' : '整卡截图批注') : '') +
          button('flag', entry.flagged[index] ? '取消标记' : '标记此题') +
          (index > 0 ? button('prev', '上一题') : '') +
          (index + 1 < entry.answers.length ? button('next', '保存并下一题') : '') +
          button('finish', '交卷') + '</div>' +
          (confirming ? '<div class="paper-confirm" role="group" aria-label="交卷确认"><p>还有 ' +
            (entry.answers.length - answered) + ' 题未答。交卷后可查看结果。</p>' +
            button('confirm', '确认交卷') + button('cancel', '继续作答') + '</div>' : '')) +
        (!turnedIn && canReview ? button('review', showAnswers ? '收起参考答案' : '核对本题答案') : '') +
        (showAnswers ? answerPanel(entry, question, answer) : '') + '</div>';
    }

    function keyLabel(key) { return key === 'true' ? '对' : key === 'false' ? '错' : key; }
    function render() {
      const row = byId(active);
      if (row) renderEntry(row);
      else renderLibrary();
      host.fit();
    }

    async function load(force) {
      const next = host.context().topic || '';
      if (next === topic && !force) { render(); return; }
      const version = ++generation;
      if (next !== topic) {
        topic = next;
        selected = '';
        active = null;
        questionDraft = null;
        confirming = false;
        review = '';
        documents = [];
        data = empty;
        listedDocs = false;
      }
      loading = !!topic;
      message = '';
      render();
      if (!topic) return;
      try {
        const results = await Promise.all([
          store ? store.hydrate([model.key]) : Promise.resolve({ ok: false }),
          host.documents(next)
        ]);
        if (version !== generation || topic !== host.context().topic) return;
        if (results[0].ok) data = store.draft(model.key, empty) || empty;
        else message = '考试记录暂时读不到，请刷新后重试。';
        if (results[1].ok) {
          documents = results[1].items;
          listedDocs = true;
          selected = '';
        } else if (!message) message = '原生文档列表读取失败。';
      } catch (_) {
        if (version === generation) message = '试卷读取失败，请刷新后重试。';
      } finally {
        if (version === generation) { loading = false; render(); }
      }
    }

    async function save(change) {
      if (busy || loading || !store || host.context().topic !== topic) {
        showStatus('请等资料载入完成后再保存。');
        return false;
      }
      const draft = store.draft(model.key, empty);
      const writtenTopic = topic;
      if (!draft) { showStatus('考试记录暂时不可写，请刷新。'); return false; }
      if (!change(draft)) return false;
      busy = true;
      const editor = input('answer');
      if (editor) editor.readOnly = true;
      root.setAttribute('aria-busy', 'true');
      try {
        writing = store.commit(model.key, draft);
        const written = await writing;
        if (!written.ok) {
          showStatus(written.code === 'RECORD_CONFLICT'
            ? '另一个面板刚更新了记录。请保留当前输入并刷新。' : '保存失败，当前输入仍保留。');
          return false;
        }
        if (writtenTopic !== topic || host.context().topic !== topic) return false;
        data = draft;
        return true;
      } catch (_) {
        showStatus('保存失败，当前输入仍保留。');
        return false;
      } finally {
        busy = false;
        writing = null;
        if (editor) editor.readOnly = false;
        root.removeAttribute('aria-busy');
      }
    }

    async function start() {
      const ctx = host.context();
      if (!selected || !ctx.topic) { showStatus('请先选试卷来源。'); return; }
      const first = Number(input('first').value);
      const last = Number(input('last').value);
      if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first ||
          last > 9999 || last - first + 1 > model.maxQuestions) {
        showStatus('请输入有效题号范围，每次最多 ' + model.maxQuestions + ' 题。');
        return;
      }
      const cards = cardsFor(selected);
      const doc = documentFor(selected);
      if ((!cards && !doc) || (cards && last > cards.length)) { showStatus('题号超出当前资料范围。'); return; }
      const answerSelection = input('answersource')?.value;
      const answerDoc = answerSelection ? documents[Number(answerSelection)] : null;
      const id = host.newId();
      const src = cards ? { kind: 'cards', id: doc?.id || '', topic,
        title: (doc?.title || ctx.title || '当前学习集').slice(0, 137) + ' · 题卡试卷' }
        : { kind: 'document', id: doc.id, topic, title: doc.title.slice(0, 160) };
      const entry = model.start(src, first, last, cards ? cards.slice(first - 1, last) : [], input('keys').value, id, Date.now(), {
        reviewMode: input('reviewmode')?.value || 'after',
        answerSource: answerDoc ? { id: answerDoc.id, title: answerDoc.title.slice(0, 160) } : null
      });
      if (!entry) { showStatus('请检查答案表的格式、题号和重复项。'); return; }
      if (await save(draft => { draft.sessions.push(entry); return true; })) {
        active = id;
        message = '';
        render();
      }
    }

    async function update(action, destination) {
      const entry = byId(active);
      if (!entry) return;
      const value = input('answer')?.value ?? questionDraft ?? entry.answers[entry.cursor];
      if (!await save(draft => {
        const row = draft.sessions.find(item => item.id === entry.id);
        if (!row || row.source.topic !== topic) return false;
        const index = row.cursor;
        if (row.submittedAt === null) {
          row.answers[index] = value;
          if (action === 'flag') row.flagged[index] = !row.flagged[index];
          if (action === 'confirm') model.finish(row, (id, number) => row.answerSource
            ? host.reference?.(row.answerSource.id, number, id)?.key : host.correctAnswer(id), Date.now());
        }
        if (Number.isInteger(destination) && destination >= 0 && destination < row.answers.length) row.cursor = destination;
        return true;
      })) return;
      questionDraft = null;
      confirming = action === 'finish';
      if (action === 'home') active = null;
      if (action === 'home' || Number.isInteger(destination)) review = '';
      message = action === 'confirm' ? '已交卷。' : action === 'save' ? '答案已保存。' : '';
      render();
    }

    async function openInk(entry) {
      const card = entry.ids[entry.cursor];
      const question = card && host.question(card, false);
      if (entry.submittedAt !== null || !question || choicesFor(question).length || !host.openInk) return;
      if (pendingInk) { showStatus('请先保存或关闭已打开的作答纸。'); return; }
      const request = { id: entry.id, topic: entry.source.topic, card, index: entry.cursor };
      pendingInk = request;
      let opened = false;
      try { opened = await host.openInk(card, request.topic); } catch (_) { /* show the open failure below */ }
      if (pendingInk !== request) return;
      if (!opened) pendingInk = null;
      showStatus(opened ? '请在 MarginNote 作答纸内保存。' : '打开作答纸失败，请检查题卡后重试。');
    }

    async function nativeSaved(event) {
      const request = pendingInk;
      if (!request || !event || event.noteid !== request.card) return;
      pendingInk = null;
      if (event.saved !== true && (event.saved === false || !event.commentId)) {
        if (active === request.id) showStatus('已关闭作答纸，未新增手写作答。');
        return;
      }
      if (writing) await writing.catch(() => {});
      if (request.topic !== topic || request.topic !== host.context().topic) return;
      const saved = await save(draft => {
        const row = draft.sessions.find(item => item.id === request.id && item.source.topic === request.topic);
        return row?.ids[request.index] === request.card && model.saveInk(row, request.index, event.commentId);
      });
      if (saved) render();
      else showStatus('批注已由 MarginNote 保存，试卷记录未能更新。');
    }

    async function pick(entry, action, key) {
      const question = host.question(entry.ids[entry.cursor], false);
      if (!question || entry.submittedAt !== null || !choicesFor(question).length) return;
      if (action === 'clear') questionDraft = '';
      else if (!choicesFor(question).some(option => option.key === key)) return;
      else if (question.type === 'multi') {
        const selectedKeys = new Set((model.objective(questionDraft ?? entry.answers[entry.cursor]) || '').split(''));
        if (selectedKeys.has(key)) selectedKeys.delete(key);
        else selectedKeys.add(key);
        questionDraft = model.objective([...selectedKeys].join('')) || '';
      } else questionDraft = key;
      await update('save');
      if (questionDraft !== null) render();
    }

    root.addEventListener('input', event => {
      if (event.target === input('answer')) questionDraft = event.target.value;
    });
    root.addEventListener('change', event => {
      if (event.target !== input('source')) return;
      selected = event.target.value;
      const cards = cardsFor(selected);
      input('last').value = cards?.length ? String(Math.min(cards.length, model.maxQuestions)) : '';
    });
    root.addEventListener('click', async event => {
      const control = event.target.closest('button[data-paper-action]');
      if (!control || busy) return;
      const action = control.dataset.paperAction;
      const entry = byId(active);
      if (action === 'reload') await load(true);
      else if (action === 'start') await start();
      else if (action === 'resume' && byId(control.dataset.paperId)) {
        active = control.dataset.paperId; confirming = false; questionDraft = null; message = ''; review = ''; render();
      } else if (entry && (action === 'native' || action === 'answer-native')) {
        const isAnswer = action === 'answer-native';
        if (isAnswer && (!entry.answerSource || !model.canReview(entry) ||
            (entry.submittedAt === null && review !== reviewId(entry)))) return;
        const page = Number(input(isAnswer ? 'answerpage' : 'page')?.value || 1);
        if (!Number.isInteger(page) || page < 1 || page > 9999) { showStatus('请输入有效页码。'); return; }
        const source = isAnswer ? { ...entry.answerSource, topic: entry.source.topic, kind: 'document' } : entry.source;
        const opened = await host.locate(source, isAnswer ? undefined : entry.ids[entry.cursor], page);
        showStatus(opened ? '已向 MarginNote 请求定位。' : '无法定位，请在 MarginNote 中手动打开原资料。');
      } else if (entry && action === 'review') {
        if (entry.submittedAt === null && model.canReview(entry)) {
          review = review === reviewId(entry) ? '' : reviewId(entry);
          render();
        }
      } else if (entry && action === 'ink') await openInk(entry);
      else if (entry && (action === 'pick' || action === 'clear')) await pick(entry, action, control.dataset.paperChoice);
      else if (entry && action === 'cancel') { confirming = false; render(); }
      else if (entry && action === 'go') await update(action, Number(control.dataset.paperIndex));
      else if (entry && action === 'next') await update(action, entry.cursor + 1);
      else if (entry && action === 'prev') await update(action, entry.cursor - 1);
      else if (entry && ['home', 'save', 'flag', 'finish', 'confirm'].includes(action) &&
        (action !== 'confirm' || confirming)) {
        if (pendingInk?.id === entry.id && (action === 'finish' || action === 'confirm')) {
          showStatus('请先保存或关闭作答纸，再交卷。');
          return;
        }
        await update(action);
      }
    });

    return { show: () => load(false), refreshed: () => load(true), nativeSaved };
  }
  global.MNPaperUI = { mount };
})(window);

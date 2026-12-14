const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const history = read('docs/history.html');
const demo = read('docs/index.html');
const script = html => html.match(/<script>([\s\S]*?)<\/script>/)[1];

test('Both languages include the historical baseline and every 0.8 template', () => {
  const versions = [...history.matchAll(/<article id="v([\d.]+)">/g)].map(m => m[1]);
  const expected = Array.from({ length: 61 }, (_, i) => '0.8.' + (60-i));
  assert.deepEqual(versions.slice(-62), expected.concat('0.7.12'));
  const entries = [...history.matchAll(/<article [^>]*>([\s\S]*?)<\/article>/g)];
  assert.equal(entries.length, read('CHANGELOG.md').split('\n').filter(l => l.startsWith('| 0.')).length);
  for (const [, body] of entries) {
    assert.match(body, /<p lang="zh-CN">[^<]*[\u4e00-\u9fff]/);
    assert.match(body, /<p lang="en">[^<]*[a-z]/);
  }
  new vm.Script(script(demo));
  for (const [, english, chinese] of demo.matchAll(/data-en="([^"]*)">([^<]*)</g)) {
    assert.ok(english.trim() && chinese.trim());
  }
});

test('Exact version search, bilingual terms and language switch retain the filter', () => {
  const rows = [...history.matchAll(/<article [^>]*>([\s\S]*?)<\/article>/g)].map(([, html]) => ({
    textContent: html.replace(/<[^>]*>/g, ' '),
    firstElementChild: { children: [...html.matchAll(/<(strong|small)>(.*?)<\//g)].map(m => ({ textContent: m[2] })) }
  }));
  const nodes = {input:{setAttribute(){}, addEventListener(_, fn){this.run=fn;}}, output:{}, home:{}, switch:{}};
  const document = {documentElement:{},querySelector:k=>nodes[k],getElementById:k=>nodes[k],querySelectorAll:()=>rows};
  vm.runInNewContext(script(history), {document, URLSearchParams, location:{search:'?lang=en&q=0.8.1',hash:''}});
  assert.equal(nodes.output.textContent, '1 entry');
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(nodes.switch.href, '?q=0.8.1');
  for (const [q, count] of [['0.8.27',7],['0.9.83',1],['0.2.47',1],['0.8.999',0]]) {
    nodes.input.value=q;
    nodes.input.run();
    assert.equal(rows.filter(r=>!r.hidden).length,count);
  }
  for (const q of ['备份','BACKUP']) {
    nodes.input.value=q;
    nodes.input.run();
    assert.ok(rows.some(r=>!r.hidden));
  }
});

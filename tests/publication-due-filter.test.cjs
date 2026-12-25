const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// Use the actual startup handlers, filters and renderer with a small in-memory list.
function app() {
  let now = Date.parse('2026-09-12T14:59:59Z');
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const nodes = {};
  const el = id => nodes[id] ||= {
    id, value: '', checked: false, options: [], style: {}, parentNode: {appendChild() {}, setAttribute() {}},
    add(option) { this.options.push(option); }, reset() {}, setAttribute() {}
  };
  const row = (ID, BidDate, extra = {}) => ({
    ID, BidDate, FiscalYear: 'R8', Status: '公告反映済', PublicState: '公告掲載中', Garrison: '札幌', ...extra
  });
  const publishedAnnouncements = [
    row('1', 'R8.9.13'), row('2', 'R8.9.12', {Garrison: '旭川'}),
    row('3', 'R8.9.14'), row('4', 'R8.9.10', {PublicState: '掲載終了'}),
    row('5', 'R8.9.10', {PublicState: '結果掲載中'}), row('6', 'R8.9.31'),
    row('7', 'R8.3.31'), row('8', 'R8.9.11', {Status: '公開待ち'})
  ];
  const publishedLinks = ['1', '1', '2', '3', '8'].map((KokokuID, i) => ({
    ID: String(i + 10), KokokuID, URL: i + '.pdf', Text: i === 1 ? '仕様書' : '米購入'
  }));
  const data = {publishedAnnouncements, publishedLinks, announcements: [row('9', 'R8.10.1')]};
  const ctx = vm.createContext({
    Date: Clock, Option: function (text, value) { this.value = value; },
    document: {getElementById: el, getElementsByClassName: () => [], createElement: () => ({}), addEventListener() {}},
    HtmlExport: {loadTemplate() {}},
    DataService: {
      isSharePoint: () => false, load: ok => ok(data), setFiscalYear() {}, getPublicHtmlUrl: () => '',
      getCurrentUser: () => ({id: '1'}), canManageAnnouncement: () => false, getPublicLinkUrl: url => url,
      getPublicationConfig: () => ({endedUrl: 'end.pdf'})
    }
  });
  vm.runInContext(read('js/publication-workflow.js'), ctx);
  vm.runInContext(read('js/app.js'), ctx);
  ctx.onload();
  const due = el('published-due-filter');
  const visible = () => Array.from(el('announcement-list').innerHTML.matchAll(/管理ID: (\d+)/g), m => m[1]);
  return {el, due, visible, data, midnight() { now += 1000; }};
}

test('due-only follows the same Japan-midnight rule as the notice, without altering source data or plans', () => {
  const {el, due, visible, data, midnight} = app();
  const before = JSON.stringify(data), planned = el('planned-announcement-list').innerHTML;
  assert.equal(el('published-due-count').textContent, '2件');
  assert.deepEqual(visible(), ['1', '2', '3', '4', '5', '6', '8']);
  due.checked = true;
  due.onchange();
  assert.deepEqual(visible(), ['2', '8']);
  midnight();
  due.onchange();
  assert.deepEqual(visible(), ['1', '2', '8']);
  assert.equal(el('published-due-count').textContent, '3件');
  assert.equal(el('announcement-list').innerHTML.match(/class="due-notice"/g).length, 3);
  assert.match(el('record-count').textContent, /公告 3件.*リンク 4件/);
  assert.equal(el('planned-announcement-list').innerHTML, planned);
  assert.equal(JSON.stringify(data), before);
});

test('due count combines with status, garrison and product filters; clearing affects only the chosen list', () => {
  const {el, due, visible, midnight} = app();
  midnight();
  el('published-garrison-filter').value = '札幌';
  el('published-garrison-filter').onchange();
  assert.equal(el('published-due-count').textContent, '2件');
  due.checked = true;
  due.onchange();
  assert.deepEqual(visible(), ['1', '8']);
  el('published-search').value = '仕様書';
  el('published-search').oninput();
  assert.deepEqual(visible(), ['1']);
  assert.equal(el('published-due-count').textContent, '1件');
  el('published-status-filter').value = '公開待ち';
  el('published-status-filter').onchange();
  assert.deepEqual(visible(), []);
  assert.equal(el('published-due-count').textContent, '0件');
  el('reset-planned-sort').onclick();
  assert.equal(due.checked, true);
  el('reset-published-sort').onclick();
  assert.equal(due.checked, false);
  assert.equal(visible().length, 7);
  assert.equal(el('published-due-count').textContent, '3件');
});

test('toggling keeps the current date sort and other filters; changing fiscal year clears it', () => {
  const {el, due, visible, midnight} = app();
  midnight();
  const input = read('index.html').match(/<input\b[^>]*\bid="published-due-filter"[^>]*>/)[0];
  assert.match(input, /type="checkbox"/);
  assert.match(input, /data-list-filter="true"/);
  el('published-garrison-filter').value = '札幌';
  el('published-status-filter').value = '公告掲載中';
  el('sort-date').onclick();
  const original = visible();
  due.checked = true;
  due.onchange();
  assert.deepEqual(visible(), ['1']);
  due.checked = false;
  due.onchange();
  assert.deepEqual(visible(), original);
  due.checked = true;
  due.onchange();
  el('fiscal-year-input').value = 'R9';
  el('fiscal-year-input').onchange();
  assert.equal(due.checked, false);
  assert.equal(el('published-due-count').textContent, '0件');
  assert.deepEqual(visible(), []);
});

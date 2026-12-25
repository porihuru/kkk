const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const offices = { 札幌地本: 'sac', 旭川地本: 'asc', 帯広地本: 'obc', 函館地本: 'hex' };
const existing = { 札幌: 'sap', 旭川: '343', 帯広: '374', 函館: '332' };
function choices(html, id) {
  const select = html.match(new RegExp('<select\\b[^>]*\\bid="' + id + '"[^>]*>([\\s\\S]*?)</select>', 'i'));
  assert.ok(select, id);
  return Array.from(select[1].matchAll(/<option\b[^>]*value="([^"]+)"[^>]*>([^<]+)<\/option>/gi), m => {
    assert.equal(m[1], m[2]); return m[1];
  });
}

test('registration offers offices separately, with unique and correct physical PDF codes', () => {
  const places = choices(read('index.html'), 'garrison-input');
  assert.equal(places.length, new Set(places).size);
  const context = vm.createContext({ kuromoji: { builder: () => ({
    build: cb => cb(null, { tokenize: () => [{ reading: 'テスト' }] })
  }) } });
  vm.runInContext(read('js/filename-generator.js'), context);
  const names = new Map();
  for (const garrison of places) {
    context.FilenameGenerator.generate({ garrison, title: 'テスト', category: 'NEW', date: new Date(2026,10,27) },
      result => names.set(garrison, result.fileName), assert.fail);
  }
  for (const [name, code] of Object.entries({ ...existing, ...offices })) {
    assert.equal(names.get(name), '081127-' + code + '-n-tesut.pdf', name);
  }
  assert.equal(new Set(names.values()).size, places.length, 'identical notices in different locations must not share a generated name');
});

function managementApp() {
  const nodes = {};
  function node(id) {
    return nodes[id] ||= { value: '', options: [{ value: '', text: 'すべて' }], style: {}, add(v) { this.options.push(v); } };
  }
  const places = choices(read('index.html'), 'garrison-input');
  node('garrison-input').options = ['', ...places].map(value => ({ value, text: value }));
  const rendered = {};
  const ctx = vm.createContext({ document: { getElementById: node }, DataService: {
    getCurrentUser: () => ({ id: '1', name: 'テスト' }), isSharePoint: () => false, operationMetadata: () => ({})
  }, Option: function(text, value) { this.text = text; this.value = value; },
  draw: (kind, rows) => { rendered[kind] = Array.from(rows, x => x.Garrison); } });
  vm.runInContext(read('js/publication-workflow.js'), ctx);
  vm.runInContext(read('js/app.js').replace('global.onload = start;', `
    activeFiscalYear = 'R8'; clearForm = function () {}; renderList = global.draw;
    global.save = saveAnnouncement; global.filter = filterAnnouncements;
    global.publishedFixture = function () { allAnnouncements = plannedAnnouncements.slice(); };
    global.setLists = function (plans, published) { plannedAnnouncements = plans; allAnnouncements = published; };
  `), ctx);
  return { node, rendered, ctx, places };
}

test('each garrison filter follows registration order for its own current-year rows only', () => {
  const { node, rendered, ctx, places } = managementApp();
  const plans = ['函館地本', '帯広', '札幌', '帯広'];
  const published = ['旧B', '旭川地本', '旧A', '旭川', '真駒内', '旭川'];
  const rows = names => names.map((Garrison, i) => ({
    Garrison, FiscalYear: 'R8', Status: i ? '公告登録' : '結果登録'
  })).concat({ Garrison: '釧路', FiscalYear: 'R7' });
  const labels = id => node(id).options.map(option => option.text);
  ctx.setLists(rows(plans), rows(published));
  ctx.filter();
  assert.deepEqual(labels('planned-garrison-filter'), ['すべて', ...places.filter(p => plans.includes(p))]);
  assert.deepEqual(labels('published-garrison-filter'), ['すべて', ...places.filter(p => published.includes(p)), '旧A', '旧B']);
  assert.deepEqual(labels('planned-status-filter'), ['すべて', '公告登録', '結果登録']);
  assert.deepEqual(rendered, { planned: plans, published });

  node('published-garrison-filter').value = '旭川';
  ctx.setLists([], rows([...published, '札幌']));
  ctx.filter();
  assert.deepEqual(labels('planned-garrison-filter'), ['すべて']);
  assert.equal(node('published-garrison-filter').value, '旭川');
  assert.deepEqual(rendered.published, ['旭川', '旭川']);
});

test('new offices pass actual save validation and the two management filters keep offices and garrisons distinct', () => {
  const { node, rendered, ctx } = managementApp();
  for (const [id, value] of Object.entries({ 'category-input':'NEW','date-input':'R8.11.27',
    'status-input':'公告登録','link-text-input-1':'テスト','link-url-input-1':'R8/be/test.pdf' })) node(id).value = value;
  const locations = Object.keys({ ...existing, ...offices });
  for (const place of locations) {
    node('garrison-input').value = place;
    ctx.save();
    assert.ok(rendered.planned?.includes(place), place + ': ' + node('form-message').innerHTML);
  }
  ctx.publishedFixture(); ctx.filter();
  for (const place of locations) {
    for (const kind of ['planned', 'published']) node(kind + '-garrison-filter').value = place;
    ctx.filter();
    for (const kind of ['planned', 'published']) assert.deepEqual(rendered[kind], [place]);
  }
});

function publicExporter() {
  const ctx = vm.createContext({ XMLHttpRequest: function () {
    this.open = (_, url) => { this.responseText = read(url.split('?')[0]); };
    this.send = () => { this.readyState = 4; this.status = 200; this.onreadystatechange(); };
  } });
  vm.runInContext(read('js/html-export.js'), ctx);
  ctx.HtmlExport.loadTemplate(() => {}, assert.fail);
  return ctx.HtmlExport;
}
for (const db of ['KOKOKU', 'KOUJI', 'OP', 'KOBO']) {
  test(db + ' public page selects the exact garrison column, independent of the item text', () => {
    const places = Object.keys({ ...existing, ...offices });
    const data = places.map((Garrison, i) => ({ Garrison, ID: String(i), Status:'公開済み' }));
    const links = data.map(item => ({ KokokuID:item.ID, Text:'札幌地本 指定品', URL:'R8/test.pdf' }));
    const html = publicExporter().create(data, links, [], 'R8', db);
    const options = choices(html, 'searchInput2');
    for (const place of places) {
      assert.equal(options.filter(x => x === place).length, 1, place);
      assert.ok(html.includes('<td align="center">' + place + '</td>'));
    }
    const keyword = { value: '' }, select = { value: '' };
    const rows = data.map(({ Garrison }) => {
      const cells = ['', Garrison, '札幌地本 指定品', '', ''].map(textContent => ({ textContent }));
      return { textContent:cells.map(c => c.textContent).join(' '), cells, style:{}, getElementsByTagName: () => cells };
    });
    const table = { getElementsByTagName: () => [{}, ...rows] };
    const ctx = vm.createContext({ document: {
      getElementById: id => ({searchInput: keyword, searchInput2: select, myTable: table})[id], addEventListener() {}
    } });
    const filterScript = Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), m => m[1])
      .find(s => s.includes('function filterTable('));
    assert.ok(filterScript); vm.runInContext(filterScript, ctx);
    const visible = () => { ctx.filterTable(); return places.filter((_, i) => rows[i].style.display !== 'none'); };
    for (const place of places) { select.value = place; assert.deepEqual(visible(), [place]); }
    select.value = ''; keyword.value = '指定品'; assert.deepEqual(visible(), places);
    select.value = '札幌'; keyword.value = '該当しない品目'; assert.deepEqual(visible(), []);
  });
}

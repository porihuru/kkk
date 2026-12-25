const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'js', name), 'utf8');
const pdf = name => ({name, size: 42, type: 'application/pdf'});

function editor(configure) {
  const fields = {};
  const listeners = {};
  const el = id => fields[id] ||= {id, value: '', style: {}, setAttribute() {}, getAttribute() { return null; }};
  const row = n => el('link-text-input-' + n).parentNode;
  for (let n = 1; n <= 5; n++) {
    const classes = new Set(['pdf-link-row']);
    const parent = {className: 'pdf-link-row', classList: {
      add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name)
    }};
    const input = el('pdf-file-input-' + n);
    el('link-text-input-' + n).parentNode = parent;
    input.parentNode = {className: 'pdf-drop-zone', parentNode: parent};
    input.className = 'pdf-file-input';
    input.type = 'file';
    input.tagName = 'INPUT';
    // Emulate a browser where input.files cannot be assigned by JavaScript.
    let files = [];
    Object.defineProperties(input, {
      files: {get: () => files},
      value: {get: () => files[0]?.name || '', set(v) { if (!v) files = []; }}
    });
    input.choose = file => { files = [file]; input.onchange(); };
  }
  el('announcement-form').reset = () => Object.values(fields).forEach(field => { field.value = ''; });
  el('category-input').value = 'NEW';
  el('status-input').value = '公告登録';
  el('garrison-input').value = '札幌';
  el('date-input').value = 'R8.10.6';
  const ctx = vm.createContext({
    document: {getElementById: el, getElementsByClassName: () => [],
      addEventListener: (type, handler) => { listeners[type] = handler; }},
    setTimeout: fn => fn(),
    FilenameGenerator: {generate: (options, ok) => ok({fileName: 'test.pdf'})},
    DataService: {
      getCurrentUser: () => ({id: '2', name: '担当者'}), isSharePoint: () => false, getPublicLinkUrl: url => url,
      getPublicationConfig: () => ({pdfRoot: 'R8/be', endedUrl: 'R8/4/end.pdf'}),
      operationMetadata: () => ({EditorId: '2'})
    }
  });
  if (configure) configure(ctx);
  vm.runInContext(read('publication-workflow.js'), ctx);
  vm.runInContext(read('app.js').replace('global.onload = start;', `
    activeFiscalYear = 'R8';
    filterAnnouncements = function () {
      if (!DataService.isSharePoint()) return;
      renderList('planned', plannedAnnouncements, new Date());
      renderList('published', allAnnouncements, new Date());
    };
    setupPdfFilename();
    setupPdfDropGuard();
    global.api = {
      file: pdfFileAt, save: saveAnnouncement, clear: clearForm, state: listState, saved: selectedPdfFiles,
      busy: function (value) { workflowBusy = value; },
      dirty: function () { return unsaved && formDirty; },
      sync: syncVirtualResultWork, result: beginResultWork, addition: beginAdditionWork,
      edit: beginEdit, refresh: filterAnnouncements, admin: function () { adminActive = true; }
    };`), ctx);
  const api = ctx.api;
  function openTask(kind, metadata = {}) {
    const source = api.state('published');
    source.announcements.push({ID:'10', AuthorId:'1', Garrison:'札幌', BidDate:'R8.10.6', ...metadata,
      PublicState: kind === 'result' ? '掲載終了' : '公告掲載中'});
    source.links.push({ID:'20', KokokuID:'10', Text:'米購入', URL:'R8/be/source.pdf'});
    if (kind === 'result') api.sync();
    else api.state('planned').announcements.push({ID:'11', WorkType:'ADDITION', SourceAnnouncementID:'10'});
    api[kind].call({getAttribute: () => api.state('planned').announcements[0].ID});
  }
  function drop(n, ...files) {
    let prevented = false;
    const event = {
      target: el('pdf-file-input-' + n), dataTransfer: {types: ['Files'], files},
      preventDefault() { prevented = true; }, stopPropagation() {}
    };
    row(n).ondrop(event);
    assert.ok(prevented, 'browser must not navigate to the dropped file');
    files.length = 0; // The drag data store is no longer readable after the handler.
  }
  return {el, row, drop, openTask, api, listeners};
}

test('missed file drops cannot open another page; HTML import and text drags still work', () => {
  const {el, listeners, row, api} = editor();
  function drag(type, id, types, files = []) {
    return {type, target: el(id), dataTransfer: {types, files}, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }};
  }
  const over = drag('dragover', 'link-text-input-1', {contains: t => t === 'Files'});
  row(1).ondragover(over);
  listeners.dragover(over);
  assert.equal(over.dataTransfer.dropEffect, 'copy');
  const missed = drag('drop', 'editor-title', ['Files'], [pdf('missed.pdf')]);
  listeners.drop(missed);
  assert.equal(missed.defaultPrevented, true);
  assert.equal(api.file(0), null);
  for (const id of ['html-file', 'published-check-file']) {
    const html = drag('drop', id, ['Files'], [{name: 'page.html'}]);
    listeners.drop(html);
    assert.equal(html.defaultPrevented, false);
  }
  const text = drag('drop', 'link-text-input-1', ['text/plain']);
  row(1).ondrop(text);
  listeners.drop(text);
  assert.equal(text.defaultPrevented, false);
});

test('drag feedback highlights only the active row and clears on leave or drop', () => {
  const {row, drop} = editor();
  const event = {dataTransfer: {types:['Files'], files:[]}, preventDefault() {}, stopPropagation() {}};
  row(2).ondragover(event);
  assert.equal(row(1).classList.contains('pdf-drop-active'), false);
  assert.equal(row(2).classList.contains('pdf-drop-active'), true);
  row(2).ondragleave(event);
  assert.equal(row(2).classList.contains('pdf-drop-active'), false);
  row(2).ondragover(event);
  drop(2, pdf('notice.pdf'));
  assert.equal(row(2).classList.contains('pdf-drop-active'), false);
});

test('a drop on row 2 alone reaches the correct saved link and resets the editor', () => {
  const {el, drop, api} = editor();
  const file = pdf('納入仕様書.PDF');
  el('link-text-input-2').value = '仕様書';
  drop(2, file);
  assert.equal(api.file(0), null);
  assert.equal(api.file(1), file);
  assert.equal(el('pdf-file-name-2').textContent, file.name);
  assert.equal(api.dirty(), true);
  api.save();
  const [link] = api.state('planned').links;
  assert.equal(link.URL, 'R8/be/test.pdf');
  assert.equal(api.saved['planned:' + link.ID], file);
  assert.equal(api.file(1), null);
  assert.notEqual(el('pdf-file-name-2').textContent, file.name);
});

test('invalid or multiple drops preserve the current PDF and destination', () => {
  const {el, drop, api} = editor();
  const first = pdf('original.pdf');
  el('link-text-input-1').value = '公告';
  drop(1, first);
  for (const files of [[], [{name: 'not.pdf.txt', size: 5}], [{name: 'empty.pdf', size: 0}], [pdf('a.pdf'), pdf('b.pdf')]]) {
    drop(1, ...files);
    assert.equal(api.file(0), first);
    assert.equal(el('pdf-file-name-1').textContent, first.name);
    assert.equal(el('link-url-input-1').value, 'R8/be/test.pdf');
  }
  el('pdf-file-input-1').choose({name: 'invalid.txt', size: 5});
  assert.equal(api.file(0), first);
  assert.equal(el('pdf-file-name-1').textContent, first.name);
  assert.equal(el('link-url-input-1').value, 'R8/be/test.pdf');
});

test('a PDF without a title blocks partial saving until the row is completed', () => {
  const {el, drop, api} = editor();
  el('link-text-input-1').value = '公告';
  const first = pdf('notice.pdf'), other = pdf('details.pdf');
  drop(1, first);
  drop(3, other);
  api.save();
  assert.match(el('form-message').textContent, /3行目.*品目/);
  assert.equal(api.state('planned').announcements.length, 0);
  assert.equal(api.file(0), first);
  assert.equal(api.file(2), other);
  const title = el('link-text-input-3');
  title.value = '仕様書';
  title.oninput();
  title.onblur();
  api.save();
  const links = api.state('planned').links;
  assert.equal(links.length, 2);
  assert.equal(api.saved['planned:' + links[0].ID], first);
  assert.equal(api.saved['planned:' + links[1].ID], other);
  assert.notEqual(links[0].URL, links[1].URL);
});

test('disabled or busy rows ignore drops; the native picker and drop can replace each other', () => {
  const {el, drop, api} = editor();
  const input = el('pdf-file-input-1');
  const first = pdf('drop.pdf'), second = pdf('picker.pdf');
  input.disabled = true;
  drop(1, first);
  input.disabled = false;
  api.busy(true);
  drop(1, first);
  api.busy(false);
  assert.equal(api.file(0), null);
  assert.equal(api.dirty(), false);
  drop(1, first);
  input.choose(second);
  assert.equal(api.file(0), second);
  drop(1, first);
  assert.equal(api.file(0), first);
  el('pdf-file-clear-1').onclick();
  assert.equal(api.file(0), null);
  drop(1, first);
  api.clear();
  assert.equal(api.file(0), null);
});

test('result work clears the dropped PDF and saves a replacement under the result name', () => {
  const {el, drop, openTask, api} = editor();
  openTask('result');
  drop(1, pdf('first.pdf'));
  assert.equal(el('link-url-input-1').value, 'R8/be/test_kk.pdf');
  el('pdf-file-clear-1').onclick();
  assert.equal(api.file(0), null);
  assert.equal(el('link-url-input-1').value, 'R8/4/end.pdf');
  const replacement = pdf('replacement.pdf');
  drop(1, replacement);
  api.save();
  const [link] = api.state('planned').links;
  assert.equal(link.URL, 'R8/be/test_kk.pdf');
  assert.equal(api.saved['planned:' + link.ID], replacement);
});

test('an addition saves the dropped file without replacing the published source', () => {
  const {el, drop, openTask, api} = editor();
  openTask('addition');
  const extra = pdf('extra.pdf');
  el('link-text-input-1').value = '追加品目';
  drop(1, extra);
  api.save();
  const [link] = api.state('planned').links;
  assert.equal(link.Text, '追加品目');
  assert.equal(api.saved['planned:' + link.ID], extra);
  assert.equal(api.state('published').links[0].URL, 'R8/be/source.pdf');
});

// Exercise the real edit/save handlers, DataService and table renderer. Pause one
// request so both the in-flight and error states can be inspected before retry.
function sharePointEditor(pauseAt) {
  const now = Date.parse('2026-12-24T15:02:48Z');
  const requests = [];
  let reject;
  function respond(step, ok, fail, result) {
    requests.push(step);
    if (step === pauseAt && !reject) reject = fail;
    else ok(result);
  }
  const form = editor(ctx => {
    ctx.Date = class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    };
    ctx.location = {href: 'https://example.invalid/kkk/index.html'};
    ctx.XMLHttpRequest = class {
      open(method, path) { assert.equal(method, 'GET'); assert.equal(path, 'config/config.txt'); }
      send() {
        this.responseText = 'DATA_MODE=SHAREPOINT\nANNOUNCEMENT_LIST=notices\nLINK_LIST=links\nSETTINGS_LIST=settings';
        this.readyState = 4; this.status = 200; this.onreadystatechange();
      }
    };
    ctx.SP = {
      init() {}, getCurrentUser: ok => ok({id: '2', name: '担当者'}), load: (list, cols, ok) => ok([]),
      checkVersion: (list, id, ok, fail) => respond('version', ok, fail),
      uploadNewFile: (dir, name, file, ok, fail) => respond('upload', ok, fail, {savedFileName: name}),
      add: (list, data, ok, fail) => respond(list, ok, fail, {Id: 200 + requests.length}),
      update: (list, id, data, ok, fail) => respond(list, ok, fail, {Id: id})
    };
    vm.runInContext(read('data-service.js'), ctx);
    ctx.DataService.load(() => {}, assert.fail);
    ctx.DataService.getPublicLinkUrl = url => url;
  });
  function cells(table = 'planned-announcement-list') {
    return Array.from(form.el(table).innerHTML.matchAll(/<td class="(?:author|operation-date)-cell">([^<]*)<\/td>/g), m => m[1]);
  }
  function failAndRetry(checkPending) {
    const {el, api} = form;
    assert.equal(typeof reject, 'function', el('form-message').textContent);
    if (pauseAt === 'version') assert.deepEqual(requests, ['version'], 'validate the announcement before changing links');
    if (pauseAt === 'notices') assert.ok(requests.includes('links'), 'commit an edit only after saving its links');
    checkPending();
    reject({status: 412});
    assert.equal(el('retry-save').disabled, false);
    api.refresh(); // Repaint from in-memory data, not just the previous DOM.
    checkPending();
    el('save-progress-retry').onclick();
    assert.match(el('form-message').textContent, /保存しました/);
    assert.equal(el('retry-save').disabled, true);
    assert.equal(requests.filter(step => step === pauseAt).length, 2);
  }
  return {...form, cells, failAndRetry};
}

for (const step of ['upload', 'version', 'notices', 'links']) {
  test('editing an announcement keeps the previous audit cells until retry succeeds: ' + step, () => {
    const {api, el, drop, cells, failAndRetry} = sharePointEditor(step);
    const planned = api.state('planned');
    const author = step === 'notices' ? {AuthorId: '1', AuthorName: '元投稿者'} : {AuthorId: '2', AuthorName: '担当者'};
    if (step === 'notices') api.admin(); // Editing someone else's notice must not change its original author.
    planned.announcements.push({
      Id: 10, ID: '10', Garrison: '札幌', FiscalYear: 'R8', BidDate: 'R8.10.6', Status: '公告登録', Category: 'NEW',
      ...author, Created: '2026-09-12T23:30:08Z',
      EditorId: '3', EditorName: '前任者', Modified: '2026-12-24T15:02:05Z', OperationDate: '2026-12-24T15:02:05Z'
    });
    planned.links.push({Id: 20, ID: '20', KokokuID: '10', Text: '米購入', URL: 'R8/be/source.pdf', Type: '公告'});
    api.refresh();
    const before = cells();
    assert.deepEqual(before, ['前任者', '2026/12/25 00:02:05', author.AuthorName, '2026/09/13 08:30:08']);
    api.edit.call({getAttribute: key => key === 'data-list' ? 'planned' : '10'});
    if (step === 'upload') drop(1, pdf('replacement.pdf'));
    if (step === 'notices' || step === 'version') el('remarks-input').value = '備考変更';
    if (step === 'links') el('link-text-input-1').value = '米購入（修正）';
    api.save();
    failAndRetry(() => assert.deepEqual(cells(), before));
    assert.deepEqual(cells(), ['担当者', '2026/12/25 00:02:48', ...before.slice(2)]);
  });
}

for (const kind of ['result', 'addition']) {
  test(kind + ': a failed link save does not commit the new operator or change the source notice', () => {
    const {api, el, drop, openTask, cells, failAndRetry} = sharePointEditor('links');
    openTask(kind, {
      AuthorName: '元投稿者', Created: '2026-09-12T23:30:08Z', EditorName: '前任者', Modified: '2026-12-24T15:02:05Z'
    });
    if (kind === 'addition') Object.assign(api.state('planned').announcements[0], {
      EditorName: '管理者', Modified: '2026-12-24T15:02:12Z'
    });
    api.refresh();
    const before = cells(), source = cells('announcement-list');
    assert.equal(before[0], kind === 'result' ? '前任者' : '管理者');
    if (kind === 'addition') el('link-text-input-1').value = '追加品目';
    drop(1, pdf('new.pdf'));
    api.save();
    failAndRetry(() => assert.deepEqual(cells(), before));
    assert.deepEqual(cells(), ['担当者', '2026/12/25 00:02:48', ...source.slice(2)]);
    assert.deepEqual(cells('announcement-list'), source);
  });
}

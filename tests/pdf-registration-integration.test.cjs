const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const folders = { KOKOKU: 'be', KOUJI: 'kouji', OP: 'op', KOBO: 'kobo' };

// Run both the app's save sequence and its DataService adapter. Only SharePoint,
// the config request and the visual refresh are mocked; no network requests occur.
function harness(database, mode = 'SHAREPOINT') {
  const writes = [], uploads = [], message = {}, retry = {};
  const config = [`DATA_MODE=${mode}`, 'DEFAULT_DATABASE=KOKOKU', 'ACTIVE_FISCAL_YEAR=R8',
    ...Object.entries(folders).flatMap(([key, folder]) => [
      `DB_${key}_PDF_LIBRARY=/test-storage/R8/${folder}`, `DB_${key}_ANNOUNCEMENT_LIST=notices-${key}`,
      `DB_${key}_LINK_LIST=links-${key}`, `DB_${key}_SETTINGS_LIST=settings-${key}`
    ])].join('\n');
  let nextId = 200;
  function write(op, list, id, data, success) {
    writes.push({ op, list, id, data: { ...data } });
    success({ Id: id });
  }
  const ctx = {
    document: { getElementById: id => ({ 'form-message': message, 'retry-save': retry }[id] || null) },
    XMLHttpRequest: class {
      open(method, url) { assert.equal(method, 'GET'); assert.equal(url, 'config/config.txt'); }
      send() { Object.assign(this, { responseText: config, readyState: 4, status: 200 }); this.onreadystatechange(); }
    },
    CsvData: { load: success => success({}) },
    SP: {
      init() {}, getCurrentUser: success => success({ id: '1', name: 'test' }), load: (name, columns, ok) => ok([]),
      checkVersion(list, id, ok) { ok(); },
      add: (list, data, ok) => write('add', list, ++nextId, data, ok),
      update: (list, id, data, ok) => write('update', list, id, data, ok),
      uploadNewFile(folder, name, file, ok) {
        uploads.push({ folder, name, file });
        ok({ savedFileName: name.replace(/\.pdf$/, '_3.pdf') });
      },
      uploadFile() { assert.fail('registration must not call the overwriting upload API'); }
    }
  };
  vm.createContext(ctx);
  vm.runInContext(read('js/data-service.js'), ctx);
  ctx.DataService.setDatabase(database);
  ctx.DataService.load(() => {}, assert.fail);
  vm.runInContext(read('js/publication-workflow.js'), ctx);
  vm.runInContext(read('js/app.js').replace('global.onload = start;', `
    filterAnnouncements = renderDeletedAnnouncements = function () {};
    global.persist = persistAnnouncement; global.onload = start; global.state = listState;
    global.removeNotice = deleteAnnouncement;
    global.setAdminYear = function (year) { adminActive = true; activeFiscalYear = year; };
  `), ctx);
  return { ctx, uploads, writes, message, retry };
}

function savedWithLinks(writes, db, isNew, count) {
  const expected = isNew ? [['add', 'notices-' + db]] : [];
  for (let i = 0; i < count; i++) expected.push([isNew ? 'add' : 'update', 'links-' + db]);
  // The final announcement update, not the provisional ID allocation, commits the audit record.
  expected.push(['update', 'notices-' + db]);
  assert.deepEqual(writes.map(w => [w.op, w.list]), expected);
  const confirmed = writes.at(-1);
  const notice = isNew ? writes[0] : confirmed;
  assert.equal(confirmed.id, notice.id);
  assert.ok(confirmed.data.OperationDate);
  if (isNew) assert.notEqual(notice.data.OperationDate, confirmed.data.OperationDate);
  const links = writes.slice(isNew ? 1 : 0, -1);
  for (const link of links) assert.equal(link.data.KokokuID, String(notice.id));
  return {notice, links};
}

for (const [kind, db, work, isNew] of [
  ['planned', 'KOKOKU', '', true], ['published', 'OP', '', false],
  ['planned', 'KOUJI', 'RESULT', true], ['planned', 'KOBO', 'ADDITION', false]
]) {
  test(`${kind}/${db}/${work || 'notice'} saves the assigned PDF name and leaves unselected files alone`, () => {
    const { ctx, uploads, writes, message } = harness(db);
    const item = { ID: '19', FiscalYear: 'R9', BidDate: 'R9.7.1', WorkType: work };
    if (!isNew) item.Id = 19;
    const name = work === 'RESULT' ? 'notice_kk.pdf' : 'notice.pdf';
    const dir = `R9/${folders[db]}/`;
    const file = { name: 'original-on-disk.pdf', size: 12 };
    const links = [name, 'untouched.pdf'].map((n, i) => ({ ID: String(30 + i), KokokuID: '19',
      Text: `品目${i + 1}`, FileName: n, URL: dir + n, Type: work === 'RESULT' ? '結果' : '公告',
      ...(!isNew ? { Id: 30 + i } : {}) }));
    ctx.persist(kind, item, links, isNew, { [`${kind}:30`]: file }, []);
    assert.match(message.textContent, /保存しました/, message.textContent);
    assert.deepEqual(uploads, [{ folder: '/test-storage/' + dir.slice(0, -1), name, file }]);
    const saved = savedWithLinks(writes, db, isNew, 2);
    assert.equal(saved.notice.data.ListKind, kind);
    const assigned = name.replace(/\.pdf$/, '_3.pdf');
    for (const [i, expected] of [assigned, 'untouched.pdf'].entries()) {
      assert.equal(links[i].FileName, expected); assert.equal(links[i].URL, dir + expected);
      assert.equal(saved.links[i].data.FileName, expected); assert.equal(saved.links[i].data.URL, dir + expected);
    }
  });
}

test('CSV mode does not call the SharePoint upload or list APIs', () => {
  const { ctx, writes, uploads } = harness('OP', 'CSV');
  const file = { name: 'notice.pdf', size: 12 };
  let completed = false;
  ctx.DataService.uploadPdf(file, file.name, () => { completed = true; }, assert.fail, '公告PDF', 'R9');
  const link = { ID: '30', KokokuID: '19', FileName: file.name, URL: 'R9/op/notice.pdf' };
  ctx.persist('planned', { ID: '19', FiscalYear: 'R9' }, [link], true, { 'planned:30': file }, []);
  assert.equal(completed, true);
  assert.equal(link.URL, 'R9/op/notice.pdf');
  assert.deepEqual(uploads, []); assert.deepEqual(writes, []);
});

function initRetryButton(ctx, message, retry) {
  // Use the real retry button created by start(); do not initialize unrelated page controls.
  const stop = new Error('retry button initialized');
  ctx.document.createElement = tag => { assert.equal(tag, 'button'); return retry; };
  message.parentNode = { appendChild: el => assert.equal(el, retry) };
  ctx.document.addEventListener = type => { assert.equal(type, 'change'); throw stop; };
  assert.throws(() => ctx.onload(), e => e === stop);
  assert.equal(retry.textContent, '再保存');
}

test('new notice reloads with an unconfirmed audit until its links and final update succeed', () => {
  const { ctx, writes, message, retry } = harness('OP');
  initRetryButton(ctx, message, retry);
  const add = ctx.SP.add;
  ctx.SP.add = (list, data, ok, fail) => {
    if (list !== 'links-OP') return add(list, data, ok, fail);
    ctx.SP.add = add;
    fail({status: 503});
  };
  const item = { ID: '19', FiscalYear: 'R8', BidDate: 'R8.10.6' };
  const link = { ID: '30', KokokuID: '19', Text: '米', FileName: 'notice.pdf', URL: 'R8/op/notice.pdf' };
  ctx.state('planned').announcements.push(item);
  ctx.persist('planned', item, [link], true, {}, []);
  function readBack() {
    // Another session sees server-generated Editor/Modified on every write, even a provisional add.
    const reader = harness('OP').ctx;
    const row = {ID: item.ID, Id: item.Id, EditorId: '9', EditorName: '管理者', Modified: '2026-12-25T01:02:03Z'};
    for (const w of writes) if (w.list === 'notices-OP') Object.assign(row, w.data);
    reader.SP.load = (list, cols, ok) => ok(list === 'notices-OP' ? [row] : []);
    let result;
    reader.DataService.load(data => { result = data.announcements[0]; }, assert.fail);
    return [result.EditorId, result.EditorName, result.OperationDate, result.Modified];
  }
  assert.equal(retry.disabled, false);
  assert.deepEqual(writes.map(w => w.list), ['notices-OP']);
  assert.deepEqual(readBack(), ['', '', '', '']);
  retry.onclick();
  assert.match(message.textContent, /保存しました/);
  savedWithLinks(writes, 'OP', true, 1);
  assert.ok(item.OperationDate);
  assert.deepEqual(readBack(), ['1', 'test', item.OperationDate, item.OperationDate]);
});

test('再保存 after a suffixed PDF was uploaded resumes check-in on that file without a second upload', () => {
  const { ctx, writes, message, retry } = harness('OP');
  initRetryButton(ctx, message, retry);

  const uploads = [], checks = [], serviceCalls = [];
  const name = 'notice.pdf', savedFileName = 'notice_3.pdf', folder = '/test-storage/R9/op';
  const file = { name: 'new-source.pdf', size: 20 };
  const uploadPdf = ctx.DataService.uploadPdf;
  ctx.DataService.uploadPdf = function (...args) {
    serviceCalls.push(args[1]); return uploadPdf.apply(this, args);
  };
  ctx.SP.uploadNewFile = (dir, requested, selected, ok, fail) => {
    uploads.push({ dir, requested, selected });
    fail({ uploaded: true, savedFileName, retryCheckIn(confirmed, rejected) {
      assert.equal(typeof rejected, 'function'); checks.push(dir + '/' + savedFileName);
      confirmed({ savedFileName });
    } });
  };
  const link = { ID: '32', KokokuID: '19', FileName: name, URL: 'R9/op/' + name };
  ctx.persist('planned', { ID: '19', FiscalYear: 'R9' }, [link], true, { 'planned:32': file }, []);
  assert.equal(retry.disabled, false); assert.deepEqual(writes, []); assert.deepEqual(checks, []);
  retry.onclick();
  assert.deepEqual(serviceCalls, [name]); assert.deepEqual(uploads, [{ dir: folder, requested: name, selected: file }]);
  assert.deepEqual(checks, [folder + '/' + savedFileName]);
  const saved = savedWithLinks(writes, 'OP', true, 1);
  assert.equal(link.FileName, savedFileName); assert.equal(link.URL, 'R9/op/' + savedFileName);
  assert.equal(saved.links[0].data.FileName, link.FileName); assert.equal(saved.links[0].data.URL, link.URL);
  assert.equal(retry.disabled, true); assert.match(message.textContent, /保存しました/);
});

for (const kind of ['planned', 'published']) {
  test(`${kind}: deleting then re-registering preserves the orphan and skips a logically reserved suffix`, () => {
    const { ctx, writes, message } = harness('OP');
    const removed = [], probed = [], added = [], dir = '/test-storage/R9/op';
    const files = new Map([[dir + '/notice.pdf', 'old document']]);
    const listAdapter = ctx.SP;
    vm.runInContext(read('js/sp.js'), ctx); // Exercise the real targeted-probe / suffix algorithm.
    Object.assign(ctx.SP, { api: '/test-api', add: listAdapter.add, update: listAdapter.update,
      remove(list, id, ok) { removed.push([list, id]); ok(); },
      uploadFile(folder, name, file, ok, fail, overwrite) {
        assert.equal(overwrite, false); const key = folder + '/' + name;
        assert.equal(files.has(key), false); added.push(key); files.set(key, file.content); ok({ savedFileName: name });
      }
    });
    ctx.XMLHttpRequest = class {
      open(method, url) {
        assert.equal(method, 'GET');
        const m = /^\/test-api\/web\/GetFolderByServerRelativeUrl\('([^']+)'\)\/Files\/getbyurl\('([^']+)'\)\?/.exec(url);
        assert.ok(m, url); this.name = m[2]; this.key = m[1] + '/' + this.name;
      }
      setRequestHeader() {}
      send() {
        probed.push(this.key); this.status = files.has(this.key) ? 200 : 404;
        this.readyState = 4; this.responseText = this.status === 200 ? JSON.stringify({ d: { Name: this.name } }) : '';
        this.onreadystatechange();
      }
    };
    ctx.window = { confirm: () => true }; ctx.setAdminYear('R9');
    const state = ctx.state(kind), opposite = ctx.state(kind === 'planned' ? 'published' : 'planned');
    const item = { ID: '19', Id: 19, FiscalYear: 'R9' };
    const orphanLink = { ID: '30', Id: 30, KokokuID: '19', FileName: 'notice.pdf', URL: 'R9/op/notice.pdf' };
    state.announcements.push(item); state.links.push(orphanLink);
    // Imported links can reserve a path even if its library file is absent. A different folder must not reserve it.
    opposite.links.push({ KokokuID: '80', URL: 'nafin/R9/op/NOTICE_2.PDF' }, { KokokuID: '81', URL: 'R9/be/notice_3.pdf' });
    ctx.removeNotice.call({ getAttribute: key => ({ 'data-id': item.ID, 'data-list': kind })[key] });
    assert.deepEqual(removed, [['links-OP', 30], ['notices-OP', 19]]);
    assert.equal(state.announcements.length, 0); assert.equal(state.links.length, 0);
    assert.equal(files.get(dir + '/notice.pdf'), 'old document');
    const file = { name: 'new.pdf', size: 12, content: 'new document' };
    const link = { ID: '33', KokokuID: '21', FileName: 'notice.pdf', URL: 'R9/op/notice.pdf' };
    ctx.persist(kind, { ID: '21', FiscalYear: 'R9' }, [link], true, { [`${kind}:33`]: file }, []);
    assert.match(message.textContent, /保存しました/, message.textContent);
    assert.deepEqual(probed, [dir + '/notice.pdf', dir + '/notice_3.pdf']);
    assert.deepEqual(added, [dir + '/notice_3.pdf']);
    assert.deepEqual([...files], [[dir + '/notice.pdf', 'old document'], [dir + '/notice_3.pdf', 'new document']]);
    const saved = savedWithLinks(writes, 'OP', true, 1);
    assert.equal(saved.notice.data.ListKind, kind);
    assert.equal(saved.links[0].data.FileName, 'notice_3.pdf'); assert.equal(saved.links[0].data.URL, 'R9/op/notice_3.pdf');
  });
}

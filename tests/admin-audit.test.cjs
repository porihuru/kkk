const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const databases = ['KOKOKU', 'OP', 'KOBO', 'KOUJI'];
const read = name => fs.readFileSync('js/' + name + '.js', 'utf8');

test('SharePoint wire round trip keeps business fields separate from system fields and enforces ETags', () => {
  const writes = [];
  let editor = {Id: 7, Title: '担当 | 甲'}, tag = '"1"', observedTag = tag;
  const row = {Id: 1, AuthorId: 5, Author: {Title: '投稿者'}, Created: '2026-09-30T23:45:01Z'};
  const ctx = vm.createContext({XMLHttpRequest: class {
    open(method, url) { this.method = method; this.url = decodeURIComponent(url); this.headers = {}; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    getResponseHeader(k) { return k === 'ETag' ? tag : null; }
    send(body) {
      const url = this.url;
      let data;
      if (url === 'config/config.txt') this.responseText = 'WEB_ROOT=/test\nDATA_MODE=SHAREPOINT\nANNOUNCEMENT_LIST=notices';
      else if (url.includes('currentuser')) data = editor;
      else if (url.includes('/fields?')) data = {results: ['operationdate','Id','sortorder'].map(InternalName => ({InternalName}))};
      else if (url.includes('ListItemEntityTypeFullName')) data = {ListItemEntityTypeFullName:'SP.Data.Test'};
      else if (url.includes('contextinfo')) data = {GetContextWebInformation:{FormDigestValue:'test',FormDigestTimeoutSeconds:1800}};
      else if (this.method === 'GET' && url.includes('/items(1)')) {
        assert.equal(this.headers['Cache-Control'],'no-cache');
        data = {Id:1, __metadata:{etag:observedTag}};
      } else if (this.method === 'GET') {
        const notice = url.includes("getbytitle('notices')");
        if (notice) assert.match(url,/operationdate/);
        data = {results: notice ? [{...row,__metadata:{etag:tag}}] : []};
      } else {
        const patch = JSON.parse(body);
        if (url.includes('/items(1)')) assert.equal(this.headers['IF-MATCH'],tag);
        writes.push(patch);
        tag = '"' + (writes.length + 1) + '"';
        Object.assign(row,patch,{EditorId:editor.Id,Editor:{Title:editor.Title},Modified:'2026-12-31T00:00:00Z'});
        data = {Id:1}; // Creation returns the ETag only in the response header.
      }
      if (data) this.responseText = JSON.stringify({d:data});
      this.status = 200; this.readyState = 4; this.onreadystatechange();
    }
  }});
  for (const name of ['sp','data-service']) vm.runInContext(read(name), ctx);
  const service = ctx.DataService;
  function load() {
    let notice;
    service.load(data => {notice = data.announcements[0];},assert.fail);
    return notice;
  }
  const initial = load();
  service.checkAnnouncementVersion(initial, () => {}, assert.fail);
  observedTag = '"99"';
  let conflict;
  service.checkAnnouncementVersion(initial,assert.fail,e => {conflict=e.status;});
  assert.equal(conflict,412);
  assert.equal(writes.length,0);
  let stamp;
  service.update('announcements',1,{Remarks:'修正'},(result,meta)=>{stamp=meta.OperationDate;},assert.fail);
  assert.equal(writes[0].operationdate,stamp+'|op1|7|担当 | 甲');
  assert.deepEqual(Object.keys(writes[0]).sort(),['__metadata','operationdate','remarks']);
  editor = {Id:9,Title:'管理者'};
  const edited = load();
  service.saveMaintenance(edited,{Sort:'4'},()=>{},assert.fail);
  assert.deepEqual(Object.keys(writes[1]).sort(),['__metadata','sortorder']);
  const after = load();
  assert.equal(row.EditorId,9);
  assert.equal(after.EditorName,'担当 | 甲');
  assert.equal(after.OperationDate,stamp);
  assert.equal(after.AuthorId,5);
  assert.equal(after.Created,'2026-09-30T23:45:01Z');
  editor = {Id:10,Title:'長'.repeat(255)};
  load();
  service.add('announcements',{Status:'公告登録'},()=>{},assert.fail,{});
  service.update('announcements',1,{},()=>{},assert.fail);
  assert.ok(writes[3].operationdate.length <= 255);
  assert.equal(load().EditorId,'10');
});

function notices(db) {
  return ['1', '2', '3'].map(ID => {
    const time = '2026-09-30T22:02:0' + ID + '.000Z';
    return {
      ID, ListKind: 'published', Sort: ID, BidDate: 'R8.10.' + ID,
      Status: ID === '1' ? '公開待ち' : '公告反映済', PublicState: '公告掲載中',
      AuthorId: '8', AuthorName: '投稿者', Created: '2026-09-12T23:30:01.000Z',
      EditorId: ID, EditorName: db + '担当' + ID, Modified: time,
      OperationDate: ID === '2' ? '' : time
    };
  });
}

function fixture(mode) {
  const records = Object.fromEntries(databases.map(db => [db, notices(db)]));
  // Old SharePoint notices may contain stale custom timestamps. The built-in
  // editor/time pair shown before the first admin write must survive it.
  if (mode === 'SHAREPOINT') records.KOUJI[2].OperationDate = '2026-09-14T05:00:00Z';
  const config = ['DATA_MODE=' + mode, 'SETTINGS_LIST=settings', 'LINK_LIST=links',
    ...databases.map(db => 'DB_' + db + '_ANNOUNCEMENT_LIST=' + db)].join('\n');
  const elements = {};
  const el = id => elements[id] ||= { style: {} };
  const ctx = vm.createContext({
    document: { getElementById: el, getElementsByClassName: () => [] },
    XMLHttpRequest: class {
      open(method, url) { assert.equal(url, 'config/config.txt'); }
      send() { Object.assign(this, { status: 200, readyState: 4, responseText: config }); this.onreadystatechange(); }
    },
    SP: {
      init() {},
      getCurrentUser: ok => ok({id: '99', name: '管理者'}),
      load(list, columns, ok) {
        if (records[list]) assert.ok(columns.includes('OperationDate'));
        ok((records[list] || []).map(row => ({ ...row })));
      },
      update(list, id, patch, ok) {
        // SharePoint changes the built-in editor and time on every MERGE.
        for (const key of ['EditorId', 'EditorName', 'Modified', 'AuthorId', 'AuthorName', 'Created']) {
          assert.ok(!(key in patch), 'must not write the built-in ' + key);
        }
        const row = records[list].find(item => item.ID === String(id));
        Object.assign(row, patch, {EditorId: '99', EditorName: '管理者', Modified: '2026-12-25T00:05:30Z'});
        ok();
      }
    },
    HtmlImport: {readFile: (file, ok) => ok(file), parse: data => data},
    HtmlExport: {create: () => ''},
    ZipPreview: {open: (name, files, full, yes) => yes()},
    ZipExport: {create: (files, ok) => ok({})}
  });
  for (const name of ['csv-data', 'data-service', 'publication-workflow']) vm.runInContext(read(name), ctx);
  ctx.CsvData.load = (ok, fail, paths) => ok({
    publishedAnnouncements: records[paths.key].map(row => ({ ...row })),
    announcements: [], links: [], publishedLinks: [], settings: []
  });
  vm.runInContext(read('app').replace('global.onload = start;', `
    adminActive = true; activeFiscalYear = 'R8';
    filterAnnouncements = downloadBlob = function () {};
    downloadCsv = function (name, csv) { global.csv = csv; };
    global.install = function (data) { allAnnouncements = data.publishedAnnouncements; };
    global.show = function () { renderList('published', allAnnouncements); };
    global.rows = function () { return allAnnouncements; };
    global.move = moveAnnouncementOrder; global.verify = verifyPublication;
    global.zip = exportZip; global.exportRows = exportAnnouncements;
  `), ctx);
  const load = db => {
    ctx.DataService.setDatabase(db);
    ctx.DataService.load(ctx.install, assert.fail);
  };
  load('KOUJI');
  function check(db) {
    ctx.show();
    const rows = el('announcement-list').innerHTML.match(/<tr>.*?<\/tr>/gs);
    assert.equal(rows.length, 3);
    for (const row of rows) {
      const id = row.match(/管理ID: (\d+)/)[1];
      const cells = Array.from(row.matchAll(/<td class="(?:author|operation-date)-cell">([^<]*)<\/td>/g), m => m[1]);
      assert.equal(cells[0], db + '担当' + id);
      assert.equal(cells[1], '2026/10/01 07:02:0' + id);
      assert.equal(cells[2], '投稿者');
      assert.equal(cells[3], '2026/09/13 08:30:01');
    }
  }
  return {ctx, el, records, load, check};
}

for (const mode of ['SHAREPOINT', 'CSV']) {
  for (const action of ['sort', 'verify', 'zip']) {
    test(mode + ' ' + action + ' preserves the last operator and operation time by row', () => {
      const {ctx, el, records, load, check} = fixture(mode);
      function sort() {
        ctx.move.call({className: 'order-down-button', getAttribute: key => key === 'data-list' ? 'published' : '1'});
        assert.deepEqual(Array.from(ctx.rows(), r => r.ID), ['2', '1', '3']);
        if (mode === 'SHAREPOINT') assert.equal(records.KOUJI[0].Sort, '2');
      }
      function verify() {
        el('published-check-file').files = [{announcements: ctx.rows().map(row => ({...row})), links: []}];
        ctx.verify();
        assert.ok(ctx.rows().every(r => !!r.VerifiedAt));
        if (mode === 'SHAREPOINT') assert.ok(records.KOUJI.every(r => !!r.VerifiedAt));
      }
      if (action === 'sort') sort();
      else if (action === 'verify') verify();
      else {
        ctx.zip(false);
        assert.equal(ctx.rows()[0].Status, '公告反映済');
      }
      check('KOUJI');
      if (mode === 'SHAREPOINT') {
        // Finish on the active construction list for the second action below.
        for (const db of action === 'zip' ? databases : ['KOUJI']) {
          if (action === 'zip') assert.equal(records[db][0].Status, '公告反映済');
          load(db);
          check(db);
        }
        // A second admin action must not pick up the previous MERGE's Editor/Modified.
        if (action === 'verify') sort();
        else verify();
        load('KOUJI');
        check('KOUJI');
      } else {
        ctx.exportRows();
        ctx.install({publishedAnnouncements: ctx.CsvData.parse(ctx.csv)});
        check('KOUJI');
      }
    });
  }
}

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const code = fs.readFileSync(path.join(__dirname, '../js/sp.js'), 'utf8');
const folder = '/site/Documents/nafin/R8/op';

// Exercise the real SP methods against a small, strict fake REST endpoint.
// No endpoint for enumerating folders/files exists in this fake.
function store(initial = {}, override = () => {}) {
  const objects = new Map(Object.entries(initial)), calls = [];
  const c = { window:{location:{pathname:'/site/app/index.html'}}, setTimeout(fn) { fn(); } };
  c.FileReader = function () {};
  c.FileReader.prototype.readAsArrayBuffer = function (file) { this.result = file.bytes; this.onload(); };
  c.XMLHttpRequest = function () {
    const headers = {};
    this.open = (method, url) => { this.method = method; this.url = url; };
    this.setRequestHeader = (key, value) => { headers[key] = value; };
    this.send = (bytes) => {
      let parts = /\/Files\/(?:getbyurl\('|add\(url=')([^']+)'/.exec(this.url);
      const name = parts && parts[1];
      if (name) assert(this.url.includes("GetFolderByServerRelativeUrl('" + folder + "')"));
      const op = this.url.includes('?$select=Name') ? 'probe' : this.url.includes('/Files/add(') ? 'add' :
        this.url.includes('?$select=CheckOutType') ? 'state' : this.url.includes('/ParentList?') ? 'minor' :
        this.url.includes('/CheckIn(') ? 'checkin' : this.url.endsWith('/contextinfo') ? 'digest' : null;
      assert(op, 'unexpected or unbounded REST call: ' + this.url);
      if (op === 'probe') assert.equal(headers['Cache-Control'], 'no-cache');
      if (op === 'add') assert.match(this.url, /overwrite=false\)/);
      calls.push({ op, name, headers, method:this.method, bytes });
      const overrideResult = override(op, name, objects, calls);
      let result = overrideResult;
      if (!result) {
        if (op === 'probe') result = objects.has(name) ? {d:{Name:name}} : {status:404};
        if (op === 'add') {
          assert(!objects.has(name), 'never overwrite an existing PDF');
          objects.set(name, bytes); result = {d:{}};
        }
        if (op === 'state') result = {d:{CheckOutType:2}};
        if (op === 'minor') result = {d:{EnableMinorVersions:false}};
        if (op === 'digest') result = {d:{GetContextWebInformation:{FormDigestValue:'fresh', FormDigestTimeoutSeconds:1800}}};
        if (op === 'checkin') result = {d:{}};
      }
      this.status = result.status || 200;
      this.responseText = result.text === undefined ? JSON.stringify(result) : result.text;
      this.readyState = 4; this.onreadystatechange();
    };
  };
  vm.createContext(c); vm.runInContext(code, c);
  c.SP.init('/site'); c.SP.digest = 'initial'; c.SP.digestExpire = Date.now() + 60000;
  function save(name, bytes = 'ours', isReserved) {
    const outcome = {};
    c.SP.uploadNewFile(folder, name, {name:'source.pdf',bytes},
      result => { outcome.name = result.savedFileName; }, error => { outcome.error = error; }, isReserved);
    return outcome;
  }
  return { save, objects, calls };
}

test('vacant candidate costs exactly one name GET; orphaned candidates are skipped without binary POST', () => {
  const s = store({'notice.pdf':'orphan after deletion', 'notice_2.pdf':'second file'});
  assert.equal(s.save('notice.pdf').name, 'notice_3.pdf');
  assert.deepEqual(s.calls.map(c => [c.op, c.name]), [
    ['probe','notice.pdf'], ['probe','notice_2.pdf'], ['probe','notice_3.pdf'],
    ['add','notice_3.pdf'], ['state','notice_3.pdf']
  ]);
  assert.deepEqual([...s.objects.values()], ['orphan after deletion','second file','ours']);
  s.calls.length = 0;
  assert.equal(s.save('other.pdf').name, 'other.pdf');
  assert.deepEqual(s.calls.map(c => c.op), ['probe','add','state']);
});

test('10,000 unrelated PDFs do not increase the number of requests made by the app', () => {
  const s = store();
  for (let i = 0; i < 10000; i++) s.objects.set('archive-' + i + '.pdf', 'old');
  assert.equal(s.save('notice.pdf').name, 'notice.pdf');
  assert.deepEqual(s.calls.map(c => c.op), ['probe','add','state']);
  s.calls.length = 0;
  assert.equal(s.save('notice.pdf', 'new').name, 'notice_2.pdf');
  assert.deepEqual(s.calls.map(c => c.op), ['probe','probe','add','state']);
  assert.equal(s.objects.get('notice.pdf'), 'ours');
});

test('continues an already numbered result at the same suffix level', () => {
  const s = store({'notice_kk_2.pdf':'old result', 'notice_kk_3.pdf':'third'});
  assert.equal(s.save('notice_kk_2.pdf').name, 'notice_kk_4.pdf');
  assert.deepEqual(s.calls.filter(c => c.op === 'probe').map(c => c.name), ['notice_kk_2.pdf','notice_kk_3.pdf','notice_kk_4.pdf']);
});

test('fallback does not query or take a URL reserved by a different link without a file', () => {
  const s = store({'name_kk.pdf':'orphan'});
  const decisions = [];
  assert.equal(s.save('name_kk.pdf','ours', name => {
    decisions.push(name); return name === 'name_kk_2.pdf';
  }).name, 'name_kk_3.pdf');
  assert.deepEqual(decisions, ['name_kk_2.pdf','name_kk_3.pdf']);
  assert.deepEqual(s.calls.filter(c => c.op === 'probe').map(c => c.name), ['name_kk.pdf','name_kk_3.pdf']);
});

test('atomic race: only a confirmed conflicting destination causes another candidate to be tried', () => {
  for (const code of [409, 423, 500]) {
    const s = store({}, (op, name, objects) => {
      if (op === 'add' && name === 'notice.pdf') {
        objects.set(name, 'concurrent writer'); return {status:code,text:code === 500 ? '-2130575257' : 'conflict'};
      }
    });
    assert.equal(s.save('notice.pdf').name, 'notice_2.pdf');
    assert.equal(s.objects.get('notice.pdf'),'concurrent writer');
    assert.equal(s.objects.get('notice_2.pdf'),'ours');
  }
});

test('unrelated API, permission, folder, lock, and check-in errors are not treated as same-name files', () => {
  for (const code of [403, 404, 409, 413, 423, 500]) {
    const s = store({}, (op) => op === 'add' ? {status:code,text:'unrelated problem'} : null);
    assert.equal(s.save('notice.pdf').error.status, code);
    assert(!s.calls.some(c => c.name === 'notice_2.pdf'));
  }
  for (const reply of [{status:403}, {text:'login page with status 200'}]) {
    const s = store({}, (op) => op === 'probe' ? reply : null);
    assert(s.save('notice.pdf').error);
    assert.equal(s.calls.length,1);
  }
});

test('stop after a bounded number of candidates without uploading a PDF', () => {
  const s = store({}, (op,name) => op === 'probe' ? {d:{Name:name}} : null);
  assert.equal(s.save('busy_kk_2.pdf').error.status,409);
  assert.equal(s.calls.length,100);
  assert.equal(s.calls[99].name,'busy_kk_101.pdf');
  assert.equal(s.objects.size,0);
});

test('retry after a partial save refreshes digest and resumes only the already-created exact file', () => {
  let mode = 'initial', checkedIn = false;
  const s = store({'result_kk.pdf':'orphan'}, (op, name) => {
    if (op === 'state') return {d:{CheckOutType:checkedIn ? 2 : 0}};
    if (op === 'digest' && mode === 'failed refresh') return {status:403};
    if (op === 'checkin') {
      assert.equal(name,'result_kk_2.pdf');
      if (mode === 'initial') return {status:409,text:'lock, not a filename collision'};
      checkedIn = true;
    }
  });
  let failure = s.save('result_kk.pdf').error;
  assert.equal(failure.uploaded,true); assert.equal(failure.savedFileName,'result_kk_2.pdf');
  assert.equal(s.calls.filter(c => c.op === 'add').length,1);
  mode = 'failed refresh';
  failure.retryCheckIn(assert.fail, e => { failure = e; });
  assert.equal(failure.uploaded,true); assert.equal(failure.status,403);
  assert.equal(failure.savedFileName,'result_kk_2.pdf');
  mode = 'ok';
  let saved;
  failure.retryCheckIn(r => { saved = r.savedFileName; }, assert.fail);
  assert.equal(saved,'result_kk_2.pdf');
  assert.equal(s.calls.filter(c => c.op === 'add').length,1);
  assert.equal(s.calls.filter(c => c.op === 'probe').length,2);
  assert.equal(s.calls.filter(c => c.op === 'checkin').at(-1).headers['X-RequestDigest'],'fresh');
});

test('lost checkout-state response: retry recognizes an already checked-in file without a write', () => {
  let lost = true;
  const s = store({}, op => {
    if (op === 'state' && lost) return {status:500,text:'unavailable'};
  });
  const failure = s.save('saved.pdf').error;
  assert.equal(failure.uploaded,true);
  assert.equal(failure.savedFileName,'saved.pdf');
  lost = false;
  let success = 0;
  const count = s.calls.length;
  failure.retryCheckIn(result => { assert.equal(result.savedFileName,'saved.pdf'); success++; }, assert.fail);
  assert.equal(success,1);
  assert.deepEqual(s.calls.slice(count).map(c => c.op), ['state']);
  assert.equal(s.calls.filter(c => c.op === 'add').length,1);
});

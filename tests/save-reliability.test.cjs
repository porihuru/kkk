const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function appContext() {
  const elements = {};
  const context = { document: { getElementById: id => elements[id] || (elements[id] = {style:{}}) } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('js/app.js', 'utf8').replace('global.onload = start;', 'global.testing = { run: runSave, retry: function () { pendingSave(); }, busy: function () { return workflowBusy; }, dirty: function () { return unsaved; } };'), context);
  return { api: context.testing, elements };
}

test('Partial save retries the failed step without repeating successful writes', () => {
  const { api, elements } = appContext();
  const calls = []; let attempt = 0, complete = false;
  api.run([
    ok => { calls.push('announcement'); ok(); },
    (ok, fail) => { calls.push('link'); if (attempt++ === 0) fail(); else ok(); },
    ok => { calls.push('delete'); ok(); }
  ], () => { complete = true; });
  assert.equal(complete, false); assert.equal(api.dirty(), true); assert.equal(api.busy(), false);
  assert.match(elements['form-message'].textContent, /未保存/);
  api.retry();
  assert.deepEqual(calls, ['announcement', 'link', 'link', 'delete']);
  assert.equal(complete, true); assert.equal(api.dirty(), false);
});

test('ZIP keeps PDF binary bytes and UTF-8 HTML intact', async () => {
  const context = { Blob, Uint8Array, FileReader: class {
    readAsArrayBuffer(file) { file.arrayBuffer().then(result => { this.result = result; this.onload(); }); }
  } };
  vm.createContext(context); vm.runInContext(fs.readFileSync('js/zip-export.js', 'utf8'), context);
  const pdf = Buffer.from([37,80,68,70,45,0,128,255,10]);
  const zip = await new Promise((resolve, reject) => context.ZipExport.create([{name:'nafin/R8open.html',content:'公告'}, {name:'nafin/R8/op/test.pdf',file:new Blob([pdf])}],resolve,reject));
  const bytes = Buffer.from(await zip.arrayBuffer()); let offset = 0; const restored = {};
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const size = bytes.readUInt32LE(offset + 18), nameLength = bytes.readUInt16LE(offset + 26), extra = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset+30,offset+30+nameLength).toString();
    const start = offset+30+nameLength+extra;
    restored[name] = bytes.subarray(start,start+size); offset = start+size;
  }
  assert.deepEqual(restored['nafin/R8/op/test.pdf'],pdf);
  assert.equal(restored['nafin/R8open.html'].toString('utf8'),'公告');
  assert.equal(bytes.readUInt32LE(offset),0x02014b50);
});

test('ZIP read failure reports failure once and never reports success', () => {
  let failures = 0, successes = 0;
  const context = { Blob, Uint8Array, FileReader: class { readAsArrayBuffer() { this.onerror(); } } };
  vm.createContext(context); vm.runInContext(fs.readFileSync('js/zip-export.js', 'utf8'), context);
  context.ZipExport.create([{name:'a.pdf',file:{}},{name:'b.pdf',file:{}}],()=>successes++,()=>failures++);
  assert.equal(successes,0); assert.equal(failures,1);
});

test('SharePoint update and delete use loaded ETag and reject missing versions', () => {
  const calls = [];
  const context = { window: {location:{pathname:'/sites/test/doclib/index.html'}} };
  context.XMLHttpRequest = function () {
    this.headers = {};
    this.open = (method,url) => {this.method=method;this.url=url;};
    this.setRequestHeader = (key,value) => {this.headers[key]=value;};
    this.getResponseHeader = () => '"4"';
    this.send = () => {
      calls.push({url:this.url,headers:this.headers}); this.status=200;
      let data;
      if(this.url.includes('/fields?')) data={results:[]};
      else if(this.url.includes('contextinfo')) data={GetContextWebInformation:{FormDigestValue:'test',FormDigestTimeoutSeconds:1800}};
      else if(this.url.includes('ListItemEntityTypeFullName')) data={ListItemEntityTypeFullName:'SP.Data.TestListItem'};
      else if(this.method==='GET') data={results:[{Id:1,__metadata:{etag:'"3"'}}]};
      else { this.status=412; data={}; }
      this.responseText=JSON.stringify({d:data});this.readyState=4;this.onreadystatechange();
    };
  };
  vm.createContext(context); vm.runInContext(fs.readFileSync('js/sp.js','utf8'),context);
  context.SP.init('/sites/test'); context.SP.load('test',['Id'],()=>{},assert.fail);
  let conflicts=0;
  context.SP.update('test',1,{Sort:'2'},assert.fail,()=>conflicts++);
  context.SP.remove('test',1,assert.fail,()=>conflicts++);
  context.SP.update('test',2,{Sort:'2'},assert.fail,()=>conflicts++);
  const mutations=calls.filter(c=>c.headers['X-HTTP-Method']);
  assert.equal(mutations.length,2); mutations.forEach(c=>assert.equal(c.headers['IF-MATCH'],'"3"'));
  assert.equal(conflicts,3);
});

test('Moving a new announcement waits for ZIP success before publication; ZIP failure preserves state', () => {
  const elements = {};
  let zipSuccess, zipFailure;
  const context = { Blob, navigator:{msSaveBlob:()=>{}}, document:{getElementById:id=>elements[id]||(elements[id]={style:{}})},
    DataService:{getDatabase:()=> 'OP',loadPublicationDatabases:(snapshots,ok)=>ok([snapshots.OP]),isSharePoint:()=>false,getPublicHtmlPath:()=> 'nafin/R8open.html',getPublicHtmlFileName:()=> 'R8open.html',getPublicationConfig:()=>({endedUrl:'R8/4/end.pdf'}),
      operationMetadata:()=>({EditorId:'2',OperationDate:'2026-10-02T01:02:03Z'})},
    ZipPreview:{open:(name,files,full,yes)=>yes()}, HtmlExport:{create:()=>'<html></html>'}, ZipExport:{create:(files,ok,fail)=>{assert.equal(files[0].name,'nafin/R8open.html');zipSuccess=ok;zipFailure=fail;}} };
  vm.createContext(context);vm.runInContext(fs.readFileSync('js/publication-workflow.js','utf8'),context);
  vm.runInContext(fs.readFileSync('js/app.js','utf8').replace('global.onload = start;', `global.testFlow = { move: moveAnnouncement, zip: exportZip, setup: function(item) { adminActive=true; activeFiscalYear="R8"; filterAnnouncements=function(){}; plannedAnnouncements=[item]; plannedLinks=[{ID:'1',KokokuID:item.ID,Text:'PDF',URL:'R8/op/a.pdf'}]; }, items:function(){return allAnnouncements;} };`),context);
  const item={ID:'1',Category:'NEW',Status:'公告登録',BidDate:'R8.10.1',FiscalYear:'R8'};
  context.testFlow.setup(item);
  context.testFlow.move.call({getAttribute:key=>key==='data-id'?'1':'planned'});
  assert.equal(item.Status,'公開待ち');assert.equal(item.ListKind,'published');
  assert.equal(item.OperationDate,'2026-10-02T01:02:03Z');
  context.DataService.operationMetadata=()=>assert.fail('ZIP must not generate a business operation');
  context.testFlow.zip(false);zipFailure();assert.equal(item.Status,'公開待ち');
  context.testFlow.zip(false);zipSuccess(new Blob(['zip']));
  assert.equal(item.Status,'公告反映済');assert.equal(item.PublicState,'公告掲載中');
});

for (const kind of ['RESULT', 'ADDITION']) {
  test(kind + ': do not restamp a committed publication if cleanup fails and is retried', () => {
    const log = [], elements = {};
    let failedOnce = false;
    const metadata = {EditorId: '9', EditorName: '公表担当者', OperationDate: '2026-12-25T01:23:45.000Z'};
    const ctx = vm.createContext({
      document: {getElementById: id => elements[id] ||= {style: {}}},
      DataService: {
        isSharePoint: () => true,
        checkAnnouncementVersion: (item, ok) => { log.push('check:' + item.ID); ok(); },
        update: (type, id, data, ok) => { log.push('write:' + type + id); ok({}, metadata); },
        remove(type, id, ok, fail) {
          log.push('remove:' + type + id);
          if (!failedOnce) { failedOnce = true; fail({status:503}); } else ok();
        }
      }
    });
    vm.runInContext(fs.readFileSync('js/publication-workflow.js','utf8'), ctx);
    vm.runInContext(fs.readFileSync('js/app.js','utf8').replace('global.onload = start;', `
      adminActive = true; activeFiscalYear = "R8";
      clearForm = filterAnnouncements = function () {};
      global.state = listState;
      global.publish = moveAnnouncement;
      global.retry = function () { pendingSave(); };
    `), ctx);
    const source = {ID:'1', FiscalYear:'R8', PublicState:kind==='RESULT'?'掲載終了':'公告掲載中',
      AuthorId:'5', Created:'2026-10-12T00:00:00Z', EditorId:'6', OperationDate:'2026-10-14T00:00:00Z'};
    ctx.state('published').announcements.push(source);
    ctx.state('published').links.push({ID:'2', Id:2, KokokuID:'1', URL:'R8/be/a.pdf'});
    ctx.state('planned').announcements.push({ID:'3', WorkType:kind, FiscalYear:'R8',
      SourceAnnouncementID:'1', Status:kind==='RESULT'?'結果登録':'公告追加登録'});
    ctx.state('planned').links.push({ID:'4', Id:4, KokokuID:'3', URL:'R8/be/a_kk.pdf', Text:'米'});
    ctx.publish.call({getAttribute: key => key==='data-id'?'3':'planned'});
    assert.deepEqual(log.slice(0,2), ['check:1','check:3']);
    assert.match(elements['form-message'].textContent, /元公告への反映は完了/);
    assert.equal(source.OperationDate,metadata.OperationDate);
    assert.equal(source.EditorId,metadata.EditorId);
    ctx.retry();
    assert.equal(log.filter(s=>s==='write:announcements1').length,1);
    assert.equal(source.AuthorId,'5');
    assert.equal(source.Created,'2026-10-12T00:00:00Z');
    assert.equal(ctx.state('planned').announcements.length,0);
    assert.equal(elements['retry-save'].disabled,true);
  });
}

test('Announcement save uploads PDF first and uses returned parent ID before saving links', () => {
  const elements={}, calls=[];let attempt=0;
  const context={document:{getElementById:id=>elements[id]||(elements[id]={style:{}})},DataService:{
    isSharePoint:()=>true,
    uploadPdf:(file,name,ok)=>{calls.push('pdf');ok();},
    update:(kind,id,payload,ok)=>{calls.push('commit');assert.equal(id,42);ok({}, {EditorId:'7', OperationDate:'2026-12-25T12:34:56Z'});},
    add:(kind,payload,ok,fail)=>{
      calls.push(kind);
      if(kind==='announcements')ok({Id:42,Created:'2026-09-13T00:00:00Z'});
      else {assert.equal(payload.KokokuID,'42');if(attempt++===0)fail();else ok({Id:80});}
    }
  }};
  vm.createContext(context);vm.runInContext(fs.readFileSync('js/publication-workflow.js','utf8'),context);
  vm.runInContext(fs.readFileSync('js/app.js','utf8').replace('global.onload = start;', 'filterAnnouncements=function(){}; global.testSave={save:persistAnnouncement,retry:function(){pendingSave();}};'),context);
  const item={ID:'1'},link={ID:'3',KokokuID:'1',Text:'PDF',URL:'R8/op/a.pdf',FileName:'a.pdf',Sort:'1'};
  context.testSave.save('planned',item,[link],true,{'planned:3':{}},[]);
  assert.equal(item.ID,'42');assert.equal(link.KokokuID,'42');assert.match(elements['form-message'].textContent,/未保存/);
  assert.equal(item.OperationDate,undefined);
  context.testSave.retry();
  assert.deepEqual(calls,['pdf','announcements','links','links','commit']);assert.equal(link.Id,80);
  assert.equal(item.OperationDate,'2026-12-25T12:34:56Z');
  assert.match(elements['form-message'].textContent,/保存しました/);
});

test('PDF confirmation opens the registered URL and prefers a selected local PDF', () => {
  const elements={},opened=[],saved=[];
  const context={document:{getElementById:id=>elements[id]||(elements[id]={style:{}})},navigator:{msSaveOrOpenBlob:(file,name)=>saved.push({file,name})},DataService:{
    isSharePoint:()=>true,getPdfPreviewUrl:(url,name)=>'https://sharepoint.test/library/'+name,getPublicLinkUrl:url=>'https://public.test/'+url
  }};
  context.open=url=>{opened.push(url);return {};};context.setTimeout=fn=>fn();context.URL={createObjectURL:()=>'',revokeObjectURL:()=>{}};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('js/app.js','utf8').replace('global.onload = start;', `global.testPdf={setup:function(link,file){plannedLinks=[link];selectedPdfFiles={};if(file){selectedPdfFiles[pdfKey("planned",link.ID)]=file;}},preview:previewPdf};`),context);
  const link={ID:'7',KokokuID:'1',Text:'確認用',FileName:'registered.pdf',URL:'R8/be/registered.pdf',Type:'公告'};
  const button={getAttribute:name=>({"data-list":'planned',"data-link-id":'7',"data-preview-url":link.URL,"data-preview-type":link.Type}[name]||'')};
  context.testPdf.setup(link,null);context.testPdf.preview.call(button);
  assert.deepEqual(opened,['https://sharepoint.test/library/registered.pdf']);
  const file={name:'selected.pdf'};context.testPdf.setup(link,file);context.testPdf.preview.call(button);
  assert.equal(saved.length,1);assert.equal(saved[0].file,file);assert.equal(saved[0].name,'registered.pdf');
  assert.match(elements['form-message'].textContent,/選択中のPDF/);
});

test('Administrator end button sets the ended state and configured end PDF without overwriting the stored link', () => {
  const elements={};
  const context={document:{getElementById:id=>elements[id]||(elements[id]={style:{}})},DataService:{isSharePoint:()=>false,
    operationMetadata:()=>({EditorId:'9',OperationDate:'2026-10-01T01:02:03Z'})}};
  vm.createContext(context);vm.runInContext(fs.readFileSync('js/publication-workflow.js','utf8'),context);
  vm.runInContext(fs.readFileSync('js/app.js','utf8').replace('global.onload = start;', `global.testEnd={setup:function(item,link){adminActive=true;activeFiscalYear="R8";allAnnouncements=[item];allLinks=[link];filterAnnouncements=function(){};},end:endPublication,data:function(){return {announcements:allAnnouncements,links:allLinks};}};`),context);
  const item={ID:'10',Category:'NEW',Status:'公告反映済',PublicState:'公告掲載中',BidDate:'R8.10.1',FiscalYear:'R8'};
  const link={ID:'20',KokokuID:'10',Text:'公告PDF',FileName:'original.pdf',URL:'R8/be/original.pdf',Type:'公告'};
  context.testEnd.setup(item,link);context.testEnd.end.call({getAttribute:()=> '10'});
  assert.equal(item.PublicState,'掲載終了');assert.equal(item.Category,'');assert.equal(item.Status,'公開待ち');
  assert.equal(item.OperationDate,'2026-10-01T01:02:03Z');
  assert.equal(link.URL,'R8/be/original.pdf');
  const output=context.PublicationWorkflow.candidate(context.testEnd.data().announcements,context.testEnd.data().links,'R8/4/keisai-syuuryou.pdf');
  assert.equal(output.links[0].URL,'R8/4/keisai-syuuryou.pdf');assert.equal(output.links[0].Type,'掲載終了');
  assert.match(elements['form-message'].textContent,/掲載終了に変更/);
});

test('Ended announcements create one virtual result task and completed results do not create another', () => {
  const context={DataService:{getPublicationConfig:()=>({endedUrl:'R8/4/end.pdf'})}};
  vm.createContext(context);vm.runInContext(fs.readFileSync('js/publication-workflow.js','utf8'),context);
  vm.runInContext(fs.readFileSync('js/app.js','utf8').replace('global.onload = start;', `global.testVirtual={setup:function(source,link){plannedAnnouncements=[];plannedLinks=[];allAnnouncements=[source];allLinks=[link];},sync:syncVirtualResultWork,items:function(){return plannedAnnouncements;},links:function(){return plannedLinks;}};`),context);
  const source={ID:'10',Garrison:'札幌',BidDate:'R8.10.6',Remarks:'備考',PublicState:'掲載終了'};
  const link={ID:'20',KokokuID:'10',Text:'米購入',URL:'R8/be/original.pdf',Type:'公告'};
  context.testVirtual.setup(source,link);context.testVirtual.sync();context.testVirtual.sync();
  assert.equal(context.testVirtual.items().length,1);assert.equal(context.testVirtual.items()[0].WorkType,'RESULT');assert.equal(context.testVirtual.items()[0].SourceAnnouncementID,'10');
  assert.equal(context.testVirtual.links()[0].URL,'R8/4/end.pdf');
  link.Type='結果';context.testVirtual.sync();assert.equal(context.testVirtual.items().length,0);
});

function resultContext({secondSource = false} = {}) {
  let user;
  const elements = {};
  const el = id => elements[id] || (elements[id] = {value:'', files:[], style:{}, setAttribute() {}});
  // As with an HTML file input, assigning an empty string drops the file selection.
  Object.defineProperty(el('pdf-file-input-1'), 'value', {
    get() { return this.files.length ? this.files[0].name : ''; },
    set(value) { if (value === '') this.files = []; }
  });
  el('announcement-form').reset = () => {
    for (const field of Object.values(elements)) field.value = '';
  };
  const context = {
    document: {getElementById:el, getElementsByClassName:()=>[]},
    window: {confirm:()=>true},
    setTimeout: fn => fn(),
    FilenameGenerator: {generate: (options, ok) => ok({fileName:'081006-sap-n-bei.pdf'})},
    DataService: {
      getCurrentUser: () => user, isSharePoint: () => false, getPublicLinkUrl: url => url,
      getPublicationConfig: () => ({endedUrl:'R8/4/end.pdf', pdfRoot:'R8/be'}),
      operationMetadata: () => ({EditorId:user.id, EditorName:user.name}),
      canManageAnnouncement: (item, kind, admin) => !!user && (admin || (kind === 'planned' && item.AuthorId === user.id))
    }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('js/publication-workflow.js','utf8'), context);
  vm.runInContext(fs.readFileSync('js/app.js','utf8').replace('global.onload = start;', `
    activeFiscalYear = "R8";
    filterAnnouncements = function () {};
    global.api = {
      state: listState, sync: syncVirtualResultWork, render: renderList, open: beginResultWork,
      save: saveAnnouncement, remove: deleteAnnouncement, move: moveAnnouncement,
      setAdmin: function (active) { adminActive = active; },
      files: selectedPdfFiles
    };`), context);
  const api = context.api;
  const published = api.state('published');
  const source = {ID:'10', AuthorId:'A', AuthorName:'利用者A', Garrison:'札幌', BidDate:'R8.10.6', PublicState:'掲載終了'};
  published.announcements.push(source);
  published.links.push({ID:'20', KokokuID:'10', Text:'米購入', URL:'R8/be/original.pdf', Type:'公告'});
  if (secondSource) {
    published.announcements.push({...source, ID:'11'});
    published.links.push({ID:'21', KokokuID:'11', Text:'小麦粉購入', URL:'R8/be/other.pdf', Type:'公告'});
  }
  api.sync();
  const planned = api.state('planned');
  const button = {getAttribute: key => key === 'data-id' ? planned.announcements[0].ID : 'planned'};
  function login(id, admin = false) {
    user = id === null ? null : {id, name:'利用者' + id};
    api.setAdmin(admin);
  }
  function render() {
    api.render('planned', planned.announcements);
    return el('planned-announcement-list').innerHTML;
  }
  function openAndSelect(name) {
    assert.match(render(), /result-work-button/);
    api.open.call(button);
    assert.equal(el('announcement-id').value, planned.announcements[0].ID);
    assert.equal(el('link-text-input-1').readOnly, true);
    const input = el('pdf-file-input-1');
    assert.equal(input.disabled, false);
    input.files = [{name}];
    input.onchange();
  }
  return {api, el, planned, published, source, button, login, render, openAndSelect};
}

test('Any signed-in user can start result work and a different user can revise the saved result', () => {
  const {api, planned, source, login, render, openAndSelect} = resultContext();
  login('B');
  openAndSelect('first.pdf');
  api.save();
  const task = planned.announcements[0];
  assert.equal(task.AuthorId, 'B');
  assert.equal(task.ResultSubmittedById, 'B');
  assert.equal(task.SourceAnnouncementID, source.ID);
  assert.equal(task.Status, '結果登録');
  assert.equal(task.FiscalYear, 'R8');
  assert.equal(planned.links[0].URL, 'R8/be/081006-sap-n-bei_kk.pdf');
  assert.equal(planned.links[0].Type, '結果');
  assert.equal(Object.keys(api.files).length, 1);
  login('C');
  openAndSelect('revised.pdf');
  api.save();
  assert.equal(planned.announcements.length, 1);
  assert.equal(planned.announcements[0], task);
  assert.equal(task.AuthorId, 'B');
  assert.equal(task.EditorId, 'C');
  assert.equal(task.ResultSubmittedById, 'C');
  assert.equal(task.ResultSubmittedByName, '利用者C');
  assert.ok(task.ResultSubmittedAt);
  assert.equal(source.AuthorId, 'A');
  assert.equal(source.PublicState, '掲載終了');
  assert.match(render(), /利用者C.*利用者A/);
  assert.equal(planned.links.length, 1);
  assert.equal(Object.values(api.files)[0].name, 'revised.pdf');
});

test('The original poster and an administrator retain access to result work', () => {
  const {api, planned, source, login, openAndSelect} = resultContext();
  login('A');
  openAndSelect('original.pdf');
  api.save();
  assert.equal(planned.announcements[0].ResultSubmittedById, 'A');
  login('D', true);
  openAndSelect('corrected.pdf');
  api.save();
  assert.equal(planned.announcements[0].ResultSubmittedById, 'D');
  assert.equal(source.AuthorId, 'A');
});

for (const missing of ['user', 'user ID', 'source']) {
  test('Result work requires a valid ' + missing + ' at display, start and save time', () => {
    const {api, el, planned, published, login, button, render, openAndSelect} = resultContext();
    const task = planned.announcements[0];
    function invalidate() {
      if (missing === 'user') login(null);
      else if (missing === 'user ID') login('');
      else published.announcements.length = 0;
    }
    login('B');
    const source = published.announcements[0];
    invalidate();
    assert.doesNotMatch(render(), /result-work-button/);
    api.open.call(button);
    assert.equal(el('announcement-id').value, '');
    if (missing === 'source') published.announcements.push(source);
    login('B');
    openAndSelect('result.pdf');
    invalidate();
    api.save();
    assert.equal(planned.announcements[0], task);
    assert.equal(task._virtualResult, true);
    assert.equal(planned.links[0].Type, '掲載終了');
    assert.equal(Object.keys(api.files).length, 0);
  });
}

test('Result work rejects a different source at save and clears the file when switching tasks', () => {
  const {api, el, planned, login, openAndSelect} = resultContext({secondSource:true});
  login('B');
  openAndSelect('first.pdf');
  const second = planned.announcements[1];
  el('announcement-id').value = second.ID;
  api.save();
  assert.equal(planned.announcements.length, 2);
  assert.ok(planned.announcements.every(task => task._virtualResult));
  assert.equal(Object.keys(api.files).length, 0);

  openAndSelect('different.pdf');
  assert.equal(el('pdf-file-input-1').files.length, 1);
  api.open.call({getAttribute:key => key === 'data-id' ? second.ID : 'planned'});
  assert.equal(el('link-text-input-1').value, '小麦粉購入');
  assert.equal(el('pdf-file-input-1').files.length, 0);
  api.save();
  assert.equal(planned.announcements[1], second);
  assert.equal(second._virtualResult, true);
  assert.equal(Object.keys(api.files).length, 0);
});

test('Only administrators can publish or delete a saved result task', () => {
  const {api, source, planned, published, login, button, render, openAndSelect} = resultContext();
  login('B');
  openAndSelect('result.pdf');
  api.save();
  const task = planned.announcements[0], resultUrl = planned.links[0].URL;
  for (const id of ['A', 'B', 'C']) {
    login(id);
    assert.doesNotMatch(render(), /publish-button|delete-button/);
    api.remove.call(button);
    api.move.call(button);
    assert.equal(planned.announcements[0], task);
    assert.equal(source.PublicState, '掲載終了');
  }
  login('D', true);
  assert.match(render(), /result-work-button/);
  assert.match(render(), /delete-button/);
  assert.match(render(), /publish-button/);
  api.move.call(button);
  assert.equal(source.AuthorId, 'A');
  assert.equal(source.Category, '結果');
  assert.equal(source.PublicState, '結果掲載中');
  assert.equal(source.Status, '公開待ち');
  assert.equal(source.ResultSubmittedById, 'B');
  assert.equal(published.links[0].URL, resultUrl);
  assert.equal(published.links[0].Type, '結果');
  assert.equal(planned.announcements.length, 0);
  assert.equal(planned.links.length, 0);
});

test('Publication output contains only the selected working fiscal year', () => {
  const context={DataService:{getPublicationConfig:year=>({endedUrl:year+'/4/end.pdf'})}};
  vm.createContext(context);vm.runInContext(fs.readFileSync('js/publication-workflow.js','utf8'),context);
  vm.runInContext(fs.readFileSync('js/app.js','utf8').replace('global.onload = start;', `global.testYear={setup:function(items,links,year){allAnnouncements=items;allLinks=links;activeFiscalYear=year;},data:publicationData};`),context);
  const rows=[
    {ID:'8',BidDate:'R9.3.31',FiscalYear:'R8',Category:'NEW',Status:'公告反映済',PublicState:'公告掲載中'},
    {ID:'9',BidDate:'R9.4.1',FiscalYear:'R9',Category:'NEW',Status:'公告反映済',PublicState:'公告掲載中'}
  ];
  const links=[{ID:'18',KokokuID:'8',URL:'R8/be/a.pdf'},{ID:'19',KokokuID:'9',URL:'R9/be/b.pdf'}];
  context.testYear.setup(rows,links,'R8');
  assert.deepEqual(Array.from(context.testYear.data().announcements,item=>item.ID),['8']);
  context.testYear.setup(rows,links,'R9');
  assert.deepEqual(Array.from(context.testYear.data().announcements,item=>item.ID),['9']);
});

test('Calendar default changes fiscal year at Japan midnight on April 1', () => {
  const context={};vm.createContext(context);
  vm.runInContext(fs.readFileSync('js/app.js','utf8').replace('global.onload = start;', 'global.testCalendar={year:calendarFiscalYear};'),context);
  assert.equal(context.testCalendar.year(new Date('2027-03-31T14:59:59Z')),'R8');
  assert.equal(context.testCalendar.year(new Date('2027-03-31T15:00:00Z')),'R9');
});

test('Announcement save stops when bid-date fiscal year differs from working year', () => {
  const elements={
    'announcement-id':{value:''},'category-input':{value:'NEW'},'garrison-input':{value:'札幌'},
    'status-input':{value:'公告登録'},'date-input':{value:'R9.4.1'},'remarks-input':{value:''},
    'form-message':{textContent:'',innerHTML:''}
  };
  for(let i=1;i<=5;i+=1){elements['link-text-input-'+i]={value:i===1?'年度不一致試験':''};elements['link-url-input-'+i]={value:i===1?'R9/be/test.pdf':''};elements['pdf-file-input-'+i]={files:[]};}
  const context={document:{getElementById:id=>elements[id]||(elements[id]={style:{}})},DataService:{getCurrentUser:()=>({id:'user-a',name:'利用者A'}),canManageAnnouncement:()=>true}};
  vm.createContext(context);vm.runInContext(fs.readFileSync('js/publication-workflow.js','utf8'),context);
  vm.runInContext(fs.readFileSync('js/app.js','utf8').replace('global.onload = start;', 'activeFiscalYear="R8";global.testMismatch={save:saveAnnouncement,count:function(){return plannedAnnouncements.length;}};'),context);
  assert.equal(context.testMismatch.save({preventDefault:()=>{}}),false);
  assert.equal(context.testMismatch.count(),0);assert.match(elements['form-message'].textContent,/現在の作業年度はR8年度/);assert.match(elements['form-message'].textContent,/保存は行っていません/);
});

test('Ordinary user can switch R8-R12 views and dirty input blocks switching', () => {
  const elements={
    'fiscal-year-input':{value:'R8',innerHTML:''},'active-fiscal-year':{},'public-html-link':{},
    'data-status':{},'admin-message':{},'form-message':{},'search-input':{value:''},
    'planned-announcement-list':{},'planned-record-count':{},'announcement-list':{},'record-count':{}
  };
  const context={Option:function(){},document:{getElementById:id=>elements[id]||(elements[id]={
    value:'',style:{},options:[],add(option){this.options.push(option);},parentNode:{setAttribute(){}}
  }),getElementsByClassName:()=>[]},DataService:{
    isSharePoint:()=>false,getCurrentUser:()=>({id:'1'}),
    setFiscalYear:()=>true,getPublicHtmlUrl:year=>'https://example.test/'+year+'.html',canManageAnnouncement:()=>false,
    getPublicLinkUrl:value=>value,getPublicationConfig:year=>({endedUrl:year+'/4/end.pdf'})
  }};
  vm.createContext(context);vm.runInContext(fs.readFileSync('js/publication-workflow.js','utf8'),context);
  vm.runInContext(fs.readFileSync('js/app.js','utf8').replace('global.onload = start;', `global.testSwitch={setup:function(){activeFiscalYear="R8";plannedAnnouncements=[{ID:"8",BidDate:"R8.10.1",FiscalYear:"R8",Category:"NEW",Garrison:"札幌",Status:"公告登録"},{ID:"9",BidDate:"R9.4.1",FiscalYear:"R9",Category:"NEW",Garrison:"旭川",Status:"公告登録"}];plannedLinks=[];allAnnouncements=[];allLinks=[];unsaved=false;formDirty=false;},switch:switchFiscalYear,dirty:function(){unsaved=true;formDirty=true;},year:function(){return activeFiscalYear;}};`),context);
  context.testSwitch.setup();elements['fiscal-year-input'].value='R9';context.testSwitch.switch();
  assert.equal(context.testSwitch.year(),'R9');assert.match(elements['planned-announcement-list'].innerHTML,/旭川/);assert.doesNotMatch(elements['planned-announcement-list'].innerHTML,/札幌/);assert.match(elements['fiscal-year-input'].innerHTML,/R12年度/);
  context.testSwitch.dirty();elements['fiscal-year-input'].value='R10';context.testSwitch.switch();
  assert.equal(context.testSwitch.year(),'R9');assert.match(elements['admin-message'].textContent,/年度を切り替えられません/);
});

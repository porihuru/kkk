(function (global) {
  "use strict";

  var plannedAnnouncements = [];
  var plannedLinks = [];
  var allAnnouncements = [];
  var allLinks = [];
  var allSettings = [];
  var activeFiscalYear = calendarFiscalYear();
  var deletedAnnouncements = [];
  var displayDateSort = { planned: "", published: "" };
  var pdfWindow = null;
  var preserveAnnouncementOrder = false;
  var preservePlannedOrder = false;
  var editingList = "planned";
  var selectedPdfFiles = {};
  var csvDatabaseSnapshots = {};
  function databaseSnapshot() {
    return { database: DataService.getDatabase(), announcements: plannedAnnouncements, links: plannedLinks,
      publishedAnnouncements: allAnnouncements, publishedLinks: allLinks, settings: allSettings, pdfFiles: selectedPdfFiles };
  }
  var filenameGenerationSequences = [];
  var filenameDirty = [];
  var filenamePending = [];
  var filenameComposing = [];
  var resultWorkMode = false;
  var additionWorkMode = false;
  var editingResultSourceId = "";
  var PDF_ROW_COUNT = 5;
  function recordOperation(item, savedMetadata) {
    var metadata = savedMetadata || DataService.operationMetadata();
    Object.keys(metadata).forEach(function (key) { item[key] = metadata[key]; });
    if (savedMetadata) { item._operationStored = true; }
  }

  function applyLocalChange(item, patch, metadata) {
    Object.keys(patch).forEach(function (key) { item[key] = patch[key]; });
    recordOperation(item, metadata);
  }

  function announcementPayload(item) {
    var payload = {};
    ["Category", "Garrison", "BidDate", "Remarks", "Sort", "Status"].concat(PublicationWorkflow.fields).forEach(function (key) {
      payload[key] = item[key] || "";
    });
    return payload;
  }

  function checkVersionTask(item) {
    function check(ok, fail) { DataService.checkAnnouncementVersion(item, ok, fail); }
    check.phase = "公告の競合を確認中";
    return check;
  }

  function commitNoticeTask(item, patch) {
    function commit(ok, fail) {
      DataService.update("announcements", item.Id || item.ID, patch, function (result, metadata) {
        applyLocalChange(item, patch, metadata);
        ok();
      }, fail);
    }
    commit.phase = "公告情報・操作記録を確定中";
    return commit;
  }

  // The source and its PDFs must be durable before deleting the work copy.
  // A cleanup retry must not publish (or timestamp) the source a second time.
  function publishWorkTasks(tasks, source, patch, task, temporaryLinks) {
    tasks.unshift(checkVersionTask(source), checkVersionTask(task));
    tasks.push(commitNoticeTask(source, patch));
    function cleanup(kind, row) {
      function remove(ok, fail) {
        DataService.remove(kind, row.Id || row.ID, ok, function () {
          filterAnnouncements();
          fail("元公告への反映は完了しました。作業データの削除に失敗しました。「再保存」で後処理を再開してください。");
        });
      }
      remove.phase = "反映済みの作業データを整理中";
      tasks.push(remove);
    }
    temporaryLinks.forEach(function (link) { cleanup("links", link); });
    cleanup("announcements", task);
  }

  function originalPosting(item) {
    if (isAdditionWork(item) || isResultWork(item)) {
      return announcementById(item.SourceAnnouncementID, allAnnouncements) || {};
    }
    return item;
  }

  function personText(item, prefix) {
    return item[prefix + "Name"] || (item[prefix + "Id"] ? "ID: " + item[prefix + "Id"] : "不明");
  }
  var workflowBusy = false;
  var unsaved = false;
  var formDirty = false;
  var pendingSave = null;
  function mayLeave() {
    return !workflowBusy && ((!unsaved && !Object.keys(selectedPdfFiles).length) || window.confirm("未保存の変更または選択PDFがあります。出力していない内容は失われます。切り替えますか？"));
  }
  var progressGuardInstalled = false;
  var progressPreviousFocus = null;
  function saveProgress(message, finished, retry, autoClose) {
    var panel = byId("save-progress");
    if (!panel) { return; }
    if (panel.style.display !== "block") { progressPreviousFocus = document.activeElement; }
    panel.style.display = "block";
    if (!progressGuardInstalled && document.addEventListener) {
      progressGuardInstalled = true;
      function guard(event) {
        if (panel.style.display !== "block") { return; }
        var inside = panel.contains(event.target);
        if (!inside || (event.type === "keydown" && (event.key === "Tab" || event.keyCode === 9))) {
          if (event.preventDefault) { event.preventDefault(); }
          if (event.stopImmediatePropagation) { event.stopImmediatePropagation(); }
          var retryButton = byId("save-progress-retry");
          var closeButton = byId("save-progress-close");
          var target = retryButton.style.display !== "none" ? retryButton : closeButton.style.display !== "none" ? closeButton : panel;
          if (inside && event.target === retryButton && closeButton.style.display !== "none") { target = closeButton; }
          if (target.focus) { target.focus(); }
        }
      }
      ["click", "mousedown", "keydown", "focusin"].forEach(function (type) { document.addEventListener(type, guard, true); });
    }
    if (panel.setAttribute) { panel.setAttribute("tabindex", "-1"); panel.setAttribute("aria-busy", finished || retry ? "false" : "true"); }
    if (panel.focus && (!panel.contains || !panel.contains(document.activeElement))) { panel.focus(); }
    byId("save-progress-message").textContent = message;
    byId("save-progress-close").style.display = finished ? "inline-block" : "none";
    byId("save-progress-close").onclick = function () { panel.style.display = "none"; if (progressPreviousFocus && progressPreviousFocus.focus) { progressPreviousFocus.focus(); } };
    byId("save-progress-retry").style.display = retry ? "inline-block" : "none";
    byId("save-progress-retry").onclick = retry || null;
    if (finished && autoClose && !retry) {
      byId("save-progress-close").style.display = "none";
      byId("save-progress-close").onclick();
    }
  }
  function runSave(tasks, done, progressTitle) {
    var index = 0;
    progressTitle = progressTitle || "SharePointへの保存";
    unsaved = true;
    function resume() {
      workflowBusy = true;
      byId("form-message").textContent = "SharePointへ保存中です...";
      function next() {
        if (index === tasks.length) {
          workflowBusy = false; pendingSave = null; unsaved = false;
          byId("retry-save").disabled = true; done();
          if (progressTitle) { saveProgress(progressTitle + "：完了しました（" + tasks.length + " / " + tasks.length + "件）。", true, null, true); }
          return;
        }
        if (progressTitle) { saveProgress(progressTitle + "：" + (tasks[index].phase || "保存中") + "　完了 " + index + " / " + tasks.length + "件。応答を待っています。画面を閉じずにお待ちください。", false); }
        var settled = false;
        function failed(failureMessage) {
          if (settled) { return; } settled = true;
          workflowBusy = false; pendingSave = resume;
          byId("retry-save").disabled = false;
          byId("form-message").textContent = typeof failureMessage === "string" ? failureMessage : "未保存：保存に失敗しました。変更は保持しています。「再保存」を押してください。競合時はCSVを退避して再読込してください。";
          if (progressTitle) { saveProgress(progressTitle + "：エラーで停止しています。完了 " + index + " / " + tasks.length + "件。" + byId("form-message").textContent, true, resume); }
        }
        try { tasks[index](function () { if (settled) { return; } settled = true; index += 1; next(); }, failed); }
        catch (error) { failed("処理に失敗しました：" + (error.message || String(error))); }
      }
      next();
    }
    resume();
  }

  var adminActive = false;
  var adminStorageKey = "kkk-admin-mode:" + (global.location ? global.location.pathname : "");
  var ADMIN_PASSWORD = "snk";
  var ALLOWED_CATEGORIES = ["NEW", "", "結果"];
  var ALLOWED_GARRISONS = ["札幌", "真駒内", "丘珠", "北千歳", "南恵庭", "北恵庭", "東千歳", "静内", "幌別", "函館", "倶知安", "美唄", "岩見沢", "滝川", "上富良野", "留萌", "旭川", "名寄", "稚内", "遠軽", "美幌", "帯広", "鹿追", "釧路", "別海",
    "札幌地本", "旭川地本", "帯広地本", "函館地本"];
  var REGISTRANT_STATUSES = ["公告登録", "内容修正", "入札終了登録", "結果登録"];
  var ALLOWED_STATUSES = REGISTRANT_STATUSES.concat(["公告反映済", "結果反映済", "公開待ち"]);

  function byId(id) {
    return document.getElementById(id);
  }

  function fiscalYearForBidDate(value) {
    return PublicationWorkflow.fiscalYear(value);
  }

  function itemFiscalYear(item) {
    return PublicationWorkflow.itemFiscalYear(item);
  }

  function settingByType(type) {
    var i;
    for (i = 0; i < allSettings.length; i += 1) {
      if (allSettings[i].Type === type) { return allSettings[i]; }
    }
    return null;
  }

  function calendarFiscalYear(value) {
    var source = value && typeof value.getTime === "function" ? new Date(value.getTime()) : new Date();
    var japan = new Date(source.getTime() + 9 * 60 * 60 * 1000);
    var reiwaYear = japan.getUTCFullYear() - 2018;
    if (japan.getUTCMonth() < 3) { reiwaYear -= 1; }
    return "R" + reiwaYear;
  }

  function fiscalYearMismatchMessage(year) {
    if (!year) { return "入札日が正しい日付ではありません。実在する日付を入力してください。保存は行っていません。"; }
    return "入札日は" + (year || "判定できない") + "年度です。現在の作業年度は" + activeFiscalYear + "年度です。上部メニューを" + (year || "正しい年度") + "へ切り替えるか、入札日を修正してください。保存は行っていません。";
  }

  function requireActiveFiscalYear(year) {
    if (year && year === activeFiscalYear) { return true; }
    byId("form-message").textContent = fiscalYearMismatchMessage(year);
    return false;
  }

  function updateFiscalYearUi() {
    var select = byId("fiscal-year-input");
    select.innerHTML = ["R8", "R9", "R10", "R11", "R12"].map(function (year) { return '<option value="' + year + '">' + year + '年度</option>'; }).join("");
    select.value = activeFiscalYear;
    byId("active-fiscal-year").textContent = "作業年度：" + activeFiscalYear;
    byId("public-html-link").href = DataService.getPublicHtmlUrl(activeFiscalYear);
    byId("public-html-link").textContent = activeFiscalYear + "年度の公開HTMLを確認";
  }

  function padDatePart(value) {
    return String(value).length < 2 ? "0" + value : String(value);
  }

  function postingDateText(value) {
    if (!value) { return "不明"; }
    // Older CSV/SharePoint strings are already Japan time, not browser time.
    var local = /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value);
    if (local) {
      value = local[1] + "-" + padDatePart(local[2]) + "-" + padDatePart(local[3]) + "T" +
        padDatePart(local[4]) + ":" + local[5] + ":" + (local[6] || "00") + "+09:00";
    }
    var date = new Date(value);
    if (isNaN(date.getTime())) { return "不明"; }
    var jst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
    return jst.getUTCFullYear() + "/" + padDatePart(jst.getUTCMonth() + 1) + "/" + padDatePart(jst.getUTCDate()) + " " +
      padDatePart(jst.getUTCHours()) + ":" + padDatePart(jst.getUTCMinutes()) + ":" + padDatePart(jst.getUTCSeconds());
  }

  function toReiwaDate(date) {
    return "R" + (date.getFullYear() - 2018) + "." + (date.getMonth() + 1) + "." + date.getDate();
  }

  function toDatePickerValue(date) {
    return date.getFullYear() + "-" + padDatePart(date.getMonth() + 1) + "-" + padDatePart(date.getDate());
  }

  function setDefaultBidDate() {
    var date = new Date();
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() + 14);
    byId("date-input").value = toReiwaDate(date);
    byId("date-picker-input").value = toDatePickerValue(date);
  }

  function syncDatePicker() {
    var match = /^R(\d+)\.(\d+)\.(\d+)$/.exec(byId("date-input").value);
    if (!match) {
      byId("date-picker-input").value = "";
      return;
    }
    byId("date-picker-input").value = (2018 + parseInt(match[1], 10)) + "-" + padDatePart(match[2]) + "-" + padDatePart(match[3]);
  }

  function bidDateAsDate() {
    var match = /^R(\d+)\.(\d+)\.(\d+)$/.exec(byId("date-input").value);
    if (!match) {
      return null;
    }
    return new Date(2018 + parseInt(match[1], 10), parseInt(match[2], 10) - 1, parseInt(match[3], 10));
  }

  function setupDateInput() {
    byId("date-input").readOnly = true;
    byId("date-picker-input").style.display = "none";
    byId("date-picker-button").textContent = "カレンダー";
    byId("date-picker-button").onclick = function () {
      if (workflowBusy || resultWorkMode) { return; }
      CalendarPicker.open(bidDateAsDate() || new Date(), function (date) {
        byId("date-input").value = toReiwaDate(date);
        syncDatePicker(); updatePdfLinks();
      });
    };
    byId("date-input").onclick = function () { byId("date-picker-button").onclick(); };
  }

  var filenameJobs = 0;
  function generatePdfName(options, success, failure) {
    filenameJobs += 1;
    workflowBusy = true;
    saveProgress("PDFファイル名を作成しています。残り " + filenameJobs + "件。", false);
    global.setTimeout(function () {
      var settled = false;
      function finish(callback, value) {
        if (settled) { return; } settled = true;
        try { callback(value); }
        finally {
          filenameJobs -= 1;
          if (!filenameJobs) {
            workflowBusy = false;
            saveProgress("PDFファイル名の作成が終了しました。", true, null, true);
          } else { saveProgress("PDFファイル名を作成しています。残り " + filenameJobs + "件。", false); }
        }
      }
      try { FilenameGenerator.generate(options, function (value) { finish(success, value); }, function (error) { finish(failure, error); }); }
      catch (error) { finish(failure, error); }
    }, 30);
  }

  function uniquePdfUrl(url, rowIndex) {
    var used = {};
    plannedLinks.concat(allLinks).forEach(function (link) {
      if (link.URL) { used[String(link.URL).replace(/^.*\/nafin\//i, "").replace(/^nafin\//i, "").toLowerCase()] = true; }
    });
    for (var i = 0; i < PDF_ROW_COUNT; i += 1) {
      if (i !== rowIndex) { used[String(pdfInput("link-url-input", i).value || "").toLowerCase()] = true; }
    }
    var candidate = url, number = 2;
    while (used[candidate.toLowerCase()]) {
      candidate = url.replace(/\.pdf$/i, "_" + number + ".pdf");
      number += 1;
    }
    return candidate;
  }

  function fileNameFromUrl(url) {
    var parts = String(url || "").split("/");
    return parts[parts.length - 1] || "";
  }

  function pdfInput(field, rowIndex) {
    return byId(field + "-" + (rowIndex + 1));
  }

  function validPdfFile(file, purpose) {
    if (!file) { return true; }
    if (global.Diagnostics && global.Diagnostics.checkPdfFile) {
      return global.Diagnostics.checkPdfFile(file, purpose);
    }
    return /\.pdf$/i.test(String(file.name || "")) && !(typeof file.size === "number" && file.size === 0);
  }

  // IE11 cannot assign a dropped FileList to input.files. Keep only the File
  // on its own input, separately from the saved PDFs used by preview and ZIP.
  function pdfFileAt(rowIndex) {
    var input = pdfInput("pdf-file-input", rowIndex);
    return input._selectedPdf || (input.files && input.files[0]) || null;
  }

  function showPdfSelection(rowIndex) {
    var input = pdfInput("pdf-file-input", rowIndex);
    var file = pdfFileAt(rowIndex);
    var name = pdfInput("pdf-file-name", rowIndex);
    var clear = pdfInput("pdf-file-clear", rowIndex);
    name.textContent = file ? file.name : input.disabled ? "対象外" : "またはドロップ";
    input.title = file ? file.name : input.disabled ? "対象外" : "クリックしてPDFを選択、またはこの行にドロップ";
    clear.textContent = resultWorkMode ? "ファイル削除" : "選択解除";
    setHidden(clear, input.disabled || (!resultWorkMode && !file));
  }

  function resetPdfSelection(rowIndex) {
    var input = pdfInput("pdf-file-input", rowIndex);
    input._selectedPdf = null;
    input.value = "";
    showPdfSelection(rowIndex);
  }

  function selectPdf(rowIndex, droppedFile) {
    var input = pdfInput("pdf-file-input", rowIndex);
    var file = droppedFile || (input.files && input.files[0]);
    var message = byId("form-message");
    if (file && !validPdfFile(file, resultWorkMode ? "結果PDF" : additionWorkMode ? "追加公告PDF" : "公告PDF")) {
      if (!droppedFile) { input.value = ""; }
      message.textContent = (rowIndex + 1) + "行目：読み込み可能な空でないPDFファイルを指定してください。";
      return;
    }
    if (droppedFile) { input.value = ""; }
    input._selectedPdf = file || null;
    showPdfSelection(rowIndex);
    unsaved = true;
    formDirty = true;
    message.textContent = (rowIndex + 1) + (file ? "行目のPDFを選択しました。" : "行目のPDFの選択を解除しました。");
    if (resultWorkMode) { updateResultPdfLink(rowIndex); }
    else { updatePdfLink(rowIndex); }
  }

  function isFileDrag(transfer) {
    if (!transfer) { return false; }
    var types = transfer.types;
    if (transfer.files && transfer.files.length) { return true; }
    // During dragover the FileList is normally protected until drop.
    if (!types) { return false; }
    return types.contains ? types.contains("Files") : Array.prototype.indexOf.call(types, "Files") >= 0;
  }

  function setupPdfDropGuard() {
    function guard(event) {
      if (event.defaultPrevented || !isFileDrag(event.dataTransfer)) { return; }
      // Do not open a missed PDF in this tab or interfere with HTML imports.
      if (event.target.id === "html-file" || event.target.id === "published-check-file") { return; }
      event.preventDefault();
      if (event.type === "dragover") { event.dataTransfer.dropEffect = "none"; }
    }
    document.addEventListener("dragover", guard);
    document.addEventListener("drop", guard);
  }

  function setupPdfDrop(row, rowIndex) {
    var input = pdfInput("pdf-file-input", rowIndex);
    function available() { return !input.disabled && !workflowBusy && !pendingSave; }
    row.ondragenter = row.ondragover = function (event) {
      if (!isFileDrag(event.dataTransfer)) { return; }
      event.preventDefault();
      event.dataTransfer.dropEffect = available() ? "copy" : "none";
      if (available()) { row.classList.add("pdf-drop-active"); }
    };
    row.ondragleave = function (event) {
      if (!event.relatedTarget || !row.contains(event.relatedTarget)) { row.classList.remove("pdf-drop-active"); }
    };
    row.ondrop = function (event) {
      row.classList.remove("pdf-drop-active");
      if (!isFileDrag(event.dataTransfer)) { return; }
      event.preventDefault();
      if (!available()) { return; }
      var files = event.dataTransfer.files;
      if (!files || files.length !== 1) {
        byId("form-message").textContent = "品目の行ごとにPDFを1ファイルずつドロップしてください。";
        return;
      }
      selectPdf(rowIndex, files[0]);
    };
  }

  function updatePdfLink(rowIndex) {
    if (resultWorkMode) { return; }
    var title = pdfInput("link-text-input", rowIndex).value.trim();
    var garrison = byId("garrison-input").value;
    var sequence = (filenameGenerationSequences[rowIndex] || 0) + 1;
    var fiscalYear = fiscalYearForBidDate(byId("date-input").value) || activeFiscalYear;
    filenameGenerationSequences[rowIndex] = sequence;
    filenameDirty[rowIndex] = false;
    filenamePending[rowIndex] = false;
    if (!title) {
      pdfInput("link-url-input", rowIndex).value = "";
      return;
    }
    // Keep the stored destination when editing metadata without a replacement PDF.
    var editingId = byId("announcement-id").value;
    var existingLink = editingId ? linksFor(editingId, listState(editingList).links)[rowIndex] : null;
    if (existingLink && existingLink.URL && !pdfFileAt(rowIndex)) {
      pdfInput("link-url-input", rowIndex).value = existingLink.URL;
      return;
    }
    if (!global.FilenameGenerator) {
      pdfInput("link-url-input", rowIndex).value = "";
      return;
    }
    filenamePending[rowIndex] = true;
    generatePdfName({
      title: title,
      garrison: garrison,
      category: byId("category-input").value,
      date: bidDateAsDate() || new Date()
    }, function (result) {
      if (sequence !== filenameGenerationSequences[rowIndex]) {
        return;
      }
      filenamePending[rowIndex] = false;
      pdfInput("link-url-input", rowIndex).value = uniquePdfUrl(DataService.getPublicationConfig(fiscalYear).pdfRoot.replace(/^\/+|\/+$/g, "") + "/" + result.fileName, rowIndex);
    }, function () {
      if (sequence !== filenameGenerationSequences[rowIndex]) {
        return;
      }
      pdfInput("link-url-input", rowIndex).value = "";
      filenamePending[rowIndex] = false;
      byId("form-message").innerHTML = "PDF表示名からPDFリンクを作成できません。読みやすい日本語で入力してください。";
    });
  }

  function updatePdfLinks() {
    var i;
    for (i = 0; i < PDF_ROW_COUNT; i += 1) {
      updatePdfLink(i);
    }
  }

  function setupPdfFilename() {
    byId("category-input").onchange = updatePdfLinks;
    byId("garrison-input").onchange = updatePdfLinks;
    var i;
    for (i = 0; i < PDF_ROW_COUNT; i += 1) {
      (function (rowIndex) {
        var input = pdfInput("link-text-input", rowIndex);
        function commit() {
          if (!filenameComposing[rowIndex] && filenameDirty[rowIndex]) { updatePdfLink(rowIndex); }
        }
        input.oninput = function () {
          filenameDirty[rowIndex] = true;
          filenameGenerationSequences[rowIndex] = (filenameGenerationSequences[rowIndex] || 0) + 1;
          filenamePending[rowIndex] = false;
        };
        input.oncompositionstart = function () { filenameComposing[rowIndex] = true; };
        input.oncompositionend = function () { filenameComposing[rowIndex] = false; filenameDirty[rowIndex] = true; };
        input.onkeydown = function (event) {
          event = event || global.event;
          if (event.isComposing || filenameComposing[rowIndex] || event.keyCode === 229) { return; }
          if (event.keyCode === 13 || event.key === "Enter") { event.preventDefault(); commit(); }
        };
        input.onblur = function () { filenameComposing[rowIndex] = false; commit(); };
        if (input.parentNode) { setupPdfDrop(input.parentNode, rowIndex); }
        pdfInput("pdf-file-input", rowIndex).onchange = function () { selectPdf(rowIndex); };
        pdfInput("pdf-file-clear", rowIndex).onclick = function () {
          if (workflowBusy || pendingSave || pdfInput("pdf-file-input", rowIndex).disabled) { return; }
          pdfInput("pdf-file-input", rowIndex).value = "";
          selectPdf(rowIndex);
        };
      }(i));
    }
  }

  function ensurePdfRows(count) {
    var template = pdfInput("link-text-input", 0).parentNode;
    while (PDF_ROW_COUNT < count) {
      var row = template.cloneNode(true), number = PDF_ROW_COUNT + 1;
      var nodes = row.getElementsByTagName("*");
      for (var i = 0; i < nodes.length; i += 1) {
        if (nodes[i].id) { nodes[i].id = nodes[i].id.replace(/-1$/, "-" + number); }
        if (nodes[i].getAttribute("for")) { nodes[i].setAttribute("for", nodes[i].getAttribute("for").replace(/-1$/, "-" + number)); }
        if (nodes[i].tagName.toLowerCase() === "input") { nodes[i].value = ""; nodes[i].disabled = false; }
        if (nodes[i].getAttribute("data-row") !== null) { nodes[i].setAttribute("data-row", String(number - 1)); }
        if (nodes[i].className === "pdf-row-number") { nodes[i].textContent = String(number); }
      }
      template.parentNode.appendChild(row);
      PDF_ROW_COUNT = number;
    }
    setupPdfFilename();
  }

  function pdfItemsHtml(links, kind, label) {
    return links.map(function (link) {
      return '<li style="white-space:normal;overflow:visible;">' + (label ? '<small>' + escapeHtml(label) + '</small> ' : '') +
        '<a class="pdf-preview-button" data-list="' + kind + '" data-link-id="' + escapeHtml(link.ID) + '" data-preview-url="' + escapeHtml(link.URL) + '" data-preview-type="' + escapeHtml(link.Type) + '" href="' + escapeHtml(DataService.getPublicLinkUrl(link.URL)) + '" target="kkkPdfViewer" rel="noopener noreferrer">' + escapeHtml(link.Text) + '</a> ' +
        '<button type="button" class="button button-small button-secondary pdf-preview-button" data-list="' + kind + '" data-link-id="' + escapeHtml(link.ID) + '" data-preview-url="' + escapeHtml(link.URL) + '" data-preview-type="' + escapeHtml(link.Type) + '" title="' + escapeHtml(pdfPreviewTitle(kind, link)) + '">PDF確認</button></li>';
    }).join("");
  }

  function showAdditionSource(task) {
    var panel = byId("addition-source-items");
    panel.innerHTML = '<div class="pdf-links-heading">登録済みの品目・PDF（参照専用）</div><ul class="link-list">' +
      pdfItemsHtml(linksFor(task.SourceAnnouncementID, allLinks), "published", "登録済み") + '</ul>';
    panel.style.display = "block";
    byId("pdf-editor-heading").textContent = "追加する品目・PDF";
    bindRowActions();
  }

  function resultPdfUrl(fileName) {
    var source = announcementById(editingResultSourceId, allAnnouncements);
    var fiscalYear = source ? itemFiscalYear(source) : fiscalYearForBidDate(byId("date-input").value);
    var root = DataService.getPublicationConfig(fiscalYear).pdfRoot || "R8/be";
    return String(root).replace(/^\/+|\/+$/g, "") + "/" + fileName;
  }

  function updateResultPdfLink(rowIndex) {
    var file = pdfFileAt(rowIndex);
    var sequence = (filenameGenerationSequences[rowIndex] || 0) + 1;
    filenameGenerationSequences[rowIndex] = sequence;
    if (!file) { clearResultPdf(rowIndex); return; }
    generatePdfName({ title: pdfInput("link-text-input", rowIndex).value, garrison: byId("garrison-input").value, category: "NEW", date: bidDateAsDate() }, function (result) {
      var name;
      if (sequence !== filenameGenerationSequences[rowIndex]) { return; }
      name = result.fileName.replace(/\.pdf$/i, "_kk.pdf");
      pdfInput("link-url-input", rowIndex).value = uniquePdfUrl(resultPdfUrl(name), rowIndex);
      byId("form-message").textContent = "結果PDFを選択しました。";
    }, function () {
      if (sequence !== filenameGenerationSequences[rowIndex]) { return; }
      resetPdfSelection(rowIndex);
      byId("form-message").textContent = "結果PDFのファイル名を作成できません。";
    });
  }

  function clearResultPdf(rowIndex) {
    if (!resultWorkMode) { return; }
    filenameGenerationSequences[rowIndex] = (filenameGenerationSequences[rowIndex] || 0) + 1;
    resetPdfSelection(rowIndex);
    if (pdfInput("link-text-input", rowIndex).value) {
      var source = announcementById(editingResultSourceId, allAnnouncements);
      pdfInput("link-url-input", rowIndex).value = DataService.getPublicationConfig(source ? itemFiscalYear(source) : activeFiscalYear).endedUrl;
    }
    byId("form-message").textContent = "結果PDFを削除し、掲載終了PDFへ戻しました。";
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isAllowed(value, allowedValues) {
    return allowedValues.indexOf(value) >= 0;
  }

  function normalizeCategory(value) {
    value = String(value || "");
    if (value === "") {
      return "";
    }
    if (value === "変更" || value === "削除") {
      return "";
    }
    return value === "結果" ? "結果" : "NEW";
  }

  function normalizeStatus(value) {
    value = String(value || "");
    if (value === "公開" || value === "公開済み") {
      return "公告反映済";
    }
    if (value === "公開待ち" || value === "公告追加作業" || value === "公告追加登録") { return value; }
    if (value === "下書き") {
      return "公告登録";
    }
    return value === "内容修正" || value === "入札終了登録" || value === "結果登録" || value === "公告反映済" || value === "結果反映済" ? value : "公告登録";
  }

  function normalizeAnnouncements(items) {
    var result = [];
    var i;
    var item;
    for (i = 0; i < items.length; i += 1) {
      item = items[i];
      item.Category = normalizeCategory(item.Category);
      item.Status = normalizeStatus(item.Status);
      item.FiscalYear = fiscalYearForBidDate(item.BidDate) || item.FiscalYear || "";
      result.push(item);
    }
    return result;
  }

  function listState(kind) {
    return kind === "planned" ? { announcements: plannedAnnouncements, links: plannedLinks } : { announcements: allAnnouncements, links: allLinks };
  }


  function isAdditionWork(item) { return !!item && item.WorkType === "ADDITION"; }

  function canEditAddition(task) {
    var user = DataService.getCurrentUser();
    return !!user && (adminActive || !task.ResultSubmittedById || String(task.ResultSubmittedById) === String(user.id));
  }

  function createAdditionWork() {
    if (!adminActive || workflowBusy || pendingSave) { return; }
    var source = announcementById(this.getAttribute("data-id"), allAnnouncements);
    if (!source || PublicationWorkflow.state(source) !== "公告掲載中" || !requireActiveFiscalYear(itemFiscalYear(source))) { return; }
    var exists = plannedAnnouncements.some(function (item) { return isAdditionWork(item) && String(item.SourceAnnouncementID) === String(source.ID); });
    if (exists) { byId("form-message").textContent = "この公告の追加作業は既に公告予定リストにあります。"; return; }
    var user = DataService.getCurrentUser();
    if (!user) { return; }
    var task = { ID: nextId(plannedAnnouncements), AuthorId: String(user.id), AuthorName: user.name, Created: new Date().toISOString(),
      Category: "NEW", Garrison: source.Garrison, BidDate: source.BidDate, HideBidDate: source.HideBidDate || "", FiscalYear: itemFiscalYear(source),
      Remarks: source.Remarks || "", Sort: "0", Status: "公告追加作業",
      ListKind: "planned", WorkType: "ADDITION", SourceAnnouncementID: String(source.ID), WorkflowKey: "ADDITION:" + source.ID };
    var savedOperation;
    function applied() {
      recordOperation(task, savedOperation);
      plannedAnnouncements.unshift(task); preservePlannedOrder = true;
      unsaved = !DataService.isSharePoint(); filterAnnouncements();
      byId("form-message").textContent = "公告予定リストに公告追加作業を作成しました。追加する品名とPDFを登録してください。";
    }
    if (!DataService.isSharePoint()) { applied(); return; }
    var payload = announcementPayload(task);
    runSave([function (ok, fail) {
      DataService.add("announcements", payload, function (saved, metadata) {
        task.Id = saved.Id || saved.ID; task.ID = String(task.Id);
        if (saved.Created) { task.Created = saved.Created; }
        savedOperation = metadata; ok();
      }, fail);
    }], applied, "公告追加作業の作成");
  }

  function beginAdditionWork() {
    if (workflowBusy || pendingSave) { return; }
    var task = announcementById(this.getAttribute("data-id"), plannedAnnouncements);
    var source = task && announcementById(task.SourceAnnouncementID, allAnnouncements);
    if (!isAdditionWork(task) || !source || !canEditAddition(task)) {
      byId("form-message").textContent = "追加作業の対象または編集権限を確認できません。"; return;
    }
    if (PublicationWorkflow.state(source) !== "公告掲載中" || !requireActiveFiscalYear(itemFiscalYear(source))) {
      byId("form-message").textContent = "元の公告が掲載中ではないため追加できません。"; return;
    }
    clearForm(); additionWorkMode = true;
    byId("announcement-form").setAttribute("data-metadata-locked", "true");
    editingList = "planned";
    byId("announcement-id").value = task.ID;
    byId("category-input").value = "NEW";
    byId("garrison-input").value = source.Garrison;
    byId("date-input").value = source.BidDate;
    byId("hide-bid-date").checked = PublicationWorkflow.hideBidDate(source); syncDatePicker();
    byId("status-input").value = "公告登録";
    byId("remarks-input").value = source.Remarks || "";
    ["category-input", "garrison-input", "status-input", "date-picker-button", "date-picker-input", "hide-bid-date"].forEach(function (id) { byId(id).disabled = true; });
    byId("remarks-input").readOnly = true;
    var links = linksFor(task.ID, plannedLinks);
    ensurePdfRows(links.length);
    showAdditionSource(task);
    for (var i = 0; i < PDF_ROW_COUNT; i += 1) {
      pdfInput("link-text-input", i).value = links[i] ? links[i].Text : "";
      pdfInput("link-url-input", i).value = links[i] ? links[i].URL : "";
      pdfInput("link-url-input", i).readOnly = true;
    }
    byId("editor-title").textContent = "公告追加作業（元公告ID：" + source.ID + "）";
    byId("cancel-edit").className = "button button-secondary";
    byId("form-message").textContent = "追加分の品名・PDFだけを登録してください。元の公告は変更されません。";
    if (byId("announcement-form").scrollIntoView) { byId("announcement-form").scrollIntoView(); }
  }

  function saveAdditionWork() {
    var task = announcementById(byId("announcement-id").value, plannedAnnouncements);
    var source = task && announcementById(task.SourceAnnouncementID, allAnnouncements);
    if (!isAdditionWork(task) || !source || !canEditAddition(task) || PublicationWorkflow.state(source) !== "公告掲載中") {
      byId("form-message").textContent = "追加対象または権限を確認できません。"; return false;
    }
    if (!requireActiveFiscalYear(itemFiscalYear(source))) { return false; }
    if (filenameComposing.some(function (v) { return v; })) { byId("form-message").textContent = "品名の変換を確定してください。"; return false; }
    filenameDirty.forEach(function (dirty, i) { if (dirty) { updatePdfLink(i); } });
    if (filenamePending.some(function (v) { return v; })) { byId("form-message").textContent = "PDF名の作成後にもう一度保存してください。"; return false; }
    var old = linksFor(task.ID, plannedLinks), rows = [], files = {}, user = DataService.getCurrentUser();
    for (var i = 0; i < PDF_ROW_COUNT; i += 1) {
      var text = pdfInput("link-text-input", i).value.trim(), url = pdfInput("link-url-input", i).value;
      var file = pdfFileAt(i);
      if (!text && !file) { continue; }
      if (!text || !url || (!file && !(old[i] && old[i].URL === url)) || (file && !validPdfFile(file, "追加公告PDF"))) {
        byId("form-message").textContent = (i + 1) + "行目の追加する品名とPDFを確認してください。"; return false;
      }
      rows.push({text:text, url:url, file:file, old:old[i]});
    }
    if (!rows.length) { byId("form-message").textContent = "追加する品名とPDFを1件以上登録してください。"; return false; }
    var links = rows.map(function (row, index) {
      var link = row.old || { ID: nextLinkId(plannedLinks), KokokuID: String(task.ID) };
      link.Text = row.text; link.URL = row.url; link.FileName = fileNameFromUrl(row.url); link.Type = "公告"; link.Sort = String(index + 1);
      if (!row.old) { plannedLinks.push(link); }
      if (row.file) { files[pdfKey("planned", link.ID)] = row.file; selectedPdfFiles[pdfKey("planned", link.ID)] = row.file; }
      return link;
    });
    var removed = old.filter(function (link) { return links.indexOf(link) < 0; });
    removed.forEach(function (link) { plannedLinks.splice(plannedLinks.indexOf(link), 1); delete selectedPdfFiles[pdfKey("planned", link.ID)]; });
    task.Status = "公告追加登録"; task.Category = "NEW"; task.Garrison = source.Garrison; task.BidDate = source.BidDate; task.HideBidDate = source.HideBidDate || "";
    task.Remarks = source.Remarks || "";
    task.ResultSubmittedById = String(user.id); task.ResultSubmittedByName = user.name; task.ResultSubmittedAt = new Date().toISOString();
    clearForm();
    byId("form-message").textContent = DataService.isSharePoint() ? "追加公告を保存しています..." : "追加公告を保存しました。管理者が本リストへ登録すると元の公告に追加されます。";
    persistAnnouncement("planned", task, links, false, files, removed);
    return false;
  }

  function publishAdditionWork(task) {
    var source = announcementById(task.SourceAnnouncementID, allAnnouncements);
    var links = linksFor(task.ID, plannedLinks);
    if (!adminActive || !source || PublicationWorkflow.state(source) !== "公告掲載中" || task.Status !== "公告追加登録" || !links.length) {
      byId("form-message").textContent = "掲載中の元公告と保存済みの追加公告を確認してください。"; return;
    }
    if (!requireActiveFiscalYear(itemFiscalYear(source))) { return; }
    var lastSort = linksFor(source.ID, allLinks).reduce(function (n, link) { return Math.max(n, Number(link.Sort || 0)); }, 0);
    var tasks = [], patch = {Status:"公開待ち", PublicState:"公告掲載中"};
    links.forEach(function (link, index) {
      if (DataService.isSharePoint()) { tasks.push(function (ok, fail) {
        DataService.update("links", link.Id || link.ID, {KokokuID:String(source.Id || source.ID), Sort:String(lastSort + index + 1)}, ok, fail);
      }); }
    });
    if (DataService.isSharePoint()) { publishWorkTasks(tasks, source, patch, task, []); }
    function applied() {
      links.forEach(function (link, index) {
        var file = selectedPdfFiles[pdfKey("planned", link.ID)];
        delete selectedPdfFiles[pdfKey("planned", link.ID)];
        plannedLinks.splice(plannedLinks.indexOf(link), 1);
        if (!DataService.isSharePoint()) { link.ID = nextLinkId(allLinks); }
        link.KokokuID = String(source.ID); link.Sort = String(lastSort + index + 1); allLinks.push(link);
        if (file) { selectedPdfFiles[pdfKey("published", link.ID)] = file; }
      });
      if (!DataService.isSharePoint()) { applyLocalChange(source, patch); }
      plannedAnnouncements.splice(plannedAnnouncements.indexOf(task), 1);
      unsaved = !DataService.isSharePoint(); clearForm(); filterAnnouncements();
      byId("form-message").textContent = "元の公告を保持して追加公告を末尾へ登録しました。ZIP作成までは公開待ちです。";
    }
    if (DataService.isSharePoint()) { runSave(tasks, applied, "追加公告の反映"); } else { applied(); }
  }

  function isResultWork(item) {
    return item && item.WorkType === "RESULT";
  }

  // 結果の登録・修正はログイン中の全員が可能。本リストへの反映と削除は管理者のみ。
  function editableResultSource(task, user) {
    if (!isResultWork(task) || !task.SourceAnnouncementID || !user || !String(user.id || "").trim()) { return null; }
    return announcementById(task.SourceAnnouncementID, allAnnouncements);
  }

  function canManageAnnouncement(item, kind, active) {
    if (kind === "planned" && isResultWork(item)) { return !!editableResultSource(item, DataService.getCurrentUser()); }
    return DataService.canManageAnnouncement(item, kind, active);
  }

  function resultWorkBySource(sourceId, includeVirtual) {
    var i;
    for (i = 0; i < plannedAnnouncements.length; i += 1) {
      if (isResultWork(plannedAnnouncements[i]) && String(plannedAnnouncements[i].SourceAnnouncementID) === String(sourceId) && (includeVirtual || !plannedAnnouncements[i]._virtualResult)) {
        return plannedAnnouncements[i];
      }
    }
    return null;
  }

  function sourceHasPublishedResult(source) {
    var links = linksFor(source.ID, allLinks);
    var i;
    if (source.ResultSubmittedAt) { return true; }
    for (i = 0; i < links.length; i += 1) {
      if (links[i].Type === "結果") { return true; }
    }
    return false;
  }

  function syncVirtualResultWork() {
    var keptAnnouncements = [];
    var keptLinks = [];
    var i;
    var j;
    var source;
    var sourceLinks;
    var task;
    for (i = 0; i < plannedAnnouncements.length; i += 1) {
      if (!plannedAnnouncements[i]._virtualResult) { keptAnnouncements.push(plannedAnnouncements[i]); }
    }
    for (i = 0; i < plannedLinks.length; i += 1) {
      if (!plannedLinks[i]._virtualResult) { keptLinks.push(plannedLinks[i]); }
    }
    plannedAnnouncements = keptAnnouncements;
    plannedLinks = keptLinks;
    for (i = 0; i < allAnnouncements.length; i += 1) {
      source = allAnnouncements[i];
      if (PublicationWorkflow.state(source) !== "掲載終了" || sourceHasPublishedResult(source) || resultWorkBySource(source.ID, false)) { continue; }
      task = {
        ID: "result-" + source.ID,
        AuthorId: source.AuthorId || "",
        AuthorName: source.AuthorName || "元の投稿者不明",
        Created: source.Created || "",
        EditorId: source.EditorId || "", EditorName: source.EditorName || "", Modified: source.Modified || "",
        Category: "結果",
        Garrison: source.Garrison,
        BidDate: source.BidDate, HideBidDate: source.HideBidDate || "",
        FiscalYear: itemFiscalYear(source),
        Remarks: source.Remarks,
        Sort: String(plannedAnnouncements.length + 1),
        Status: "結果作業",
        OperationDate: source.OperationDate || "",
        ListKind: "planned",
        WorkType: "RESULT",
        SourceAnnouncementID: String(source.ID),
        WorkflowKey: "RESULT:" + source.ID,
        _virtualResult: true
      };
      plannedAnnouncements.push(task);
      sourceLinks = linksFor(source.ID, allLinks);
      for (j = 0; j < sourceLinks.length; j += 1) {
        var endedUrl = DataService.getPublicationConfig(itemFiscalYear(source)).endedUrl;
        plannedLinks.push({ ID: "result-link-" + source.ID + "-" + j, KokokuID: task.ID, Text: sourceLinks[j].Text, FileName: fileNameFromUrl(endedUrl), URL: endedUrl, Type: "掲載終了", Sort: String(j + 1), _virtualResult: true });
      }
    }
  }

  function setResultFormMode(active, resultCount) {
    byId("announcement-form").setAttribute("data-metadata-locked", active ? "true" : "false");
    byId("addition-source-items").style.display = "none";
    byId("addition-source-items").innerHTML = "";
    byId("pdf-editor-heading").textContent = "品目・PDFリンク";
    additionWorkMode = false;
    byId("remarks-input").readOnly = false;
    for (var ai = 0; ai < PDF_ROW_COUNT; ai += 1) { pdfInput("link-url-input", ai).readOnly = false; }
    var i;
    resultWorkMode = active;
    byId("category-input").disabled = active;
    byId("garrison-input").disabled = active;
    byId("date-input").readOnly = true;
    byId("date-picker-button").disabled = active;
    byId("date-picker-input").disabled = active;
    byId("hide-bid-date").disabled = active;
    byId("status-input").disabled = active;
    for (i = 0; i < PDF_ROW_COUNT; i += 1) {
      pdfInput("link-text-input", i).readOnly = active;
      pdfInput("pdf-file-input", i).disabled = active && i >= resultCount;
      resetPdfSelection(i);
    }
    if (!active) { editingResultSourceId = ""; }
  }

  function publicationData(fiscalYear) {
    var year = fiscalYear || activeFiscalYear;
    var announcements = allAnnouncements.filter(function (item) { return itemFiscalYear(item) === year; });
    var ids = {};
    var links;
    announcements.forEach(function (item) { ids[String(item.ID)] = true; });
    links = allLinks.filter(function (link) { return ids[String(link.KokokuID)] === true; });
    return PublicationWorkflow.candidate(announcements, links, DataService.getPublicationConfig(year).endedUrl);
  }

  function saveWorkflowItem(item, patch, success, error, database) {
    function saved() {
      Object.keys(patch).forEach(function (key) { item[key] = patch[key]; });
      success();
    }
    if (DataService.isSharePoint()) { DataService.saveMaintenance(item, patch, saved, error, database); }
    else { unsaved = true; saved(); }
  }

  function verifyPublication() {
    if (!adminActive || workflowBusy || pendingSave) { return; }
    var file = byId("published-check-file").files[0];
    if (!file) { byId("published-check-message").textContent = "公開サイトから取得したHTMLを選択してください。"; return; }
    workflowBusy = true;
    function fail(message) { workflowBusy = false; byId("published-check-message").textContent = message || "反映記録の保存に失敗しました。再読込して状態を確認してください。"; }
    HtmlImport.readFile(file, function (source) {
      var expected;
      try {
        expected = publicationData(activeFiscalYear);
        if (PublicationWorkflow.signature(expected, DataService.getPublicLinkUrl) !== PublicationWorkflow.signature(HtmlImport.parse(source), DataService.getPublicLinkUrl)) { fail("公開予定とHTMLが一致しません。反映済みにはしていません。"); return; }
      } catch (error) { fail(error.message); return; }
      var verifiedItems = allAnnouncements.filter(function (item) { return itemFiscalYear(item) === activeFiscalYear; });
      var index = 0, timestamp = new Date().toISOString();
      function next() {
        if (index === verifiedItems.length) { workflowBusy = false; filterAnnouncements(); byId("published-check-message").textContent = activeFiscalYear + "年度の公開HTMLとの一致を確認しました。"; return; }
        saveWorkflowItem(verifiedItems[index++], { VerifiedAt: timestamp }, next, function () { fail(); });
      }
      next();
    }, function () { fail("HTMLファイルを読み込めません。"); });
  }

  function pdfKey(kind, linkId) {
    return kind + ":" + linkId;
  }

  function linksFor(announcementId, sourceLinks) {
    var result = [];
    var i;
    sourceLinks = sourceLinks || allLinks;
    for (i = 0; i < sourceLinks.length; i += 1) {
      if (String(sourceLinks[i].KokokuID) === String(announcementId)) {
        result.push(sourceLinks[i]);
      }
    }
    result.sort(function (left, right) {
      return parseInt(left.Sort, 10) - parseInt(right.Sort, 10);
    });
    return result;
  }

  function announcementById(announcementId, sourceAnnouncements) {
    var i;
    sourceAnnouncements = sourceAnnouncements || allAnnouncements;
    for (i = 0; i < sourceAnnouncements.length; i += 1) {
      if (String(sourceAnnouncements[i].ID) === String(announcementId)) {
        return sourceAnnouncements[i];
      }
    }
    return null;
  }

  function linkById(linkId, sourceLinks) {
    var i;
    for (i = 0; i < sourceLinks.length; i += 1) {
      if (String(sourceLinks[i].ID) === String(linkId)) { return sourceLinks[i]; }
    }
    return null;
  }

  function pdfPreviewTitle(kind, link) {
    var file = link.Type !== "掲載終了" ? selectedPdfFiles[pdfKey(kind, link.ID)] : null;
    if (file) { return "選択中のPDF: " + (file.name || link.FileName || "document.pdf"); }
    return (DataService.isSharePoint() && link.Type !== "掲載終了" ?
      DataService.getPdfPreviewUrl(link.URL, link.FileName) : DataService.getPublicLinkUrl(link.URL)) ||
      "PDFの保存先を確認できません。";
  }

  function openPdfWindow(url) {
    try {
      if (pdfWindow && !pdfWindow.closed) {
        pdfWindow.location.href = url;
        pdfWindow.focus();
        return pdfWindow;
      }
    } catch (ignore) { pdfWindow = null; }
    pdfWindow = global.open(url, "kkkPdfViewer", "width=1100,height=850,resizable=yes,scrollbars=yes");
    if (pdfWindow) {
      try { pdfWindow.opener = null; pdfWindow.focus(); } catch (ignoreFocus) {}
    }
    return pdfWindow;
  }

  function previewPdf(event) {
    event = event || global.event;
    if (event) { if (event.preventDefault) { event.preventDefault(); } event.returnValue = false; }
    var kind = this.getAttribute("data-list") || "planned";
    var state = listState(kind);
    var link = linkById(this.getAttribute("data-link-id"), state.links);
    var previewType = this.getAttribute("data-preview-type") || (link && link.Type) || "";
    var previewUrl = this.getAttribute("data-preview-url") || (link && link.URL) || "";
    var file = link && previewType !== "掲載終了" ? selectedPdfFiles[pdfKey(kind, link.ID)] : null;
    var url;
    var opened;
    if (!link) {
      byId("form-message").textContent = "確認するPDFの情報が見つかりません。再読込してください。";
      return;
    }
    if (file && global.navigator.msSaveOrOpenBlob) {
      global.navigator.msSaveOrOpenBlob(file, link.FileName || file.name || "document.pdf");
      byId("form-message").textContent = "選択中のPDFを開きました。";
      return;
    }
    if (file) {
      if (!global.URL || !global.URL.createObjectURL) {
        byId("form-message").textContent = "このブラウザーでは選択中のPDFを確認できません。";
        return;
      }
      url = global.URL.createObjectURL(file);
      opened = openPdfWindow(url);
      if (!opened) {
        global.URL.revokeObjectURL(url);
        byId("form-message").textContent = "PDFを開けません。ポップアップを許可してください。";
        return;
      }
      global.setTimeout(function () { global.URL.revokeObjectURL(url); }, 60000);
    } else {
      url = DataService.isSharePoint() && previewType !== "掲載終了" ? DataService.getPdfPreviewUrl(previewUrl, link.FileName) : DataService.getPublicLinkUrl(previewUrl);
      if (!url) {
        byId("form-message").textContent = "PDFの保存先を確認できません。PDFを選択するか、設定を確認してください。";
        return;
      }
      opened = openPdfWindow(url);
      if (!opened) {
        byId("form-message").textContent = "PDFを開けません。ポップアップを許可してください。";
        return;
      }
    }
    try { opened.opener = null; } catch (ignore) {}
    byId("form-message").textContent = "PDFを別画面で開きました。";
  }

  function bidDateSortValue(value) {
    var match = String(value || "").trim().match(/^(R|令和)?\s*(\d+)[.\/年-](\d+)[.\/月-](\d+)日?$/i);
    if (!match) { return null; }
    var year = Number(match[2]) + (match[1] ? 2018 : 0), month = Number(match[3]), day = Number(match[4]);
    var date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? year * 10000 + month * 100 + day : null;
  }

  function displayAnnouncements(kind, announcements) {
    var direction = displayDateSort[kind];
    if (!direction) { return announcements.slice(); }
    return announcements.map(function (item, index) { return {item:item, index:index, date:bidDateSortValue(item.BidDate)}; }).sort(function (a, b) {
      if (a.date === b.date) { return a.index - b.index; }
      if (a.date === null) { return 1; }
      if (b.date === null) { return -1; }
      return direction === "asc" ? a.date - b.date : b.date - a.date;
    }).map(function (entry) { return entry.item; });
  }

  function dueFilterActive(kind) {
    return kind === "published" && byId("published-due-filter").checked;
  }

  function renderList(kind, announcements, now) {
    var state = listState(kind);
    var orderLocked = displayDateSort[kind] || dueFilterActive(kind);
    var listElement = byId(kind === "planned" ? "planned-announcement-list" : "announcement-list");
    var countElement = byId(kind === "planned" ? "planned-record-count" : "record-count");
    var canOperate;
    var html = [];
    var i;
    var links;
    var j;
    var categoryClass;
    var upDisabled;
    var downDisabled;
    var statusText;

    announcements = displayAnnouncements(kind, announcements);
    var displayedIds = announcements.map(function (item) { return String(item.ID); });
    var linkCount = state.links.filter(function (item) { return displayedIds.indexOf(String(item.KokokuID)) >= 0; }).length;
    var referenceCount = kind === "planned" ? announcements.reduce(function (count, item) {
      return count + (isAdditionWork(item) ? linksFor(item.SourceAnnouncementID, allLinks).length : 0);
    }, 0) : 0;
    countElement.textContent = "公告 " + announcements.length + "件（リンク " + linkCount + "件" + (referenceCount ? "・元公告の参照 " + referenceCount + "件" : "") + "）";
    if (!announcements.length) {
      listElement.innerHTML = '<tr><td colspan="' + "13" + '" class="empty-row">該当する公告はありません。</td></tr>';
      return;
    }

    for (i = 0; i < announcements.length; i += 1) {
      canOperate = canManageAnnouncement(announcements[i], kind, adminActive);
      links = linksFor(announcements[i].ID, state.links);
      if (kind === "published" && announcements[i].PublicState && announcements[i].PublicState !== "公告掲載中") {
        try { links = PublicationWorkflow.candidate([announcements[i]], links, DataService.getPublicationConfig(itemFiscalYear(announcements[i])).endedUrl).links; } catch (error) { links = []; }
      }
      categoryClass = announcements[i].Category === "NEW" ? "category" : "category category-change";
      upDisabled = i === 0 || orderLocked ? " disabled" : "";
      downDisabled = i === announcements.length - 1 || orderLocked ? " disabled" : "";
      html.push("<tr>");
      html.push("<td class=\"id-cell\">");
      if (adminActive && !announcements[i]._virtualResult) {
        html.push("<span class=\"order-controls\"><button type=\"button\" class=\"button order-button order-up-button\" data-list=\"" + kind + "\" data-id=\"" + escapeHtml(announcements[i].ID) + "\" aria-label=\"上へ移動\"" + upDisabled + ">↑</button><button type=\"button\" class=\"button order-button order-down-button\" data-list=\"" + kind + "\" data-id=\"" + escapeHtml(announcements[i].ID) + "\" aria-label=\"下へ移動\"" + downDisabled + ">↓</button></span>");
      }
      html.push('<span title="管理ID: ' + escapeHtml(announcements[i].ID) + '">' + (announcements.length - i) + '</span><br><small class="management-id">ID: ' + escapeHtml(announcements[i].ID) + '</small></td>');
      html.push("<td class=\"year-cell\">" + escapeHtml(itemFiscalYear(announcements[i]) || "不明") + "</td>");
      html.push("<td class=\"actions\">");
      if (canOperate && !isResultWork(announcements[i]) && !isAdditionWork(announcements[i])) {
        html.push("<button type=\"button\" class=\"button button-small edit-button\" data-list=\"" + kind + "\" data-id=\"" + escapeHtml(announcements[i].ID) + "\">修正</button> <button type=\"button\" class=\"button button-small button-danger delete-button\" data-list=\"" + kind + "\" data-id=\"" + escapeHtml(announcements[i].ID) + "\">削除</button>");
      }
      if (kind === "planned" && adminActive && !announcements[i]._virtualResult && (isResultWork(announcements[i]) || isAdditionWork(announcements[i]))) {
        html.push('<button type="button" class="button button-small button-danger delete-button" data-list="planned" data-id="' + escapeHtml(announcements[i].ID) + '">削除</button>');
      }
      if (kind === "planned" && isAdditionWork(announcements[i])) {
        html.push('<button type="button" class="button button-small addition-work-button" data-id="' + escapeHtml(announcements[i].ID) + '">公告追加作業</button>');
      }
      if (kind === "planned" && isResultWork(announcements[i]) && canOperate) {
        html.push("<button type=\"button\" class=\"button button-small result-work-button\" data-id=\"" + escapeHtml(announcements[i].ID) + "\">結果作業</button>");
      }
      if (kind === "planned" && adminActive && !announcements[i]._virtualResult) {
        html.push(" <button type=\"button\" class=\"button button-small move-button publish-button\" data-list=\"planned\" data-id=\"" + escapeHtml(announcements[i].ID) + "\">本リストへ登録</button>");
      }
      if (kind === "published" && adminActive && !announcements[i].PublicState) {
        html.push(" <button type=\"button\" class=\"button button-small move-button return-button\" data-list=\"published\" data-id=\"" + escapeHtml(announcements[i].ID) + "\">予定へ差し戻し</button>");
      }
      if (kind === "published" && adminActive && PublicationWorkflow.state(announcements[i]) === "公告掲載中") {
        html.push(" <button type=\"button\" class=\"button button-small button-secondary end-publication-button\" data-id=\"" + escapeHtml(announcements[i].ID) + "\">掲載終了</button>");
      }
      if (kind === "published" && adminActive && PublicationWorkflow.state(announcements[i]) === "公告掲載中") {
        html.push(' <button type="button" class="button button-small button-secondary create-addition-button" data-id="' + escapeHtml(announcements[i].ID) + '">公告追加</button>');
      }
      if (!canOperate && !adminActive && !isResultWork(announcements[i]) && !isAdditionWork(announcements[i])) {
        html.push("—");
      }
      html.push("</td>");
      var original = originalPosting(announcements[i]);
      html.push('<td class="author-cell">' + escapeHtml(personText(announcements[i], "Editor")) + '</td>');
      html.push('<td class="operation-date-cell">' + escapeHtml(postingDateText(announcements[i].OperationDate || announcements[i].Modified)) + '</td>');
      html.push('<td class="author-cell">' + escapeHtml(personText(original, "Author")) + '</td>');
      html.push('<td class="operation-date-cell">' + escapeHtml(postingDateText(original.Created)) + '</td>');
      statusText = listStatus(kind, announcements[i]);
      html.push('<td class="status-cell">' + (kind === "published" && statusText === "公開待ち" ? '<strong style="color:#e53935;font-weight:700;">' + escapeHtml(statusText) + '</strong>' : escapeHtml(statusText)));
      if (kind === "published" && announcements[i].Status === "公開待ち" && PublicationWorkflow.state(announcements[i]) === "掲載終了") { html.push('<br><small><strong style="color:#e53935;font-weight:700;">ZIP未作成</strong></small>'); }
      if (kind === "published" && PublicationWorkflow.due(announcements[i], now)) { html.push('<br><strong class="due-notice">掲載終了の確認対象</strong>'); }
      html.push('</td>');
      html.push("<td><span class=\"" + categoryClass + "\">" + escapeHtml(announcements[i].Category) + "</span></td>");
      html.push("<td class=\"garrison-cell\">" + escapeHtml(announcements[i].Garrison) + "</td>");
      html.push("<td class=\"subject-cell\"><ul class=\"link-list\">");
      if (kind === "planned" && isAdditionWork(announcements[i])) {
        html.push(pdfItemsHtml(linksFor(announcements[i].SourceAnnouncementID, allLinks), "published", "登録済み"));
        html.push(pdfItemsHtml(links, kind, "追加"));
        if (!links.length) { html.push("<li>追加公告PDF：未登録</li>"); }
      } else {
        html.push(pdfItemsHtml(links, kind, ""));
        if (!links.length) { html.push("<li>（PDF未登録）</li>"); }
      }
      html.push("</ul></td>");
      html.push("<td>" + escapeHtml(announcements[i].BidDate) + (PublicationWorkflow.hideBidDate(announcements[i]) ? "<br><small>公開時は非表示</small>" : "") + "</td>");
      html.push("<td class=\"remarks-cell\">" + escapeHtml(announcements[i].Remarks) + "</td>");
      html.push("</tr>");
    }
    listElement.innerHTML = html.join("");
    bindRowActions();
  }

  function render(announcements) {
    renderList("published", announcements || allAnnouncements);
  }

  function bindRowActions() {
    var addButtons = document.getElementsByClassName("create-addition-button");
    var workButtons = document.getElementsByClassName("addition-work-button");
    for (var ai = 0; ai < addButtons.length; ai += 1) { addButtons[ai].onclick = createAdditionWork; }
    for (var wi = 0; wi < workButtons.length; wi += 1) { workButtons[wi].onclick = beginAdditionWork; }
    var editButtons = document.getElementsByClassName("edit-button");
    var deleteButtons = document.getElementsByClassName("delete-button");
    var publishButtons = document.getElementsByClassName("publish-button");
    var returnButtons = document.getElementsByClassName("return-button");
    var orderUpButtons = document.getElementsByClassName("order-up-button");
    var orderDownButtons = document.getElementsByClassName("order-down-button");
    var pdfPreviewButtons = document.getElementsByClassName("pdf-preview-button");
    var endPublicationButtons = document.getElementsByClassName("end-publication-button");
    var resultWorkButtons = document.getElementsByClassName("result-work-button");
    var i;
    for (i = 0; i < editButtons.length; i += 1) {
      editButtons[i].onclick = beginEdit;
    }
    for (i = 0; i < deleteButtons.length; i += 1) {
      deleteButtons[i].onclick = deleteAnnouncement;
    }
    for (i = 0; i < publishButtons.length; i += 1) {
      publishButtons[i].onclick = moveAnnouncement;
    }
    for (i = 0; i < returnButtons.length; i += 1) {
      returnButtons[i].onclick = moveAnnouncement;
    }
    for (i = 0; i < orderUpButtons.length; i += 1) {
      orderUpButtons[i].onclick = moveAnnouncementOrder;
    }
    for (i = 0; i < orderDownButtons.length; i += 1) {
      orderDownButtons[i].onclick = moveAnnouncementOrder;
    }
    for (i = 0; i < pdfPreviewButtons.length; i += 1) {
      pdfPreviewButtons[i].onclick = previewPdf;
    }
    for (i = 0; i < endPublicationButtons.length; i += 1) {
      endPublicationButtons[i].onclick = endPublication;
    }
    for (i = 0; i < resultWorkButtons.length; i += 1) {
      resultWorkButtons[i].onclick = beginResultWork;
    }
  }

  function resetFilenameWork() {
    filenameDirty = []; filenamePending = []; filenameComposing = [];
    for (var row = 0; row < PDF_ROW_COUNT; row += 1) { filenameGenerationSequences[row] = (filenameGenerationSequences[row] || 0) + 1; }
  }

  function beginEdit() {
    resetFilenameWork();
    if (workflowBusy || pendingSave) { return; }
    var kind = this.getAttribute("data-list") || "planned";
    var state = listState(kind);
    var announcement = announcementById(this.getAttribute("data-id"), state.announcements);
    var links;
    if (isResultWork(announcement)) { beginResultWork.call(this); return; }
    if (isAdditionWork(announcement)) { beginAdditionWork.call(this); return; }
    if (!canManageAnnouncement(announcement, kind, adminActive)) {
      return;
    }
    if (!announcement) {
      return;
    }
    setResultFormMode(false);
    editingList = kind;
    links = linksFor(announcement.ID, state.links);
    ensurePdfRows(links.length);
    byId("announcement-id").value = announcement.ID;
    byId("category-input").value = announcement.Category;
    byId("garrison-input").value = announcement.Garrison;
    byId("date-input").value = announcement.BidDate;
    byId("hide-bid-date").checked = PublicationWorkflow.hideBidDate(announcement);
    syncDatePicker();
    byId("status-input").value = announcement.Status || "公告登録";
    byId("remarks-input").value = announcement.Remarks;
    var rowIndex;
    for (rowIndex = 0; rowIndex < PDF_ROW_COUNT; rowIndex += 1) {
      pdfInput("link-text-input", rowIndex).value = links.length > rowIndex ? links[rowIndex].Text : "";
      pdfInput("link-url-input", rowIndex).value = links.length > rowIndex ? links[rowIndex].URL : "";
    }
    byId("editor-title").innerHTML = "公告を修正";
    byId("cancel-edit").className = "button button-secondary";
    byId("form-message").innerHTML = "修正内容を入力して保存してください。";
    if (byId("announcement-form").scrollIntoView) {
      byId("announcement-form").scrollIntoView();
    }
  }

  function beginResultWork() {
    resetFilenameWork();
    if (workflowBusy || pendingSave) { return; }
    var task = announcementById(this.getAttribute("data-id"), plannedAnnouncements);
    var source = editableResultSource(task, DataService.getCurrentUser());
    var links;
    var rowIndex;
    if (!source) {
      byId("form-message").textContent = "結果作業の対象またはログインユーザーを確認できません。再読込してください。";
      return;
    }
    if (!requireActiveFiscalYear(itemFiscalYear(source))) { return; }
    links = linksFor(task.ID, plannedLinks);
    ensurePdfRows(links.length);
    editingList = "planned";
    editingResultSourceId = String(source.ID);
    setResultFormMode(true, links.length);
    byId("announcement-id").value = task.ID;
    byId("category-input").value = "結果";
    byId("garrison-input").value = source.Garrison;
    byId("date-input").value = source.BidDate;
    byId("hide-bid-date").checked = PublicationWorkflow.hideBidDate(source);
    syncDatePicker();
    byId("status-input").value = "結果登録";
    byId("remarks-input").value = task.Remarks || source.Remarks || "";
    for (rowIndex = 0; rowIndex < PDF_ROW_COUNT; rowIndex += 1) {
      pdfInput("link-text-input", rowIndex).value = links.length > rowIndex ? links[rowIndex].Text : "";
      pdfInput("link-url-input", rowIndex).value = links.length > rowIndex ? links[rowIndex].URL : "";
    }
    byId("editor-title").innerHTML = "結果作業";
    byId("cancel-edit").className = "button button-secondary";
    byId("form-message").innerHTML = "結果PDFを選択して保存してください。";
    if (byId("announcement-form").scrollIntoView) { byId("announcement-form").scrollIntoView(); }
  }

  function clearForm() {
    additionWorkMode = false;
    byId("remarks-input").readOnly = false;
    for (var ai = 0; ai < PDF_ROW_COUNT; ai += 1) { pdfInput("link-url-input", ai).readOnly = false; }
    resetFilenameWork();
    formDirty = false;
    setResultFormMode(false);
    byId("announcement-form").reset();
    setDefaultBidDate();
    byId("announcement-id").value = "";
    updatePdfLinks();
    byId("editor-title").innerHTML = "公告を新規登録";
    byId("cancel-edit").className = "button button-secondary hidden";
    byId("form-message").innerHTML = "";
    editingList = "planned";
  }

  function nextId(sourceAnnouncements) {
    var max = 0;
    var i;
    sourceAnnouncements = sourceAnnouncements || allAnnouncements;
    for (i = 0; i < sourceAnnouncements.length; i += 1) {
      max = Math.max(max, parseInt(sourceAnnouncements[i].ID, 10) || 0);
    }
    return String(max + 1);
  }

  function nextLinkId(sourceLinks) {
    var max = 0;
    var i;
    sourceLinks = sourceLinks || allLinks;
    for (i = 0; i < sourceLinks.length; i += 1) {
      max = Math.max(max, parseInt(sourceLinks[i].ID, 10) || 0);
    }
    return String(max + 1);
  }

  function persistAnnouncement(kind, announcement, links, isNew, selectedFiles, removedLinks) {
    unsaved = true;
    if (!DataService.isSharePoint()) { recordOperation(announcement); filterAnnouncements(); return; }
    var payload = announcementPayload(announcement), tasks = [], reservedPaths = null;
    var create = isNew && !announcement.Id;
    var hasChildren = links.length || (removedLinks && removedLinks.length);
    function pdfPathKey(url) {
      return String(url || "").replace(/^.*\/nafin\//i, "").replace(/^\/?nafin\//i, "").toLowerCase();
    }
    function isReserved(url) {
      // An imported/public link may still be in use even without a file in this library.
      // Build this index from the already-loaded lists only if a fallback name is needed.
      if (!reservedPaths) {
        reservedPaths = Object.create(null);
        plannedLinks.concat(allLinks).forEach(function (item) {
          if (item.URL) { reservedPaths[pdfPathKey(item.URL)] = true; }
        });
      }
      return !!reservedPaths[pdfPathKey(url)];
    }
    payload.ListKind = kind;
    if (!create && hasChildren) { tasks.push(checkVersionTask(announcement)); }
    links.forEach(function (link) {
      // Cached PDFs are for preview/ZIP; only files selected for this save need uploading.
      var file = selectedFiles[pdfKey(kind, link.ID)];
      if (file) {
        var retryCheckIn = null;
        var uploadTask = function (ok, fail) {
          var directory = link.URL.substring(0, link.URL.lastIndexOf("/") + 1);
          function saved(result) {
            if (result && result.savedFileName) {
              link.FileName = result.savedFileName;
              link.URL = directory + result.savedFileName;
            }
            ok();
          }
          function failed(request) {
            // Once the bytes have been stored, retry that file's check-in, not a new upload.
            if (request && request.retryCheckIn) { retryCheckIn = request.retryCheckIn; }
            fail(request);
          }
          if (retryCheckIn) { retryCheckIn(saved, failed); }
          else {
            DataService.uploadPdf(file, link.FileName || fileNameFromUrl(link.URL), saved, failed,
              isResultWork(announcement) ? "結果PDF" : "公告PDF", itemFiscalYear(announcement),
              function (name) { return isReserved(directory + name); });
          }
        };
        uploadTask.phase = "PDFアップロード・チェックイン確認中：" + (link.FileName || fileNameFromUrl(link.URL));
        tasks.push(uploadTask);
      }
    });
    if (create) {
      tasks.push(function (ok, fail) {
        DataService.add("announcements", payload, function (saved, metadata) {
          announcement.Id = saved.Id || saved.ID; announcement.ID = String(announcement.Id);
          if (saved.Created) { announcement.Created = saved.Created; }
          if (!hasChildren) { recordOperation(announcement, metadata); }
          links.forEach(function (link) { link.KokokuID = announcement.ID; }); ok();
        }, function (request) {
          if (isResultWork(announcement) && request && /duplicate|unique|一意|重複/i.test(String(request.responseText || ""))) {
            fail("未保存：ほかのユーザーが結果を登録しました。再読込してください。");
          } else { fail(request); }
        }, hasChildren ? announcement : null);
      });
      tasks[tasks.length - 1].phase = "公告情報を登録中";
    }
    links.forEach(function (link) {
      tasks.push(function (ok, fail) {
        var data = { KokokuID: String(announcement.Id || announcement.ID), Text: link.Text, FileName: link.FileName, URL: link.URL, Type: link.Type, Sort: String(link.Sort || "") };
        if (link.Id) { DataService.update("links", link.Id, data, ok, fail); }
        else { DataService.add("links", data, function (saved) { link.Id = saved.Id || saved.ID; ok(); }, fail); }
      });
      tasks[tasks.length - 1].phase = "PDFリンクを保存中：" + (link.Text || link.FileName || "");
    });
    (removedLinks || []).forEach(function (link) { tasks.push(function (ok, fail) { DataService.remove("links", link.Id || link.ID, ok, fail); }); });
    // Finalize only after uploads, link updates and removals have succeeded.
    // A retry resumes at the failed step without repeating completed uploads.
    if (!create || hasChildren) { tasks.push(commitNoticeTask(announcement, create ? {} : payload)); }
    runSave(tasks, function () {
      filterAnnouncements();
      byId("form-message").textContent = isResultWork(announcement) ? "結果・リンク・PDFをSharePointへ保存しました。" : "公告・リンク・PDFをSharePointへ保存しました。";
    });
  }

  function saveResultWork() {
    var task = announcementById(byId("announcement-id").value, plannedAnnouncements);
    var currentUser = DataService.getCurrentUser();
    var source = editableResultSource(task, currentUser);
    var links;
    var link;
    var file;
    var selectedFiles = {};
    var now = new Date().toISOString();
    var i;
    var isNew;
    if (!source || String(source.ID) !== String(editingResultSourceId)) {
      byId("form-message").textContent = "結果作業の対象またはログインユーザーを確認できません。再読込してください。";
      return false;
    }
    if (!requireActiveFiscalYear(itemFiscalYear(source))) { return false; }
    links = linksFor(task.ID, plannedLinks);
    for (i = 0; i < links.length; i += 1) {
      file = pdfFileAt(i);
      if (file && !validPdfFile(file, "結果PDF")) {
        byId("form-message").textContent = "選択した結果PDFを保存できません。右上の「診断」で内容を確認してください。";
        return false;
      }
      if (!/_kk(?:_[0-9]+)?\.pdf$/i.test(pdfInput("link-url-input", i).value) && !selectedPdfFiles[pdfKey("planned", links[i].ID)]) {
        byId("form-message").textContent = "結果PDFを選択してください。";
        return false;
      }
      if (file) { selectedFiles[pdfKey("planned", links[i].ID)] = file; }
    }
    isNew = !!task._virtualResult;
    if (isNew) {
      if (resultWorkBySource(source.ID, false)) {
        byId("form-message").textContent = "ほかのユーザーが結果を登録しました。再読込してください。";
        return false;
      }
      plannedAnnouncements.splice(plannedAnnouncements.indexOf(task), 1);
      links.forEach(function (item) { plannedLinks.splice(plannedLinks.indexOf(item), 1); });
      task = {
        ID: nextId(plannedAnnouncements),
        AuthorId: String(currentUser.id),
        AuthorName: currentUser.name,
        Created: now,
        Category: "結果",
        Garrison: source.Garrison,
        BidDate: source.BidDate, HideBidDate: source.HideBidDate || "",
        FiscalYear: itemFiscalYear(source),
        Remarks: byId("remarks-input").value,
        Sort: "1",
        Status: "結果登録",
        EditorId: source.EditorId || "", EditorName: source.EditorName || "",
        Modified: source.Modified || "", OperationDate: source.OperationDate || "",
        ListKind: "planned",
        WorkType: "RESULT",
        SourceAnnouncementID: String(source.ID),
        WorkflowKey: "RESULT:" + source.ID,
        ResultSubmittedById: String(currentUser.id),
        ResultSubmittedByName: currentUser.name,
        ResultSubmittedAt: now
      };
      plannedAnnouncements.unshift(task);
      links = links.map(function (oldLink, index) {
        var newLink = { ID: nextLinkId(plannedLinks), KokokuID: task.ID, Text: oldLink.Text, FileName: fileNameFromUrl(pdfInput("link-url-input", index).value), URL: pdfInput("link-url-input", index).value, Type: "結果", Sort: String(index + 1) };
        file = pdfFileAt(index);
        plannedLinks.push(newLink);
        if (file) {
          selectedFiles[pdfKey("planned", newLink.ID)] = file;
          selectedPdfFiles[pdfKey("planned", newLink.ID)] = file;
        }
        return newLink;
      });
    } else {
      task.Category = "結果";
      task.Garrison = source.Garrison;
      task.BidDate = source.BidDate; task.HideBidDate = source.HideBidDate || "";
      task.FiscalYear = itemFiscalYear(source);
      task.Remarks = byId("remarks-input").value;
      task.Status = "結果登録";
      task.ResultSubmittedById = String(currentUser.id);
      task.ResultSubmittedByName = currentUser.name;
      task.ResultSubmittedAt = now;
      for (i = 0; i < links.length; i += 1) {
        links[i].URL = pdfInput("link-url-input", i).value;
        links[i].FileName = fileNameFromUrl(links[i].URL);
        links[i].Type = "結果";
        file = pdfFileAt(i);
        if (file) {
          selectedFiles[pdfKey("planned", links[i].ID)] = file;
          selectedPdfFiles[pdfKey("planned", links[i].ID)] = file;
        }
      }
    }
    preservePlannedOrder = true;
    clearForm();
    byId("form-message").textContent = DataService.isSharePoint() ? "結果をSharePointへ保存しています..." : "結果を公告予定リストへ保存しました。CSVも出力してください。";
    persistAnnouncement("planned", task, links, isNew, selectedFiles, []);
    return false;
  }

  function saveAnnouncement(event) {
    if (workflowBusy || pendingSave) { if (event) { event.preventDefault(); } return false; }
    var id = byId("announcement-id").value;
    var targetKind = id ? editingList : "planned";
    var state = listState(targetKind);
    var announcement = announcementById(id, state.announcements);
    var links;
    var linkRecords = [];
    var removedLinks = [];
    var selectedFiles = {};
    var text;
    var url;
    var file;
    var link;
    var i;
    var isNew = !announcement;
    var requestedStatus;
    if (event) {
      event.preventDefault();
    }
    if (additionWorkMode || isAdditionWork(announcement)) { return saveAdditionWork(); }
    if (resultWorkMode || isResultWork(announcement)) { return saveResultWork(); }
    if (filenameComposing.some(function (value) { return value; })) {
      byId("form-message").textContent = "品名の日本語変換を確定してください。"; return false;
    }
    filenameDirty.forEach(function (dirty, rowIndex) { if (dirty) { updatePdfLink(rowIndex); } });
    if (filenamePending.some(function (value) { return value; })) {
      byId("form-message").textContent = "PDF名を変換中です。変換後にもう一度保存してください。"; return false;
    }
    if (!DataService.getCurrentUser()) {
      byId("form-message").textContent = "初期データまたは利用者情報の読み込みが完了していないため、登録できません。テスト用Webサイトでは「CSVモード」を選び「切替」を押してください。解消しない場合は右上の「診断」を確認してください。";
      return false;
    }
    if (id && (!announcement || !canManageAnnouncement(announcement, targetKind, adminActive))) {
      byId("form-message").innerHTML = "この投稿を修正する権限がありません。";
      return false;
    }
    if (!isAllowed(byId("category-input").value, ALLOWED_CATEGORIES)) {
      byId("form-message").innerHTML = "区分はNEW、空白、結果のいずれかを選択してください。";
      return false;
    }
    if (!isAllowed(byId("garrison-input").value, ALLOWED_GARRISONS)) {
      byId("form-message").innerHTML = "駐屯地は一覧から選択してください。";
      return false;
    }
    if (!isAllowed(byId("status-input").value, adminActive ? ALLOWED_STATUSES : REGISTRANT_STATUSES)) {
      byId("form-message").innerHTML = adminActive ? "状態は一覧から選択してください。" : "登録者は公告登録、内容修正、入札終了登録、結果登録から選択してください。";
      return false;
    }
    for (i = 0; i < PDF_ROW_COUNT; i += 1) {
      text = pdfInput("link-text-input", i).value.trim();
      url = pdfInput("link-url-input", i).value.trim();
      file = pdfFileAt(i);
      if (file && !text) {
        byId("form-message").textContent = (i + 1) + "行目の品目を入力するか、PDFの選択を解除してください。";
        return false;
      }
      if (text && !url) {
        updatePdfLinks();
        byId("form-message").innerHTML = "PDFリンクを作成中です。少し待ってから保存してください。";
        return false;
      }
      if (text) {
        if (file && !validPdfFile(file, "公告PDF")) {
          byId("form-message").textContent = "選択した公告PDFを保存できません。右上の「診断」で内容を確認してください。";
          return false;
        }
        var originalLink = announcement ? linksFor(id, state.links)[i] : null;
        if (originalLink && !file && url !== originalLink.URL) {
          byId("form-message").textContent = "保存済みPDFのリンクだけを変更できません。PDFを選び直してください。";
          return false;
        }
        linkRecords.push({ file: file, text: text, url: url, originalLink: originalLink });
      }
    }
    if (!byId("date-input").value || !linkRecords.length) {
      byId("form-message").innerHTML = "駐屯地、入札日、PDF表示名を1件以上入力してください。";
      return false;
    }
    if (!/^R[1-9][0-9]*\.(?:[1-9]|1[0-2])\.(?:[1-9]|[12][0-9]|3[01])$/.test(byId("date-input").value)) {
      byId("form-message").innerHTML = "入札日はR8.8.10形式で入力してください。";
      return false;
    }
    if (!requireActiveFiscalYear(fiscalYearForBidDate(byId("date-input").value))) { return false; }
    if (!announcement) {
      id = nextId(state.announcements);
      announcement = { ID: id, AuthorId: DataService.getCurrentUser().id, AuthorName: DataService.getCurrentUser().name, Created: new Date().toISOString(), Sort: String(state.announcements.length + 1), Status: "公告登録", OperationDate: "" };
      state.announcements.unshift(announcement);
    }
    announcement.Category = byId("category-input").value;
    announcement.Garrison = byId("garrison-input").value;
    announcement.BidDate = byId("date-input").value;
    announcement.HideBidDate = byId("hide-bid-date").checked ? "1" : "";
    announcement.FiscalYear = fiscalYearForBidDate(announcement.BidDate);
    requestedStatus = byId("status-input").value;
    announcement.Status = requestedStatus;
    if (targetKind === "published") {
      announcement.Status = "公開待ち";
      announcement.PublicState = requestedStatus === "入札終了登録" ? "掲載終了" :
        (requestedStatus === "結果登録" || announcement.Category === "結果" ? "結果掲載中" : "公告掲載中");
    }
    announcement.Remarks = byId("remarks-input").value;
    announcement.ListKind = targetKind;
    links = linksFor(id, state.links);
    for (i = 0; i < linkRecords.length; i += 1) {
      linkRecords[i].link = linkRecords[i].originalLink || { ID: nextLinkId(state.links), KokokuID: id, Type: "公告" };
      link = linkRecords[i].link;
      link.Text = linkRecords[i].text;
      link.URL = linkRecords[i].url;
      link.FileName = fileNameFromUrl(link.URL);
      link.Sort = String(i + 1);
      if (!linkRecords[i].originalLink) {
        state.links.push(link);
      }
      file = linkRecords[i].file;
      if (file) {
        selectedFiles[pdfKey(targetKind, link.ID)] = file;
        selectedPdfFiles[pdfKey(targetKind, link.ID)] = file;
      }
    }
    // Rows beyond the editor limit may be appended announcements; preserve them.
    var retainedExtraLinks = links.slice(PDF_ROW_COUNT);
    for (i = Math.min(links.length, PDF_ROW_COUNT) - 1; i >= 0; i -= 1) {
      if (linkRecords.some(function (record) { return record.link === links[i]; })) { continue; }
      removedLinks.push(links[i]);
      delete selectedPdfFiles[pdfKey(targetKind, links[i].ID)];
      state.links.splice(state.links.indexOf(links[i]), 1);
    }
    links = [];
    for (i = 0; i < linkRecords.length; i += 1) {
      links.push(linkRecords[i].link);
    }
    links = links.concat(retainedExtraLinks);
    if (targetKind === "planned") {
      i = state.announcements.indexOf(announcement);
      if (i > 0) {
        state.announcements.splice(i, 1);
        state.announcements.unshift(announcement);
      }
      preservePlannedOrder = true;
    }
    clearForm();
    byId("form-message").innerHTML = DataService.isSharePoint() ? "SharePointへ保存しています..." : "公告を保存しました（CSVモードのメモリ上）。";
    persistAnnouncement(targetKind, announcement, links, isNew, selectedFiles, removedLinks);
    return false;
  }

  function copyObject(value) {
    var result = {};
    var key;
    for (key in value) {
      if (value.hasOwnProperty(key)) {
        result[key] = value[key];
      }
    }
    return result;
  }

  function renderDeletedAnnouncements() {
    var html = [];
    var i;
    var j;
    var record;
    if (!deletedAnnouncements.length) {
      byId("deleted-list").innerHTML = '<tr><td colspan="6" class="empty-row">削除された公告はありません。</td></tr>';
      return;
    }
    for (i = 0; i < deletedAnnouncements.length; i += 1) {
      record = deletedAnnouncements[i];
      html.push("<tr>");
      html.push("<td>" + escapeHtml(record.deletedAt) + "</td>");
      html.push("<td>" + escapeHtml(record.announcement.Category) + "</td>");
      html.push("<td>" + escapeHtml(record.announcement.Garrison) + "</td>");
      html.push("<td><ul class=\"link-list\">");
      for (j = 0; j < record.links.length; j += 1) {
        html.push("<li>" + escapeHtml(record.links[j].Text) + "</li>");
      }
      html.push("</ul></td>");
      html.push("<td>" + escapeHtml(record.announcement.BidDate) + "</td>");
      html.push("<td>" + escapeHtml(record.announcement.Remarks) + "</td>");
      html.push("</tr>");
    }
    byId("deleted-list").innerHTML = html.join("");
  }

  function deleteAnnouncement() {
    if (workflowBusy || pendingSave) { return; }
    var id = this.getAttribute("data-id"), kind = this.getAttribute("data-list") || "planned", state = listState(kind);
    var item = announcementById(id, state.announcements), links = linksFor(id, state.links);
    if (!item || !requireActiveFiscalYear(itemFiscalYear(item))) { return; }
    if (item._virtualResult) { return; }
    if ((isAdditionWork(item) || isResultWork(item)) && !adminActive) { return; }
    if ((!adminActive && !canManageAnnouncement(item, kind, false)) || !window.confirm("この公告を削除しますか？")) { return; }
    function deleted() {
      deletedAnnouncements.unshift({ deletedAt: new Date().toLocaleString(), announcement: copyObject(item), links: links.map(copyObject) });
      state.announcements.splice(state.announcements.indexOf(item), 1);
      links.forEach(function (link) { state.links.splice(state.links.indexOf(link), 1); delete selectedPdfFiles[pdfKey(kind, link.ID)]; });
      unsaved = !DataService.isSharePoint(); renderDeletedAnnouncements(); filterAnnouncements();
      byId("form-message").textContent = DataService.isSharePoint() ? "公告とリンクを削除しました。" : "削除しました。CSVを出力してください。";
    }
    if (!DataService.isSharePoint()) { deleted(); return; }
    var tasks = links.map(function (link) { return function (ok, fail) { DataService.remove("links", link.Id || link.ID, ok, fail); }; });
    tasks.push(function (ok, fail) { DataService.remove("announcements", item.Id || item.ID, ok, fail); });
    runSave(tasks, deleted);
  }

  function endPublication() {
    if (workflowBusy || pendingSave) { return; }
    var item = announcementById(this.getAttribute("data-id"), allAnnouncements);
    var patch = { PublicState: "掲載終了", Category: "", Status: "公開待ち" };
    if (!adminActive || !item || PublicationWorkflow.state(item) !== "公告掲載中") { return; }
    if (!requireActiveFiscalYear(itemFiscalYear(item))) { return; }
    function ended() {
      unsaved = !DataService.isSharePoint();
      filterAnnouncements();
      byId("form-message").textContent = "掲載終了に変更しました。リンクは設定済みの掲載終了PDFです。ZIP作成後に公開済みになります。" + (DataService.isSharePoint() ? "" : " 状態を残す場合はCSVも出力してください。");
    }
    if (DataService.isSharePoint()) { runSave([commitNoticeTask(item, patch)], ended); }
    else { applyLocalChange(item, patch); ended(); }
  }

  function publishResultWork(task) {
    var source = announcementById(task.SourceAnnouncementID, allAnnouncements);
    var resultLinks = linksFor(task.ID, plannedLinks);
    var sourceLinks;
    var finalLinks = [];
    var newLinks = [];
    var removedLinks = [];
    var patch;
    var tasks = [];
    var firstNewId;
    var i;
    if (!adminActive || task._virtualResult || !source) {
      byId("form-message").textContent = "保存済みの結果またはコピー元公告を確認できません。";
      return;
    }
    if (!requireActiveFiscalYear(itemFiscalYear(source))) { return; }
    if (!resultLinks.length || resultLinks.some(function (link) { return !/_kk(?:_[0-9]+)?\.pdf$/i.test(link.URL || ""); })) {
      byId("form-message").textContent = "結果PDFが未登録です。結果作業を完了してから本リストへ登録してください。";
      return;
    }
    sourceLinks = linksFor(source.ID, allLinks);
    firstNewId = parseInt(nextLinkId(allLinks), 10) || 1;
    for (i = 0; i < resultLinks.length; i += 1) {
      var target = sourceLinks[i];
      if (!target) {
        target = { ID: String(firstNewId + newLinks.length), KokokuID: String(source.ID) };
        newLinks.push(target);
      }
      target.Text = resultLinks[i].Text;
      target.FileName = resultLinks[i].FileName || fileNameFromUrl(resultLinks[i].URL);
      target.URL = resultLinks[i].URL;
      target.Type = "結果";
      target.Sort = String(i + 1);
      finalLinks.push(target);
    }
    removedLinks = sourceLinks.slice(resultLinks.length);
    patch = {
      Category: "結果",
      Garrison: task.Garrison,
      BidDate: task.BidDate,
      Remarks: task.Remarks,
      Status: "公開待ち",
      PublicState: "結果掲載中",
      ResultSubmittedById: task.ResultSubmittedById,
      ResultSubmittedByName: task.ResultSubmittedByName,
      ResultSubmittedAt: task.ResultSubmittedAt
    };
    if (DataService.isSharePoint()) {
      finalLinks.forEach(function (link) {
        tasks.push(function (ok, fail) {
          var data = { KokokuID: String(source.Id || source.ID), Text: link.Text, FileName: link.FileName, URL: link.URL, Type: "結果", Sort: link.Sort };
          if (link.Id) { DataService.update("links", link.Id, data, ok, fail); }
          else { DataService.add("links", data, function (saved) { link.Id = saved.Id || saved.ID; link.ID = String(link.Id); ok(); }, fail); }
        });
      });
      removedLinks.forEach(function (link) { tasks.push(function (ok, fail) { DataService.remove("links", link.Id || link.ID, ok, fail); }); });
      publishWorkTasks(tasks, source, patch, task, resultLinks);
    }
    function applied() {
      var file;
      if (!DataService.isSharePoint()) { applyLocalChange(source, patch); }
      removedLinks.forEach(function (link) { if (allLinks.indexOf(link) >= 0) { allLinks.splice(allLinks.indexOf(link), 1); } });
      newLinks.forEach(function (link) { if (allLinks.indexOf(link) < 0) { allLinks.push(link); } });
      for (i = 0; i < resultLinks.length; i += 1) {
        file = selectedPdfFiles[pdfKey("planned", resultLinks[i].ID)];
        delete selectedPdfFiles[pdfKey("planned", resultLinks[i].ID)];
        if (file) { selectedPdfFiles[pdfKey("published", finalLinks[i].ID)] = file; }
        if (plannedLinks.indexOf(resultLinks[i]) >= 0) { plannedLinks.splice(plannedLinks.indexOf(resultLinks[i]), 1); }
      }
      if (plannedAnnouncements.indexOf(task) >= 0) { plannedAnnouncements.splice(plannedAnnouncements.indexOf(task), 1); }
      unsaved = !DataService.isSharePoint();
      clearForm();
      filterAnnouncements();
      byId("form-message").textContent = "結果を元の公告へ登録しました。ZIP作成までは公開待ちです。" + (DataService.isSharePoint() ? "" : " 状態を残す場合はCSVも出力してください。");
    }
    if (DataService.isSharePoint()) { runSave(tasks, applied); }
    else { applied(); }
  }

  function moveAnnouncement() {
    if (workflowBusy || pendingSave) { return; }
    var fromKind = this.getAttribute("data-list") || "planned", toKind = fromKind === "planned" ? "published" : "planned";
    var from = listState(fromKind), to = listState(toKind), item = announcementById(this.getAttribute("data-id"), from.announcements);
    if (!adminActive || !item) { return; }
    if (!requireActiveFiscalYear(itemFiscalYear(item))) { return; }
    if (fromKind === "planned" && isAdditionWork(item)) { publishAdditionWork(item); return; }
    if (fromKind === "planned" && isResultWork(item)) { publishResultWork(item); return; }
    var patch = { ListKind: toKind, Status: toKind === "published" ? "公開待ち" : "内容修正" };
    if (toKind === "published" && item.Status === "入札終了登録") { patch.PublicState = "掲載終了"; }
    if (toKind === "published" && (item.Status === "結果登録" || item.Category === "結果")) { patch.PublicState = "結果掲載中"; }
    patch.Sort = String(to.announcements.reduce(function (minimum, row) { return Math.min(minimum, Number(row.Sort || 0)); }, 0) - 1);
    function moved() {
      var oldId = item.ID, movedLinks = linksFor(oldId, from.links);
      if (!DataService.isSharePoint() && announcementById(oldId, to.announcements)) { item.ID = nextId(to.announcements); }
      from.announcements.splice(from.announcements.indexOf(item), 1); to.announcements.unshift(item);
      movedLinks.forEach(function (link) {
        var file = selectedPdfFiles[pdfKey(fromKind, link.ID)];
        delete selectedPdfFiles[pdfKey(fromKind, link.ID)];
        from.links.splice(from.links.indexOf(link), 1);
        if (!DataService.isSharePoint()) { link.ID = nextLinkId(to.links); }
        link.KokokuID = String(item.ID); to.links.push(link);
        if (file) { selectedPdfFiles[pdfKey(toKind, link.ID)] = file; }
      });
      unsaved = !DataService.isSharePoint(); preserveAnnouncementOrder = true; filterAnnouncements();
      byId("form-message").textContent = toKind === "published" ? "公告リストへ移動しました。ZIP作成までは公開待ちです。" : "公告予定リストへ差し戻しました。";
    }
    if (DataService.isSharePoint()) { runSave([commitNoticeTask(item, patch)], moved); }
    else { applyLocalChange(item, patch); moved(); }
  }

  function moveAnnouncementOrder() {
    if (workflowBusy || pendingSave) { return; }
    var kind = this.getAttribute("data-list") || "planned";
    if (displayDateSort[kind] || dueFilterActive(kind)) { byId("form-message").textContent = "並び順を編集する場合は、元の表示順に戻してください。"; return; }
    var state = listState(kind);
    var id = this.getAttribute("data-id");
    var index = -1;
    var nextIndex;
    var currentPosition;
    var nextPosition;
    var yearItems;
    var i;
    var temporary;
    if (!adminActive) {
      return;
    }
    yearItems = state.announcements.filter(function (item) { return itemFiscalYear(item) === activeFiscalYear; });
    for (i = 0; i < yearItems.length; i += 1) {
      if (String(yearItems[i].ID) === String(id)) {
        index = i;
        break;
      }
    }
    if (index < 0) {
      return;
    }
    nextIndex = this.className.indexOf("order-up-button") >= 0 ? index - 1 : index + 1;
    if (nextIndex < 0 || nextIndex >= yearItems.length) {
      return;
    }
    currentPosition = state.announcements.indexOf(yearItems[index]);
    nextPosition = state.announcements.indexOf(yearItems[nextIndex]);
    temporary = state.announcements[currentPosition];
    state.announcements[currentPosition] = state.announcements[nextPosition];
    state.announcements[nextPosition] = temporary;
    temporary = yearItems[index];
    yearItems[index] = yearItems[nextIndex];
    yearItems[nextIndex] = temporary;
    if (kind === "published") {
      preserveAnnouncementOrder = true;
    } else {
      preservePlannedOrder = true;
    }
    unsaved = true;
    var changed = [];
    yearItems.filter(function (item) { return !item._virtualResult; }).forEach(function (item, position) {
      var sort = String(position + 1);
      if (String(item.Sort) === sort) { return; }
      item.Sort = sort;
      changed.push(item);
    });
    filterAnnouncements();
    if (DataService.isSharePoint()) {
      runSave(changed.map(function (item) {
        return function (ok, fail) { saveWorkflowItem(item, { Sort: item.Sort }, ok, fail); };
      }), function () { filterAnnouncements(); byId("form-message").textContent = "並び順を保存しました。"; });
    }
  }

  function listStatus(kind, item) {
    return kind === "published" ? (item.Status === "公開待ち" && PublicationWorkflow.state(item) !== "掲載終了" ? "公開待ち" : PublicationWorkflow.state(item)) : item.Status;
  }

  function orderedGarrisons(values) {
    var options = byId("garrison-input").options;
    var ordered = [], i, name;
    for (i = 0; i < options.length; i += 1) {
      name = options[i].value;
      if (values.indexOf(name) >= 0) { ordered.push(name); }
    }
    // Keep legacy names no longer offered for registration filterable at the end.
    return ordered.concat(values.filter(function (value) { return ordered.indexOf(value) < 0; }).sort());
  }

  function refreshFilter(id, values) {
    var select = byId(id), selected = select.value;
    var keys = JSON.stringify(values);
    if (select._filterKeys !== keys) {
      select.options.length = 1;
      values.forEach(function (value) { select.add(new Option(value, value)); });
      select._filterKeys = keys;
      select.value = values.indexOf(selected) >= 0 ? selected : "";
    }
    return select.value;
  }

  function filterAnnouncements() {
    // Use one instant for the count, extraction and row labels across Japan midnight.
    var now = new Date();
    syncVirtualResultWork();
    ["planned", "published"].forEach(function (kind) {
      var state = listState(kind), statuses = [], garrisons = [];
      var rows = state.announcements.filter(function (item) { return itemFiscalYear(item) === activeFiscalYear; });
      rows.forEach(function (item) {
        var status = listStatus(kind, item);
        if (status && statuses.indexOf(status) < 0) { statuses.push(status); }
        if (item.Garrison && garrisons.indexOf(item.Garrison) < 0) { garrisons.push(item.Garrison); }
      });
      var status = refreshFilter(kind + "-status-filter", statuses.sort());
      var garrison = refreshFilter(kind + "-garrison-filter", orderedGarrisons(garrisons));
      var keyword = byId(kind === "planned" ? "search-input" : "published-search").value.trim().toLowerCase();
      rows = rows.filter(function (item) {
        if ((status && listStatus(kind, item) !== status) || (garrison && item.Garrison !== garrison)) { return false; }
        if (!keyword) { return true; }
        var links = linksFor(item.ID, state.links);
        if (kind === "planned" && isAdditionWork(item)) { links = links.concat(linksFor(item.SourceAnnouncementID, allLinks)); }
        var words = kind === "planned" ? [item.Category, item.Garrison, item.BidDate, item.Remarks] : [];
        return words.concat(links.map(function (link) { return link.Text; })).join(" ").toLowerCase().indexOf(keyword) >= 0;
      });
      if (kind === "published") {
        var dueRows = rows.filter(function (item) { return PublicationWorkflow.due(item, now); });
        byId("published-due-count").textContent = dueRows.length + "件";
        if (dueFilterActive(kind)) { rows = dueRows; }
      }
      renderList(kind, rows, now);
    });
    refreshTableNavigation();
  }

  function refreshTableNavigation() {
    ["planned", "published"].forEach(function (kind) {
      var wrap = byId(kind + "-table-wrap");
      var navigation = byId(kind + "-table-navigation");
      var left = byId(kind + "-table-left");
      var right = byId(kind + "-table-right");
      if (!wrap || !navigation || !left || !right || !navigation.style ||
          typeof wrap.scrollWidth !== "number" || typeof wrap.clientWidth !== "number") { return; }
      var remaining = wrap.scrollWidth - wrap.clientWidth;
      var hasHiddenColumns = remaining > 1;
      navigation.style.display = hasHiddenColumns ? "" : "none";
      left.disabled = !hasHiddenColumns || wrap.scrollLeft <= 1;
      right.disabled = !hasHiddenColumns || wrap.scrollLeft >= remaining - 1;
    });
  }

  function setupTableNavigation() {
    ["planned", "published"].forEach(function (kind) {
      var wrap = byId(kind + "-table-wrap");
      var left = byId(kind + "-table-left");
      var right = byId(kind + "-table-right");
      if (!wrap || !left || !right) { return; }
      left.onclick = function () {
        wrap.scrollLeft = 0;
        refreshTableNavigation();
      };
      right.onclick = function () {
        wrap.scrollLeft = wrap.scrollWidth - wrap.clientWidth;
        refreshTableNavigation();
      };
      if (wrap.addEventListener) { wrap.addEventListener("scroll", refreshTableNavigation); }
    });
    if (global.addEventListener) { global.addEventListener("resize", refreshTableNavigation); }
    refreshTableNavigation();
  }

  function showError() {
    var mode = DataService.getMode();
    byId("data-mode-input").value = mode;
    byId("data-status").textContent = mode === "SHAREPOINT" ? "SharePoint接続失敗。テスト用WebサイトではCSVモードを選び「切替」を押してください。" : "CSV読込失敗。右上の「診断」で設定ファイルとCSVの読込エラーを確認してください。";
    byId("planned-announcement-list").innerHTML = '<tr><td colspan="13" class="empty-row">データを表示できません。</td></tr>';
    byId("announcement-list").innerHTML = '<tr><td colspan="13" class="empty-row">データを表示できません。</td></tr>';
  }

  function applyLoadedData(data) {
    ["planned", "published"].forEach(clearListView);
    if (!DataService.isSharePoint() && csvDatabaseSnapshots[data.database]) {
      var cached = csvDatabaseSnapshots[data.database];
      cached.mode = data.mode; cached.databaseName = data.databaseName;
      data = cached; selectedPdfFiles = cached.pdfFiles || {}; unsaved = true;
    }
    deactivateAdmin(true);
    preserveAnnouncementOrder = true;
    preservePlannedOrder = true;
    plannedAnnouncements = normalizeAnnouncements(data.announcements || []);
    plannedLinks = data.links || [];
    allAnnouncements = normalizeAnnouncements(data.publishedAnnouncements || []);
    plannedAnnouncements.sort(function (a, b) { return Number(a.Sort || 0) - Number(b.Sort || 0); });
    allAnnouncements.sort(function (a, b) { return Number(a.Sort || 0) - Number(b.Sort || 0); });
    allLinks = data.publishedLinks || [];
    allSettings = data.settings || [];
    DataService.setFiscalYear(activeFiscalYear);
    byId("database-input").value = data.database || "KOKOKU";
    updateFiscalYearUi();
    byId("data-mode-input").value = data.mode === "SHAREPOINT" ? "SHAREPOINT" : "CSV";
    var user = DataService.getCurrentUser();
    byId("current-user").textContent = (data.mode === "SHAREPOINT" ? "ログイン：" : "CSV仮ユーザー：") + (user ? user.name + "（" + user.id + "）" : "未確認");
    byId("database-apply").disabled = false;
    byId("data-mode-apply").disabled = false;
    byId("data-status").innerHTML = (data.databaseName || "公告DB") + " / " + activeFiscalYear + "年度 / " + (data.mode === "SHAREPOINT" ? "SharePointリスト" : "CSVモード") + " / 読み込み完了";
    restoreAdminMode();
    filterAnnouncements();
    renderSettings();
  }

  function loadData() {
    if (workflowBusy || pendingSave) { return; }
    selectedPdfFiles = {}; unsaved = false; formDirty = false; pendingSave = null;
    deactivateAdmin(true);
    byId("database-apply").disabled = true;
    byId("data-mode-apply").disabled = true;
    DataService.load(applyLoadedData, function () {
      byId("database-apply").disabled = false;
      byId("data-mode-apply").disabled = false;
      saveAdminMode(false);
      showError();
    });
  }

  function switchDataMode() {
    if (!mayLeave()) { return; }
    pendingSave = null;
    var mode = byId("data-mode-input").value;
    if (!DataService.setMode(mode)) {
      return;
    }
    byId("data-status").innerHTML = mode === "SHAREPOINT" ? "SharePointリストへ切替中..." : "CSVモードへ切替中...";
    loadData();
  }

  function switchDatabase() {
    if (!mayLeave()) { return; }
    if (!DataService.isSharePoint()) { csvDatabaseSnapshots[DataService.getDatabase()] = databaseSnapshot(); }
    pendingSave = null;
    var database = byId("database-input").value;
    if (!DataService.setDatabase(database)) {
      return;
    }
    byId("data-status").innerHTML = "DBを切替中...";
    loadData();
  }

  function switchFiscalYear() {
    var year;
    year = String(byId("fiscal-year-input").value || "");
    if (["R8", "R9", "R10", "R11", "R12"].indexOf(year) < 0) {
      byId("admin-message").textContent = "R8年度からR12年度までの作業年度を選択してください。";
      byId("fiscal-year-input").value = activeFiscalYear;
      return;
    }
    if (year === activeFiscalYear) { return; }
    if (workflowBusy || pendingSave || formDirty) {
      byId("fiscal-year-input").value = activeFiscalYear;
      byId("admin-message").textContent = "未保存の入力または選択PDFがあるため、年度を切り替えられません。先に保存またはキャンセルしてください。";
      return;
    }
    if (byId("announcement-id").value || resultWorkMode) { clearForm(); }
    activeFiscalYear = year;
    ["planned", "published"].forEach(clearListView);
    DataService.setFiscalYear(year);
    updateFiscalYearUi();
    filterAnnouncements();
    byId("data-status").innerHTML = year + "年度を作業対象にしています。";
    byId("admin-message").textContent = year + "年度へ切り替えました。";
  }

  function setHidden(element, hidden) {
    var classes = String(element.className || "").replace(/^\s+|\s+$/g, "");
    var hasHidden = (" " + classes + " ").indexOf(" hidden ") >= 0;
    if (hidden && !hasHidden) {
      element.className = classes + " hidden";
    } else if (!hidden && hasHidden) {
      element.className = (" " + classes + " ").replace(/ hidden /g, " ").replace(/^\s+|\s+$/g, "");
    }
  }

  function setAdminVisibility(active) {
    byId("fixed-menu").style.backgroundColor = active ? "#1565c0" : "";
    var adminOnly = document.getElementsByClassName("admin-only");
    var controls = document.getElementsByClassName("admin-only-control");
    var statusOptions = byId("status-input").options;
    var i;
    for (i = 0; i < adminOnly.length; i += 1) {
      setHidden(adminOnly[i], !active);
    }
    for (i = 0; i < controls.length; i += 1) {
      setHidden(controls[i], !active);
    }
    for (i = 0; i < statusOptions.length; i += 1) {
      if (statusOptions[i].getAttribute("data-admin-only-status") === "true") {
        statusOptions[i].hidden = !active;
        statusOptions[i].disabled = !active;
      }
    }
    byId("status-input").disabled = false;
  }

  function activateAdmin() {
    var user = DataService.getCurrentUser();
    if (!user) {
      byId("admin-message").innerHTML = "ログインユーザーを確認できません。";
      return;
    }
    if (byId("admin-password").value !== ADMIN_PASSWORD) {
      byId("admin-message").innerHTML = "パスワードが正しくありません。";
      return;
    }
    enableAdminMode();
    saveAdminMode(true);
  }

  function saveAdminMode(active) {
    try {
      if (!active) {
        global.sessionStorage.removeItem(adminStorageKey);
      } else {
        global.sessionStorage.setItem(adminStorageKey, JSON.stringify({
          userId: String(DataService.getCurrentUser().id),
          mode: DataService.isSharePoint() ? "SHAREPOINT" : "CSV"
        }));
      }
    } catch (ignore) {}
  }

  function restoreAdminMode() {
    var user = DataService.getCurrentUser();
    try {
      var saved = JSON.parse(global.sessionStorage.getItem(adminStorageKey));
      if (user && saved && saved.userId === String(user.id) &&
          saved.mode === (DataService.isSharePoint() ? "SHAREPOINT" : "CSV")) {
        enableAdminMode();
        return;
      }
    } catch (ignore) {}
    saveAdminMode(false);
  }

  function enableAdminMode() {
    adminActive = true;
    byId("admin-password").value = "";
    byId("admin-message").innerHTML = "管理者機能を有効化しました。";
    byId("admin-login").className = "button hidden";
    byId("admin-logout").className = "button button-secondary";
    setAdminVisibility(true);
    filterAnnouncements();
  }

  function deactivateAdmin(preserveSession) {
    adminActive = false;
    if (preserveSession !== true) { saveAdminMode(false); }
    clearForm();
    byId("admin-message").innerHTML = "管理者機能を無効化しました。";
    byId("admin-login").className = "button";
    byId("admin-logout").className = "button button-secondary hidden";
    setHidden(byId("deleted-list-panel"), true);
    setAdminVisibility(false);
    filterAnnouncements();
  }

  function reloadPage() {
    if (workflowBusy || pendingSave) {
      byId("form-message").textContent = "処理中または再保存待ちのため、リロードできません。処理の完了または再保存後に実行してください。";
      return;
    }
    global.location.reload();
  }

  function toggleDeletedList() {
    var panel = byId("deleted-list-panel");
    var isHidden;
    if (!adminActive) {
      return;
    }
    isHidden = (" " + panel.className + " ").indexOf(" hidden ") >= 0;
    setHidden(panel, !isHidden);
    if (isHidden) {
      renderDeletedAnnouncements();
    }
  }

  function downloadCsv(fileName, content) {
    var blob = new Blob([content], { type: "text/csv;charset=utf-8" });
    var link;
    if (navigator.msSaveBlob) {
      navigator.msSaveBlob(blob, fileName);
      return;
    }
    link = document.createElement("a");
    link.href = window.URL.createObjectURL(blob);
    link.download = fileName;
    var progress = byId("save-progress");
    var downloadParent = progress && progress.style.display === "block" ? progress : document.body;
    downloadParent.appendChild(link);
    link.click();
    downloadParent.removeChild(link);
    window.setTimeout(function () {
      window.URL.revokeObjectURL(link.href);
    }, 100);
  }

  function exportAnnouncements() {
    downloadCsv(DataService.getCsvFileName("publishedAnnouncements"), CsvData.toCsv(allAnnouncements, ["ID", "AuthorId", "AuthorName", "Created", "EditorId", "EditorName", "Modified", "Category", "Garrison", "BidDate", "Remarks", "Sort", "Status", "OperationDate"].concat(PublicationWorkflow.fields)));
    byId("form-message").innerHTML = "公告CSVを出力しました。";
  }

  function exportPlannedAnnouncements() {
    downloadCsv(DataService.getCsvFileName("announcements"), CsvData.toCsv(plannedAnnouncements.filter(function (item) { return !item._virtualResult; }), ["ID", "AuthorId", "AuthorName", "Created", "EditorId", "EditorName", "Modified", "Category", "Garrison", "BidDate", "Remarks", "Sort", "Status", "OperationDate"].concat(PublicationWorkflow.fields)));
    byId("form-message").innerHTML = "公告予定CSVを出力しました。";
  }

  function exportLinks() {
    downloadCsv(DataService.getCsvFileName("publishedLinks"), CsvData.toCsv(allLinks, ["ID", "KokokuID", "Text", "FileName", "URL", "Type", "Sort"]));
    byId("form-message").innerHTML = "リンクCSVを出力しました。";
  }

  function exportPlannedLinks() {
    downloadCsv(DataService.getCsvFileName("links"), CsvData.toCsv(plannedLinks.filter(function (item) { return !item._virtualResult; }), ["ID", "KokokuID", "Text", "FileName", "URL", "Type", "Sort"]));
    byId("form-message").innerHTML = "公告予定リンクCSVを出力しました。";
  }

  function exportSettings() {
    downloadCsv(DataService.getCsvFileName("settings"), CsvData.toCsv(allSettings, ["ID", "Type", "Text", "URL", "Sort"]));
    byId("form-message").innerHTML = "設定CSVを出力しました。";
  }

  function previewPage() {
    var data = publicationData(activeFiscalYear);
    if (HtmlExport.openPreview(data.announcements, data.links, allSettings, activeFiscalYear, DataService.getDatabase())) {
      byId("form-message").innerHTML = activeFiscalYear + "年度の公開ページプレビューを開きました。";
    }
  }

  function exportHtml() {
    var data = publicationData(activeFiscalYear);
    var html = HtmlExport.create(data.announcements, data.links, allSettings, activeFiscalYear, DataService.getDatabase());
    var fileName = DataService.getPublicHtmlFileName(activeFiscalYear);
    downloadBlob(fileName, new Blob([html], { type: "text/html;charset=utf-8" }));
    byId("form-message").textContent = fileName + "を出力しました。";
  }

  function downloadBlob(fileName, blob) {
    var link;
    if (navigator.msSaveBlob) {
      navigator.msSaveBlob(blob, fileName);
      return;
    }
    link = document.createElement("a");
    link.href = window.URL.createObjectURL(blob);
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  function exportZip(fullData) {
    if (workflowBusy || pendingSave) { return; }
    workflowBusy = true;
    byId("zip-message").textContent = "全DBのデータを読み込んでいます...";
    var snapshots = {}, current = databaseSnapshot();
    if (!DataService.isSharePoint()) {
      Object.keys(csvDatabaseSnapshots).forEach(function (key) { snapshots[key] = csvDatabaseSnapshots[key]; });
    }
    snapshots[current.database] = current;
    function fail(error) {
      workflowBusy = false;
      var message = "ZIPを作成できません。" + (error.message || String(error));
      byId("zip-message").textContent = message;
      saveProgress(message, true);
    }
    DataService.loadPublicationDatabases(snapshots, function (databases) {
      var files = [], reads = [], publications = [];
      var zipName = "nafin.zip";
      try {
        databases.forEach(function (db) {
          var rows = (db.publishedAnnouncements || []).filter(function (item) { return itemFiscalYear(item) === activeFiscalYear; });
          rows.sort(function (a, b) { return Number(a.Sort || 0) - Number(b.Sort || 0); });
          var ids = rows.map(function (item) { return String(item.ID); });
          var links = (db.publishedLinks || []).filter(function (link) { return ids.indexOf(String(link.KokokuID)) >= 0; });
          var config = DataService.getPublicationConfig(activeFiscalYear, db.database);
          var data = PublicationWorkflow.candidate(rows, links, config.endedUrl);
          publications.push({ db: db, data: data, rows: rows });
          if (!DataService.isSharePoint()) { csvDatabaseSnapshots[db.database] = db; }
          files.push({ name: "nafin/" + DataService.getPublicHtmlPath(activeFiscalYear, db.database).replace(/^nafin\//i, ""),
            content: HtmlExport.create(data.announcements, data.links, db.settings || [], activeFiscalYear, db.database) });
          data.links.forEach(function (link) {
            var owner = announcementById(link.KokokuID, rows);
            if (link.Type === "掲載終了" || (!fullData && (!owner || owner.Status !== "公開待ち"))) { return; }
            if (link.URL && (!/^R[1-9][0-9]*\//i.test(link.URL) || /(?:^|\/)\.\.(?:\/|$)/.test(link.URL))) {
              throw new Error(db.database + "：公開用PDFの相対パスを確認してください。公告ID=" + link.KokokuID + " / " + link.URL);
            }
            var file = (db.pdfFiles || {})[pdfKey("published", link.ID)];
            if (!file && !DataService.isSharePoint()) { return; }
            var name = link.FileName || fileNameFromUrl(link.URL) || (file && file.name);
            var entry = { name: "nafin/" + (link.URL || config.pdfRoot + "/" + name).replace(/^nafin\//i, ""), file: file };
            files.push(entry);
            if (!file) { reads.push({ database: db.database, link: link, entry: entry }); }
          });
        });
      } catch (error) { fail(error); return; }
      var zipStarted = false;
      function createZip() {
        if (zipStarted) { return; }
        zipStarted = true;
        saveProgress("ZIPファイルを圧縮・作成中です。画面を閉じずにお待ちください。", false);
        ZipExport.create(files, function (blob) {
          try { downloadBlob(zipName, blob); }
          catch (error) { fail(new Error("ZIPのダウンロードに失敗しました。公開状態は変更していません。")); return; }
          var tasks = [];
          publications.forEach(function (publication) {
            publication.data.announcements.forEach(function (candidate) {
              var item = announcementById(candidate.ID, publication.rows);
              var patch = { Status: candidate.Status, PublicState: PublicationWorkflow.state(candidate), Category: candidate.Category };
              if (Object.keys(patch).some(function (key) { return String(item[key] || "") !== String(patch[key] || ""); })) {
                var task = function (ok, failed) { saveWorkflowItem(item, patch, ok, failed, publication.db.database); };
                task.phase = publication.db.database + "：公開状態の保存";
                tasks.push(task);
              }
            });
          });
          runSave(tasks, function () {
            unsaved = !DataService.isSharePoint(); filterAnnouncements();
            byId("zip-message").textContent = zipName + "を出力し、全DBの対象を公開済みにしました。" +
              (DataService.isSharePoint() ? "" : "状態を残す場合は各DBへ切り替えてCSVも出力してください。");
          }, "全DBのZIP公開状態の保存");
        }, function () { fail(new Error("PDFの読込に失敗しました。公開状態は変更していません。")); });
      }
      byId("zip-message").textContent = "全DBのZIPの構造を確認してください。まだ作成していません。";
      ZipPreview.open(zipName, files, fullData, function () {
        var index = 0;
        function next() {
          saveProgress("ZIP作成中：PDF取得 " + index + " / " + reads.length + "件。画面を閉じずにお待ちください。", false);
          if (index === reads.length) { createZip(); return; }
          var task = reads[index];
          DataService.readPdf(task.link, function (blob) { task.entry.file = blob; index += 1; next(); }, function () {
            fail(new Error(task.database + "：PDFを読み込めません。公告ID=" + task.link.KokokuID + " / " + task.entry.name));
          }, task.database);
        }
        next();
      }, function () {
        workflowBusy = false;
        byId("zip-message").textContent = "ZIP作成をキャンセルしました。公開状態は変更していません。";
      });
    }, fail);
  }

  function toggleDateSort() {
    var kind = this.id === "sort-planned-date" ? "planned" : "published";
    displayDateSort[kind] = displayDateSort[kind] === "asc" ? "desc" : "asc";
    this.textContent = displayDateSort[kind] === "asc" ? "入札日 ▲" : "入札日 ▼";
    this.parentNode.setAttribute("aria-sort", displayDateSort[kind] === "asc" ? "ascending" : "descending");
    filterAnnouncements();
  }

  function resetDisplaySort() {
    var kind = this.id === "reset-planned-sort" ? "planned" : "published";
    clearListView(kind);
    filterAnnouncements();
  }

  function clearListView(kind) {
    if (kind === "published") { byId("published-due-filter").checked = false; }
    byId(kind + "-status-filter").value = "";
    byId(kind + "-garrison-filter").value = "";
    byId(kind === "planned" ? "search-input" : "published-search").value = "";
    displayDateSort[kind] = "";
    var button = byId(kind === "planned" ? "sort-planned-date" : "sort-date");
    button.textContent = "入札日 ▲▼";
    button.parentNode.setAttribute("aria-sort", "none");
  }

  function replaceImportedData(data, snapshot) {
    if (workflowBusy || pendingSave) { return; }
    if (DataService.isSharePoint() && !snapshot) {
      if (!data.announcements || !data.announcements.length) { throw new Error("公告が0件のため登録を中止しました。"); }
      workflowBusy = true;
      saveProgress("HTML登録：SharePointの最新データを確認中です。", false);
      DataService.load(function (fresh) {
        workflowBusy = false;
        try { replaceImportedData(data, fresh); }
        catch (error) { saveProgress("HTML登録を中止しました：" + error.message, true); }
      }, function () {
        workflowBusy = false;
        saveProgress("SharePointの読込に失敗しました。削除・登録は開始していません。", true);
      });
      return;
    }
    var imported = normalizeAnnouncements(data.announcements);
    var importYears = {};
    var importYear;
    var previous;
    var previousIds = {};
    var previousLinks;
    var retainedAnnouncements;
    var retainedLinks;
    var newLinks = data.links;
    var idMap = {};
    var nextImportedId;
    var importedDateSettings = dateOnlySettings(data.settings || []);
    var currentDateSetting = settingByType("date");
    var retainedSettings = allSettings.filter(function (item) { return item.Type !== "date"; });
    var mergedSettings;
    var tasks = [];
    var i;
    imported.forEach(function (item) { if (itemFiscalYear(item)) { importYears[itemFiscalYear(item)] = true; } });
    var yearKeys = Object.keys(importYears);
    if (yearKeys.length > 1) { throw new Error("複数年度の公告が含まれています。年度別HTMLを選択してください。"); }
    importYear = yearKeys.length ? yearKeys[0] : activeFiscalYear;
    if (importYear !== activeFiscalYear) { throw new Error("取込HTMLは" + importYear + "年度です。上部メニューを" + importYear + "年度へ切り替えてから取り込んでください。"); }
    previous = allAnnouncements.filter(function (item) { return itemFiscalYear(item) === importYear; });
    previous.forEach(function (item) { previousIds[String(item.ID)] = true; });
    previousLinks = allLinks.filter(function (link) { return previousIds[String(link.KokokuID)] === true; });
    retainedAnnouncements = allAnnouncements.filter(function (item) { return itemFiscalYear(item) !== importYear; });
    retainedLinks = allLinks.filter(function (link) { return previousIds[String(link.KokokuID)] !== true; });
    if (snapshot) {
      previous = (snapshot.announcements || []).concat(snapshot.publishedAnnouncements || []);
      previousLinks = (snapshot.links || []).concat(snapshot.publishedLinks || []);
      retainedAnnouncements = []; retainedLinks = [];
      allSettings = snapshot.settings || [];
      currentDateSetting = settingByType("date");
      retainedSettings = allSettings.filter(function (item) { return item.Type !== "date"; });
      if (!window.confirm("選択中の区分の公告 " + previous.length + "件とリンク " + previousLinks.length + "件を全件削除し、HTMLの公告 " + imported.length + "件を登録します。全年度・予定一覧・アプリで追加した公告も削除対象です。別区分・PDF・設定は残します。実行しますか？")) {
        saveProgress("HTML登録をキャンセルしました。データは変更していません。", true, null, true); return;
      }
    }
    nextImportedId = parseInt(nextId(retainedAnnouncements), 10) || 1;
    var nextImportedLinkId = parseInt(nextLinkId(retainedLinks), 10) || 1;
    for (i = 0; i < imported.length; i += 1) {
      idMap[String(imported[i].ID)] = String(nextImportedId + i);
      imported[i].ID = String(nextImportedId + i);
      imported[i].FiscalYear = importYear;
    }
    for (i = 0; i < newLinks.length; i += 1) {
      newLinks[i].KokokuID = idMap[String(newLinks[i].KokokuID)] || newLinks[i].KokokuID;
      newLinks[i].ID = String(nextImportedLinkId + i);
    }
    mergedSettings = (importedDateSettings.length ? importedDateSettings : (currentDateSetting ? [currentDateSetting] : [])).concat(retainedSettings);
    function applied() {
      preserveAnnouncementOrder = true; allAnnouncements = retainedAnnouncements.concat(imported); allLinks = retainedLinks.concat(newLinks);
      allSettings = mergedSettings; unsaved = !DataService.isSharePoint();
      if (snapshot) { plannedAnnouncements = []; plannedLinks = []; selectedPdfFiles = {}; }
      clearForm(); filterAnnouncements(); renderSettings();
      updateFiscalYearUi();
      byId("import-message").textContent = importYear + "年度のHTMLを取り込みました。公告 " + imported.length + "件・リンク " + newLinks.length + "件。表示番号は上から件数順に減り、一番下が1です。リンク先PDFの存在確認は行っていません。" + (DataService.isSharePoint() ? "SharePointへの保存が完了しました。" : "CSVを出力してください。");
    }
    imported.forEach(function (item) {
      item.ListKind = "published";
      item.PublicState = item.Category === "結果" ? "結果掲載中" : "公告掲載中";
      if (!DataService.isSharePoint()) { recordOperation(item); }
    });
    if (!DataService.isSharePoint()) { applied(); return; }
    previousLinks.forEach(function (link) { tasks.push(function (ok, fail) { DataService.remove("links", link.Id || link.ID, ok, fail); }); });
    previous.forEach(function (item) { tasks.push(function (ok, fail) { DataService.remove("announcements", item.Id || item.ID, ok, fail); }); });
    tasks.forEach(function (task) { task.phase = "既存データ削除中"; });
    var deleteCount = tasks.length;
    imported.forEach(function (item) {
      var childLinks = newLinks.filter(function (link) { return String(link.KokokuID) === String(item.ID); });
      tasks.push(function (ok, fail) {
        DataService.add("announcements", announcementPayload(item), function (saved, metadata) {
          item.Id = saved.Id; item.ID = String(saved.Id);
          item.AuthorId = saved.AuthorId; item.AuthorName = DataService.getCurrentUser().name; item.Created = saved.Created;
          if (!childLinks.length) { recordOperation(item, metadata); }
          childLinks.forEach(function (link) { link.KokokuID = item.ID; }); ok();
        }, fail, childLinks.length ? {} : null);
      });
      childLinks.forEach(function (link) { tasks.push(function (ok, fail) { DataService.add("links", { KokokuID: String(item.Id), Text: link.Text, FileName: link.FileName || "", URL: link.URL, Type: link.Type || "公告", Sort: String(link.Sort || "") }, function (saved) { link.Id = saved.Id; link.ID = String(saved.Id); ok(); }, fail); }); });
      if (childLinks.length) { tasks.push(commitNoticeTask(item, {})); }
    });

    var oldSetting = currentDateSetting;
    if (importedDateSettings.length) { tasks.push(function (ok, fail) {
      var item = importedDateSettings[0], payload = { Type: "date", Text: item.Text, URL: "", Sort: "1" };
      if (oldSetting) { item.Id = oldSetting.Id || oldSetting.ID; DataService.update("settings", item.Id, payload, ok, fail); }
      else { DataService.add("settings", payload, function (saved) { item.Id = saved.Id; item.ID = String(saved.Id); ok(); }, fail); }
    }); }
    data.settings = mergedSettings;
    tasks.forEach(function (task, index) { if (index >= deleteCount) { task.phase = "HTMLデータ登録中"; } });
    runSave(tasks, applied, "HTML登録");
  }

  function dateOnlySettings(settings) {
    var result = settings.filter(function (item) { return item.Type === "date"; }).slice(0, 1);
    if (result.length) { result[0].Sort = "1"; }
    return result;
  }

  function renderSettings() {
    var html = [];
    var dateSetting = settingByType("date");
    if (!dateSetting) {
      byId("import-settings").innerHTML = "<strong>基準日</strong> 未設定";
      byId("setting-date").value = "";
      return;
    }
    html.push("<strong>作業年度</strong> " + escapeHtml(activeFiscalYear) + "年度　");
    html.push("<strong>基準日</strong> " + escapeHtml(dateSetting.Text));
    byId("import-settings").innerHTML = html.join("");
    byId("setting-date").value = dateSetting.Text;
  }

  function addSetting() {
    if (workflowBusy || pendingSave) { return; }
    unsaved = true;
    var text = byId("setting-date").value;
    var currentDateSetting = settingByType("date");
    var editIndex = currentDateSetting ? allSettings.indexOf(currentDateSetting) : -1;
    var setting;
    if (!text) {
      byId("import-message").innerHTML = "基準日を入力してください。";
      return;
    }
    if (editIndex >= 0) {
      allSettings[editIndex].Text = text;
      allSettings[editIndex].Type = "date";
      allSettings[editIndex].Sort = "1";
      setting = allSettings[editIndex];
    } else {
      setting = { ID: "1", Type: "date", Text: text, URL: "", Sort: "1" };
      allSettings.push(setting);
    }
    renderSettings();
    byId("import-message").innerHTML = "基準日を保存しました。";
    if (DataService.isSharePoint()) {
      runSave([function (ok, fail) {
        var payload = { Type: setting.Type, Text: setting.Text, URL: setting.URL, Sort: setting.Sort };
        if (editIndex < 0 && !setting.Id) { DataService.add("settings", payload, function (saved) { setting.Id = saved.Id || saved.ID; setting.ID = String(setting.Id); ok(); }, fail); }
        else { DataService.update("settings", setting.Id || setting.ID, payload, ok, fail); }
      }], function () { byId("import-message").textContent = "基準日をSharePointへ保存しました。"; });
    }
  }

  function importSource() {
    if (workflowBusy || pendingSave) { return; }
    if (!adminActive) {
      return;
    }
    var source = byId("html-source").value;
    if (!source) {
      byId("import-message").innerHTML = "HTMLソースを入力してください。";
      return;
    }
    try {
      replaceImportedData(HtmlImport.parse(source));
    } catch (e) {
      byId("import-message").textContent = "HTMLを取り込めませんでした。" + (e && e.message ? e.message : "公告一覧表の構造を確認してください。");
    }
  }

  function importFile() {
    if (workflowBusy || pendingSave) { return; }
    if (!adminActive) {
      return;
    }
    var files = byId("html-file").files;
    if (!files || !files.length) {
      byId("import-message").innerHTML = "HTMLファイルを選択してください。";
      return;
    }
    HtmlImport.readFile(files[0], function (source) {
      try {
        replaceImportedData(HtmlImport.parse(source));
      } catch (e) {
        byId("import-message").textContent = "HTMLを取り込めませんでした。" + (e && e.message ? e.message : "公告一覧表の構造を確認してください。");
      }
    }, function () {
      byId("import-message").innerHTML = "HTMLファイルを読み込めませんでした。";
    });
  }

  function markEdited(event) {
    if (event.target && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) && event.target.id !== "admin-password" && !event.target.getAttribute("data-list-filter") && event.target.id !== "database-input" && event.target.id !== "data-mode-input" && event.target.id !== "fiscal-year-input") { unsaved = true; formDirty = true; }
  }

  function start() {
    var retry = document.createElement("button");
    retry.id = "retry-save"; retry.type = "button"; retry.textContent = "再保存"; retry.disabled = true;
    byId("form-message").parentNode.appendChild(retry);
    retry.onclick = function () { if (pendingSave && !workflowBusy) { pendingSave(); } };
    global.onbeforeunload = function (event) {
      if (unsaved || workflowBusy || Object.keys(selectedPdfFiles).length) {
        event = event || global.event;
        var message = "未保存の変更または選択PDFがあります。";
        if (event) { event.returnValue = message; }
        return message;
      }
    };
    document.addEventListener("change", markEdited);
    document.addEventListener("input", markEdited);
    setAdminVisibility(false);
    setupDateInput();
    setupPdfFilename();
    setupPdfDropGuard();
    setDefaultBidDate();
    updatePdfLinks();
    setupTableNavigation();
    byId("data-status").innerHTML = "テンプレート / SharePoint / CSV確認中...";
    loadData();
    HtmlExport.loadTemplate(function () {}, function () {
      byId("form-message").innerHTML = "テンプレートを読み込めないため、HTML出力とプレビューは利用できません。";
    });
    ["planned", "published"].forEach(function (kind) {
      byId(kind + "-status-filter").onchange = filterAnnouncements;
      byId(kind + "-garrison-filter").onchange = filterAnnouncements;
      byId(kind === "planned" ? "search-input" : "published-search").oninput = filterAnnouncements;
    });
    byId("published-due-filter").onchange = filterAnnouncements;
    byId("announcement-form").onsubmit = saveAnnouncement;
    byId("cancel-edit").onclick = clearForm;
    byId("export-kokoku").onclick = exportAnnouncements;
    byId("export-links").onclick = exportLinks;
    byId("export-planned-kokoku").onclick = exportPlannedAnnouncements;
    byId("export-planned-links").onclick = exportPlannedLinks;
    byId("export-settings").onclick = exportSettings;
    byId("export-html").onclick = exportHtml;
    byId("export-update-zip").onclick = function () { exportZip(false); };
    byId("export-full-zip").onclick = function () { exportZip(true); };
    byId("preview-page").onclick = previewPage;
    byId("published-check").onclick = verifyPublication;
    byId("import-source").onclick = importSource;
    byId("import-file").onclick = importFile;
    byId("setting-add").onclick = addSetting;
    byId("sort-date").onclick = toggleDateSort;
    byId("sort-planned-date").onclick = toggleDateSort;
    byId("reset-planned-sort").onclick = resetDisplaySort;
    byId("reset-published-sort").onclick = resetDisplaySort;
    byId("admin-logout").onclick = deactivateAdmin;
    byId("reload-page").onclick = reloadPage;
    byId("database-apply").onclick = switchDatabase;
    byId("data-mode-apply").onclick = switchDataMode;
    byId("fiscal-year-input").onchange = switchFiscalYear;
    byId("show-deleted").onclick = toggleDeletedList;
    byId("close-deleted").onclick = function () { setHidden(byId("deleted-list-panel"), true); };
    byId("admin-access-form").onsubmit = function (event) {
      event = event || window.event;
      if (event.preventDefault) {
        event.preventDefault();
      }
      activateAdmin();
      return false;
    };
  }

  global.onload = start;
}(this));





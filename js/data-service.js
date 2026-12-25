(function (global) {
  "use strict";

  var DataService = {};
  var currentConfig = null;
  var currentDatabase = null;
  var selectedMode = "";
  var selectedDatabase = "";
  var selectedFiscalYear = "";
  var currentUser = null;
  var modeStorageKey = "kkk-data-mode:" + (global.location ? global.location.pathname : "");
  try {
    var savedMode = global.localStorage && global.localStorage.getItem(modeStorageKey);
    if (savedMode === "CSV" || savedMode === "SHAREPOINT") { selectedMode = savedMode; }
  } catch (ignore) {}

  var DATABASE_KEYS = ["KOKOKU", "KOUJI", "OP", "KOBO"];

  function hasDatabaseKey(key) {
    var i;
    for (i = 0; i < DATABASE_KEYS.length; i += 1) {
      if (DATABASE_KEYS[i] === key) {
        return true;
      }
    }
    return false;
  }

  function databaseConfig(config, database) {
    var key = database || selectedDatabase || String(config.DEFAULT_DATABASE || "KOKOKU").toUpperCase();
    var prefix;
    if (!hasDatabaseKey(key)) {
      key = "KOKOKU";
    }
    prefix = "DB_" + key + "_";
    return {
      key: key,
      name: config[prefix + "NAME"] || key,
      announcements: config[prefix + "CSV"] || "csv/kokoku.csv",
      publishedAnnouncements: config[prefix + "PUBLIC_CSV"] || "csv/kokoku_public.csv",
      links: config[prefix + "LINKS_CSV"] || "csv/links.csv",
      publishedLinks: config[prefix + "PUBLIC_LINKS_CSV"] || "csv/links_public.csv",
      settings: config[prefix + "SETTINGS_CSV"] || "csv/settings.csv",
      settingsList: config[prefix + "SETTINGS_LIST"] || config.SETTINGS_LIST,
      announcementList: config[prefix + "ANNOUNCEMENT_LIST"] || config.ANNOUNCEMENT_LIST,
      linkList: config[prefix + "LINK_LIST"] || config.LINK_LIST,
      pdfLibrary: config[prefix + "PDF_LIBRARY"] || config.PDF_LIBRARY
    };
  }

  function listName(kind) {
    var names = {
      settings: "SETTINGS_LIST",
      announcements: "ANNOUNCEMENT_LIST",
      links: "LINK_LIST"
    };
    if (currentDatabase) {
      if (kind === "settings") { return currentDatabase.settingsList; }
      if (kind === "announcements") { return currentDatabase.announcementList; }
      if (kind === "links") { return currentDatabase.linkList; }
    }
    return currentConfig[names[kind]];
  }

  function readConfig(success, error) {
    var request = new XMLHttpRequest();
    request.open("GET", "config/config.txt", true);
    request.onreadystatechange = function () {
      var config;
      var lines;
      var i;
      var separator;
      if (request.readyState !== 4) {
        return;
      }
      if (request.status < 200 || request.status >= 300) {
        if (global.Diagnostics) {
          global.Diagnostics.httpError("CONFIG", "GET", "config/config.txt", request);
        }
        error(request);
        return;
      }
      config = {};
      lines = request.responseText.split(/\r?\n/);
      for (i = 0; i < lines.length; i += 1) {
        separator = lines[i].indexOf("=");
        if (separator > 0 && lines[i].charAt(0) !== "#") {
          config[lines[i].substring(0, separator).replace(/^\s+|\s+$/g, "")] = lines[i].substring(separator + 1).replace(/^\s+|\s+$/g, "");
        }
      }
      if (selectedMode) {
        config.DATA_MODE = selectedMode;
      }
      currentConfig = config;
      if (global.Diagnostics) {
        global.Diagnostics.log("CONFIG", "設定ファイルを読み込みました。", "DATA_MODE=" + String(config.DATA_MODE || "CSV") + " / WEB_ROOT=" + String(config.WEB_ROOT || ""));
      }
      success(config);
    };
    request.send(null);
  }

  function loadSharePoint(config, success, error, reuseConnection) {
    var result = {};
    var remaining = 4;
    var failed = false;
    var lists = [
      { key: "settings", name: config.SETTINGS_LIST, columns: ["Id", "Type", "Text", "URL", "Sort"] },
      { key: "announcements", name: config.ANNOUNCEMENT_LIST, columns: ["Id", "AuthorId", "Author/Title", "Created", "EditorId", "Editor/Title", "Modified", "Category", "Garrison", "BidDate", "HideBidDate", "Remarks", "Sort", "Status", "OperationDate", "FiscalYear", "ListKind", "PublicState", "VerifiedAt", "WorkType", "SourceAnnouncementID", "WorkflowKey", "ResultSubmittedById", "ResultSubmittedByName", "ResultSubmittedAt"] },
      { key: "links", name: config.LINK_LIST, columns: ["Id", "KokokuID", "Text", "FileName", "URL", "Type", "Sort"] }
    ];
    var i;
    function fail(request) {
      if (!failed) {
        failed = true;
        if (global.Diagnostics) {
          global.Diagnostics.error("SHAREPOINT", "SharePointデータの読み込みに失敗しました。", "設定したリスト名、WEB_ROOT、アクセス権を確認してください。");
        }
        error(request);
      }
    }
    function loaded(key, items) {
      if (key === "announcements") { items.forEach(restoreOperation); }
      result[key] = items;
      remaining -= 1;
      if (remaining === 0 && !failed) {
        if (global.Diagnostics) {
          global.Diagnostics.log("SHAREPOINT", "SharePointデータの読み込みが完了しました。", "settings=" + result.settings.length + " / announcements=" + result.announcements.length + " / links=" + result.links.length);
        }
        success(result);
      }
    }
    if (!reuseConnection) { SP.init(config.WEB_ROOT); }
    SP.getCurrentUser(function (user) { loaded("currentUser", user); }, fail);
    if (global.Diagnostics) {
      global.Diagnostics.log("SHAREPOINT", "SharePoint接続を開始しました。", "WEB_ROOT=" + String(config.WEB_ROOT || "AUTO"));
    }
    for (i = 0; i < lists.length; i += 1) {
      SP.load(lists[i].name, lists[i].columns, (function (list) {
        return function (items) { loaded(list.key, items); };
      }(lists[i])), fail);
    }
  }

  DataService.load = function (success, error) {
    currentUser = null;
    readConfig(function (config) {
      currentDatabase = databaseConfig(config);
      var scopedConfig = {};
      Object.keys(config).forEach(function (key) { scopedConfig[key] = config[key]; });
      config = scopedConfig;
      config.SETTINGS_LIST = currentDatabase.settingsList;
      config.ANNOUNCEMENT_LIST = currentDatabase.announcementList;
      config.LINK_LIST = currentDatabase.linkList;
      config.PDF_LIBRARY = currentDatabase.pdfLibrary;
      if (String(config.DATA_MODE || "CSV").toUpperCase() === "SHAREPOINT") {
        loadSharePoint(config, function (data) {
          currentUser = data.currentUser;
          data.publishedAnnouncements = data.announcements.filter(function (item) { return item.ListKind === "published"; });
          data.announcements = data.announcements.filter(function (item) { return item.ListKind !== "published"; });
          var publicIds = data.publishedAnnouncements.map(function (item) { return String(item.ID); });
          data.publishedLinks = data.links.filter(function (link) { return publicIds.indexOf(String(link.KokokuID)) >= 0; });
          data.links = data.links.filter(function (link) { return publicIds.indexOf(String(link.KokokuID)) < 0; });
          data.mode = "SHAREPOINT";
          data.database = currentDatabase.key;
          data.databaseName = currentDatabase.name;
          success(data);
        }, error);
      } else {
        CsvData.load(function (data) {
          currentUser = { id: String(config.CSV_USER_ID || "csv-user-1"), name: config.CSV_USER_NAME || "CSV開発ユーザー", isAdmin: false };
          data.mode = "CSV";
          data.database = currentDatabase.key;
          data.databaseName = currentDatabase.name;
          success(data);
        }, error, currentDatabase);
      }
    }, error);
  };

  // Load ZIP sources without changing the selected database, year or current user.
  DataService.loadPublicationDatabases = function (snapshots, success, error) {
    var result = [], index = 0;
    function next() {
      if (index === DATABASE_KEYS.length) { success(result); return; }
      var key = DATABASE_KEYS[index++];
      if (snapshots[key]) { result.push(snapshots[key]); next(); return; }
      var paths = databaseConfig(currentConfig || {}, key);
      function loaded(data) { data.database = key; data.databaseName = paths.name; result.push(data); next(); }
      function failed() { error(new Error(paths.name + "の読み込みに失敗しました。")); }
      if (!DataService.isSharePoint()) { CsvData.load(loaded, failed, paths); return; }
      var config = {};
      Object.keys(currentConfig).forEach(function (name) { config[name] = currentConfig[name]; });
      config.SETTINGS_LIST = paths.settingsList;
      config.ANNOUNCEMENT_LIST = paths.announcementList;
      config.LINK_LIST = paths.linkList;
      loadSharePoint(config, function (data) {
        data.publishedAnnouncements = data.announcements.filter(function (item) { return item.ListKind === "published"; });
        var ids = data.publishedAnnouncements.map(function (item) { return String(item.ID); });
        data.publishedLinks = data.links.filter(function (link) { return ids.indexOf(String(link.KokokuID)) >= 0; });
        loaded(data);
      }, failed, true);
    }
    next();
  };

  DataService.setMode = function (mode) {
    mode = String(mode || "").toUpperCase();
    if (mode !== "CSV" && mode !== "SHAREPOINT") {
      return false;
    }
    selectedMode = mode;
    try { if (global.localStorage) { global.localStorage.setItem(modeStorageKey, mode); } } catch (ignore) {}
    if (currentConfig) {
      currentConfig.DATA_MODE = mode;
    }
    return true;
  };

  DataService.getMode = function () {
    if (currentConfig && currentConfig.DATA_MODE) {
      return String(currentConfig.DATA_MODE).toUpperCase();
    }
    return selectedMode || "CSV";
  };

  DataService.getCurrentUser = function () {
    return currentUser ? { id: currentUser.id, name: currentUser.name, isAdmin: currentUser.isAdmin } : null;
  };

  function normalizedFiscalYear(value) {
    var match = /^R([1-9][0-9]*)$/i.exec(String(value || "").replace(/^\s+|\s+$/g, ""));
    return match ? "R" + Number(match[1]) : "";
  }

  function yearized(value, fiscalYear) {
    var source = String(value || "");
    var year = normalizedFiscalYear(fiscalYear || selectedFiscalYear || (currentConfig && currentConfig.ACTIVE_FISCAL_YEAR) || "R8");
    if (!year) { return source; }
    if (source.indexOf("{FY}") >= 0) { return source.replace(/\{FY\}/g, year); }
    return source.replace(/R[1-9][0-9]*/i, year);
  }

  DataService.setFiscalYear = function (fiscalYear) {
    var value = normalizedFiscalYear(fiscalYear);
    if (!value) { return false; }
    selectedFiscalYear = value;
    return true;
  };

  DataService.getFiscalYear = function () {
    return selectedFiscalYear || normalizedFiscalYear(currentConfig && currentConfig.ACTIVE_FISCAL_YEAR) || "R8";
  };

  DataService.canManageAnnouncement = function (item, kind, adminActive) {
    if (!currentUser || !item) { return false; }
    if (adminActive) { return true; }
    return kind === "planned" && String(item.AuthorId || "") !== "" && String(item.AuthorId) === currentUser.id;
  };

  DataService.getPublicationConfig = function (fiscalYear, database) {
    var year = normalizedFiscalYear(fiscalYear) || DataService.getFiscalYear();
    var config = currentConfig || {};
    var key = database || DataService.getDatabase();
    var paths = database ? databaseConfig(config, database) : currentDatabase;
    var folders = { KOKOKU: "be", KOUJI: "kouji", OP: "op", KOBO: "kobo" };
    var publicRoot = config["DB_" + key + "_PDF_ROOT"] || (key === "KOKOKU" && config.PDF_ROOT) || "nafin/R8/" + folders[key];
    return {
      fiscalYear: year,
      endedUrl: yearized((currentConfig || {}).ENDED_PDF_URL || "R8/4/keisai-syuuryou.pdf", year),
      pdfRoot: yearized(String(publicRoot), year).replace(/^\/?nafin\//, ""),
      pdfLibrary: yearized(String((paths || {}).pdfLibrary || config.PDF_LIBRARY || "nafin/R8/be"), year)
    };
  };

  DataService.setDatabase = function (database) {
    database = String(database || "").toUpperCase();
    if (!hasDatabaseKey(database)) {
      return false;
    }
    selectedDatabase = database;
    selectedFiscalYear = "";
    return true;
  };

  DataService.getDatabase = function () {
    if (currentDatabase && currentDatabase.key) {
      return currentDatabase.key;
    }
    return selectedDatabase || "KOKOKU";
  };

  DataService.getCsvFileName = function (kind) {
    var paths = currentDatabase || databaseConfig(currentConfig || {});
    return String(paths[kind] || "").split(/[\\/]/).pop();
  };

  // IE11 has URL.createObjectURL, but does not support the URL constructor.
  function resolvePublicUrl(value, baseUrl) {
    var resolver = document.implementation.createHTMLDocument("");
    var base = resolver.createElement("base");
    var anchor = resolver.createElement("a");
    base.href = baseUrl;
    resolver.head.appendChild(base);
    anchor.href = value;
    resolver.body.appendChild(anchor);
    return /^https?:$/.test(anchor.protocol) ? anchor.href : "";
  }

  DataService.getPublicHtmlPath = function (fiscalYear, database) {
    var config = currentConfig || {};
    var pages = { KOKOKU: "R8kokoku.html", KOUJI: "R8koukoku_kouji.html", OP: "R8open.html", KOBO: "R8koubo.html" };
    var key = database || DataService.getDatabase();
    return yearized(config["DB_" + key + "_PUBLIC_HTML"] || "nafin/" + pages[key], fiscalYear);
  };

  DataService.getPublicHtmlFileName = function (fiscalYear) {
    return DataService.getPublicHtmlPath(fiscalYear).split("/").pop();
  };

  DataService.getPublicHtmlUrl = function (fiscalYear) {
    var config = currentConfig || {};
    var site = config.PUBLIC_SITE_URL || "https://www.mod.go.jp/gsdf/nae/fin/";
    var page = DataService.getPublicHtmlPath(fiscalYear);
    return resolvePublicUrl(page, site);
  };

  DataService.getPublicLinkUrl = function (value) {
    var link = String(value || "");
    var page = DataService.getPublicHtmlUrl();
    var site = (currentConfig || {}).PUBLIC_SITE_URL || "https://www.mod.go.jp/gsdf/nae/fin/";
    if (!link) { return ""; }
    try {
      // R8/... is relative to the published HTML; nafin/... is relative to the site.
      return resolvePublicUrl(link, link.indexOf("nafin/") === 0 ? site : page);
    } catch (error) {
      return "";
    }
  };

  DataService.getPdfPreviewUrl = function (value, fileName, database) {
    var link = String(value || "");
    var name = String(fileName || link.split("/").pop() || "");
    var library;
    var root;
    var path;
    if (!DataService.isSharePoint()) { return DataService.getPublicLinkUrl(link); }
    var yearMatch = /(?:^|\/)(R[1-9][0-9]*)(?:\/|$)/i.exec(link);
    library = DataService.getPublicationConfig(yearMatch ? yearMatch[1] : DataService.getFiscalYear(), database).pdfLibrary.replace(/\/$/, "");
    root = global.SP && global.SP.webRoot ? global.SP.webRoot : String((currentConfig && currentConfig.WEB_ROOT) || "");
    if (!library || !name) { return ""; }
    try { name = decodeURIComponent(name); } catch (ignore) {}
    if (!/^https?:\/\//i.test(library) && library.charAt(0) !== "/") {
      library = String(root || "").replace(/\/$/, "") + "/" + library;
    }
    path = library + "/" + encodeURIComponent(name);
    // Server-relative storage paths do not need a detached HTML document.
    // IE mode can leave that document's anchor.protocol unresolved.
    if (/^https?:\/\//i.test(path)) { return path; }
    var origin = /^(https?:\/\/[^\/]+)/i.exec(String(global.location.href || ""));
    return origin && path.charAt(0) === "/" ? origin[1] + path : "";

  };

  function operationMetadata() {
    var now = new Date().toISOString(), user = DataService.getCurrentUser() || {};
    return {EditorId: String(user.id || ""), EditorName: user.name || "不明", Modified: now, OperationDate: now};
  }

  DataService.operationMetadata = operationMetadata;

  // SharePoint changes Editor and Modified even on a sort-only MERGE. Keep the
  // business operator and time together in the existing single-line text column.
  // Only the wire value is packed; tables and CSV use the original separate keys.
  function operationValue(item) {
    var date = item.OperationDate || item.Modified || "";
    var prefix = date + "|op1|" + (item.EditorId || "") + "|";
    var name = String(item.EditorName || "").replace(/[\r\n]+/g, " ");
    // With an unusually long display name, retain the complete numeric user ID.
    return prefix + (prefix.length + name.length <= 255 ? name : "");
  }

  function restoreOperation(item) {
    var match = /^([^|]*)\|op1\|([^|]*)\|(.*)$/.exec(item.OperationDate || "");
    if (!match) {
      // Before op1 the displayed pair was the built-in Editor/Modified.
      item.OperationDate = item.Modified || item.OperationDate || "";
      return;
    }
    item.Modified = item.OperationDate = match[1];
    item.EditorId = match[2];
    item.EditorName = match[3];
    item._operationStored = true;
  }

  function noticePayload(data, metadata) {
    var payload = {};
    Object.keys(data).forEach(function (key) {
      if (key !== "OperationDate") { payload[key] = data[key]; }
    });
    if (metadata) { payload.OperationDate = operationValue(metadata); }
    return payload;
  }

  // A multi-step creation needs a parent ID before saving links. Reserve it
  // with the previous (or empty) operation, not a prematurely confirmed one.
  DataService.add = function (kind, data, success, error, previousOperation) {
    var metadata = kind === "announcements" ? previousOperation || operationMetadata() : null;
    function saved(result) {
      if (success) { success(result, metadata); }
    }
    if (DataService.isSharePoint()) {
      SP.add(listName(kind), metadata ? noticePayload(data, metadata) : data, saved, error);
      return;
    }
    saved(data);
  };

  DataService.checkAnnouncementVersion = function (item, success, error) {
    SP.checkVersion(listName("announcements"), item.Id || item.ID, success, error);
  };

  DataService.update = function (kind, itemId, data, success, error, database) {
    var metadata = kind === "announcements" ? operationMetadata() : null;
    function saved(result) {
      if (success) { success(result, metadata); }
    }
    if (DataService.isSharePoint()) {
      SP.update(database && metadata ? databaseConfig(currentConfig, database).announcementList : listName(kind), itemId,
        metadata ? noticePayload(data, metadata) : data, saved, error);
      return;
    }
    saved(data);
  };

  // Preserve legacy rows on their FIRST maintenance write, before SharePoint
  // replaces its built-in editor. Never substitute the current administrator.
  DataService.saveMaintenance = function (item, patch, success, error, database) {
    var list = database ? databaseConfig(currentConfig, database).announcementList : listName("announcements");
    SP.update(list, item.Id || item.ID, noticePayload(patch, item._operationStored ? null : item), function () {
      item._operationStored = true;
      success();
    }, error);
  };

  DataService.remove = function (kind, itemId, success, error) {
    if (String(currentConfig.DATA_MODE || "CSV").toUpperCase() === "SHAREPOINT") {
      SP.remove(listName(kind), itemId, success, error);
      return;
    }
    if (success) { success(); }
  };

  DataService.isSharePoint = function () {
    return currentConfig && String(currentConfig.DATA_MODE || "CSV").toUpperCase() === "SHAREPOINT";
  };

  function pdfFolder(fiscalYear) {
    return String(DataService.getPublicationConfig(fiscalYear).pdfLibrary || "").replace(/^\s+|\s+$/g, "");
  }

  function pdfUploadFailureDetail(request, folder, fileName, file) {
    var status = request && typeof request.status !== "undefined" ? String(request.status) : "?";
    var reason;
    if (request && request.uploaded) {
      reason = "PDF本体のアップロードは完了しています。SharePointで対象ファイルのチェックアウト状態とチェックイン権限を確認してください。";
    } else if (status === "401" || status === "403") {
      reason = "SharePointへのログイン状態、またはPDF保存フォルダーの書き込み権限を確認してください。";
    } else if (status === "404") {
      reason = "設定したPDF保存フォルダーが存在するか確認してください。";
    } else if (status === "409" || status === "412") {
      reason = "同名ファイルまたは同時更新との競合を確認してください。";
    } else if (status === "413") {
      reason = "PDFがSharePointまたはWebサーバーの容量制限を超えています。";
    } else if (status === "400") {
      reason = "PDF名、保存先、ファイル形式を確認してください。";
    } else if (status === "0" || status === "?") {
      reason = "ブラウザーのPDF読込機能、通信、ログイン状態、CORS設定を確認してください。";
    } else {
      reason = "SharePointの応答とPDF保存先の制約を確認してください。";
    }
    return (request && request.uploaded ? "チェックイン確認" + (status !== "?" ? " / 応答HTTP " + status : "") : "HTTP " + status) + (request && request.statusText ? " " + request.statusText : "") +
      "\r\nFile=" + String(fileName || (file && file.name) || "不明") +
      " / Size=" + (file && typeof file.size === "number" ? file.size + " bytes" : "不明") +
      "\r\nFolder=" + (folder || "未設定") + "\r\n" + reason;
  }

  DataService.runPdfUploadDiagnostics = function () {
    var folder = pdfFolder(DataService.getFiscalYear());
    var mode = DataService.getMode();
    if (global.Diagnostics) {
      global.Diagnostics.log("PDF-UPLOAD", "PDF保存設定を確認しています。", "Mode=" + mode + " / Database=" + DataService.getDatabase() + " / Folder=" + (folder || "未設定"));
    }
    if (mode !== "SHAREPOINT") {
      if (global.Diagnostics) {
        global.Diagnostics.warn("PDF-UPLOAD", "CSVモードではPDFをSharePointへアップロードしません。", "選択したPDFはブラウザーのメモリ上に保持され、ZIP出力に含まれます。実際の書き込み権限はSharePointモードで確認してください。");
      }
      return;
    }
    if (!folder) {
      if (global.Diagnostics) { global.Diagnostics.error("PDF-UPLOAD", "PDF保存先が設定されていません。", "DB_..._PDF_LIBRARY または PDF_LIBRARY を設定してください。"); }
      return;
    }
    if (!global.SP || !global.SP.checkFolder) {
      if (global.Diagnostics) { global.Diagnostics.error("PDF-UPLOAD", "PDF保存先を確認できません。", "SP.checkFolder が読み込まれていません。"); }
      return;
    }
    global.SP.checkFolder(folder, function (result) {
      if (global.Diagnostics) {
        global.Diagnostics.log("PDF-UPLOAD", "PDF保存フォルダーへの接続を確認しました。", "Folder=" + (result.ServerRelativeUrl || folder) + "\r\n書き込み権限と容量制限は、実際のPDF保存結果で判定します。");
      }
    }, function (request) {
      var detail = pdfUploadFailureDetail(request, folder, "診断", null);
      if (global.Diagnostics) { global.Diagnostics.error("PDF-UPLOAD", "PDF保存フォルダーを利用できません。", detail); }
      if (global.ErrorNotice) { global.ErrorNotice.notify("PDF保存先を利用できません。右上の「診断」で保存先、ログイン状態、権限を確認してください。"); }
    });
  };

  DataService.uploadPdf = function (file, fileName, success, error, purpose, fiscalYear, isReserved) {
    var folder = pdfFolder(fiscalYear || DataService.getFiscalYear());
    var label = purpose || "PDF";
    var valid = !!file && /\.pdf$/i.test(String(file.name || "")) && !(typeof file.size === "number" && file.size === 0);
    if (global.Diagnostics && global.Diagnostics.checkPdfFile) {
      valid = global.Diagnostics.checkPdfFile(file, label);
    }
    if (!valid) {
      if (error) { error({ status: 400, statusText: "PDF事前確認エラー" }); }
      return;
    }
    if (!DataService.isSharePoint()) {
      if (global.Diagnostics) { global.Diagnostics.warn("PDF-UPLOAD", "CSVモードのためPDFはSharePointへアップロードしません。", fileName || (file && file.name) || ""); }
      if (success) { success(); }
      return;
    }
    if (!folder) {
      if (global.Diagnostics) { global.Diagnostics.error("PDF-UPLOAD", label + "の保存先が設定されていません。", "DB_..._PDF_LIBRARY または PDF_LIBRARY を設定してください。"); }
      if (error) { error({ status: 400, statusText: "PDF保存先が未設定です。" }); }
      return;
    }
    if (global.Diagnostics) { global.Diagnostics.log("PDF-UPLOAD", label + "のアップロードを開始しました。", "File=" + fileName + " / Size=" + (typeof file.size === "number" ? file.size + " bytes" : "不明") + " / Folder=" + folder); }
    // A deleted announcement may have left its PDF in this DB/year's library.
    // Reserve a free name at save time, even for ordinary and result notices.
    SP.uploadNewFile(folder, fileName, file, function (result) {
      fileName = result && result.savedFileName || fileName;
      if (global.Diagnostics) { global.Diagnostics.log("PDF-UPLOAD", label + "のアップロードに成功しました。", "File=" + fileName + " / Folder=" + folder); }
      if (success) { success(result); }
    }, function (request) {
      var detail = pdfUploadFailureDetail(request, folder, (request && request.savedFileName) || fileName, file);
      if (global.Diagnostics) { global.Diagnostics.error("PDF-UPLOAD", request && request.uploaded ? label + "はアップロード済みですが、チェックインを確認できませんでした。" : label + "をアップロードできませんでした。", detail); }
      if (global.ErrorNotice) { global.ErrorNotice.notify(request && request.uploaded ? label + "本体はアップロード済みですが、チェックインを確認できませんでした。変更は保持しています。右上の「診断」とSharePointの対象ファイルを確認してください。" : label + "をSharePointへ保存できませんでした。変更は保持しています。右上の「診断」で原因を確認し、「再保存」を押してください。"); }
      if (error) { error(request); }
    }, isReserved);
  };

  DataService.readPdf = function (link, success, error, database) {
    var request;
    var url;
    if (!DataService.isSharePoint()) { if (error) { error(); } return; }
    url = DataService.getPdfPreviewUrl(link.URL, link.FileName, database);
    if (!url) {
      if (global.Diagnostics) { global.Diagnostics.error("PDF", "PDF取得URLを生成できません。", "Database=" + (database || DataService.getDatabase()) + " / Link=" + link.URL + " / File=" + link.FileName); }
      if (error) { error({statusText:"PDF取得URLを生成できません。"}); } return;
    }
    if (global.Diagnostics) { global.Diagnostics.log("PDF", "ZIP用PDFを取得しています。", "GET " + url); }
    request = new XMLHttpRequest();
    request.open("GET", url, true);
    request.responseType = "arraybuffer";
    request.onreadystatechange = function () {
      if (request.readyState !== 4) { return; }
      if (request.status >= 200 && request.status < 300 && request.response) {
        success(new Blob([request.response], { type: "application/pdf" }));
      } else {
        if (global.Diagnostics) { global.Diagnostics.httpError("PDF", "GET", url, request); }
        if (error) { error(request); }
      }
    };
    request.send(null);
  };

  global.DataService = DataService;
}(this));



# kkk - 令和8年度入札公告管理システム

## 1. プロジェクト概要

### 目的
防衛省陸上自衛隊北部方面隊が公開する「令和8年度入札公告一覧」HTMLを、ブラウザベースのWebアプリケーションで以下の処理を実現：

1. **取り込み** - 既存HTMLから構造化データを自動抽出
2. **編集** - データベース/メモリ上で公告情報を管理・修正
3. **生成** - 編集データから新しいHTMLを自動生成
4. **配布** - HTML + PDFをZIP形式でパッケージ化

### 対象ユーザー
- 北部方面会計隊本部の担当官（会計官、財務管理官）
- 各駐屯地の会計隊
- 入札情報の発行・更新・配布を行う部隊

### 実装形式
- **クライアントサイドWebアプリ** - ブラウザのみで動作
- **フレームワーク不使用** - Vanilla JavaScript（依存関係なし）
- **デュアルモード** - CSVモード（デフォルト）+ SharePoint連携モード（オプション）

### HTML生成の設計方針
- 元HTMLは`config/koukoku.html`をテンプレートとして使用
- 生成時に変更するのは、基準日と公告テーブルの文字・数値のみ
- テンプレートのデザイン、タグ構造、検索・ソート用スクリプトは変更しない
- 公告の追加・削除・修正は公告テーブルの行単位で反映する

## 2. 主な機能

- 📄 **HTML解析** - 既存の入札公告HTML（R8年度対応）を自動解析
  - 2段上部テーブルから設定情報抽出
  - 複数PDFリンク対応
  - 相対・絶対URL自動変換
  
- ✏️ **公告管理** - 公告の追加・修正・削除
  - CSVモードでメモリ上管理
  - SharePoint連携時は自動クラウド保存
  - 新規登録・修正・追加公告・結果作業では、エクスプローラーから該当する品目の行にPDFを1ファイルずつドラッグ＆ドロップできます。「PDFを選択」ボタンも使えます。
  - 表示されたファイル名と品目を確認してから「保存」を押してください。保存前に同じ行に別のPDFをドロップすると差し替えられます。複数ファイルの同時指定、PDF以外、空ファイルは受け付けず、直前の選択を維持します。
  
- 🔍 **検索・フィルタリング** - キーワード検索、駐屯地別絞り込み、入札日ソート
  - クライアントサイド処理で高速フィルタリング
  - 公告リストの「掲載終了の確認対象のみ」は、現在のDB・作業年度、状態、駐屯地、品名検索に合う公告のうち、入札日が本日以前（日本時間）で「掲載終了の確認対象」と表示される公告を抽出します。件数はPDFの数ではなく公告の数です。チェックを外すと他の検索条件を維持し、「元の表示順に戻す」では全条件を解除します。
  - 抽出は画面表示のみです。自動で掲載終了にはならず、公開ページや出力内容も変わりません。抽出中は元の並び順を変更する上下ボタンは使えませんが、入札日での表示上の並べ替えは可能です。
  
- 📊 **データ出力** - CSV形式でのデータエクスポート
  - 公告、リンク、設定の3ファイル出力
  
- 🌐 **HTML再生成** - 編集データから公告一覧HTMLを自動生成
  - 元のHTMLと完全互換の構造
  - ブラウザ上でリアルタイムプレビュー
  
- 📦 **ZIP配布** - HTMLとPDFをまとめてZIP形式で配布
  - 更新分ZIPと全データZIPの2パターン
  - どのDBから作成しても、選択年度の公告・工事・OP・公募を1つのZIPにまとめます（例：`R8_all_update.zip`）。HTMLは4つのDBそれぞれの一覧全体、PDFは更新分なら公開待ち、全データなら出力対象全件です。掲載終了の共通PDFは従来どおり同梱しません。
  - SharePointでは別DBを読み込んで集約し、ZIP作成・ダウンロード開始成功後に各DBの公開状態を保存します。DBやPDFの読み込み失敗・キャンセルでは公開状態を変更しません。
  - CSVモードではDB切替前の編集と選択PDFを同じ画面を開いている間保持します。未選択のPDF本体はZIPに含みません。状態を永続化する場合は各DBのCSVを出力してください。
  - ZIP.jsライブラリで実装
  
- ☁️ **SharePoint連携** - クラウドストレージへの自動保存（オプション）
  - Microsoft 365テナント対応
  - XMLHttpRequestによるREST API + SharePointのログインセッション

## クイックスタート

1. **ブラウザで開く**
   ```bash
   index.html をブラウザで開く
   ```

2. **HTMLを取り込む**
   - R8年度入札公告一覧HTMLをアップロード、または ソースコードを貼り付け

3. **公告を編集**
   - 新規追加、既存データの修正、削除

4. **データを出力**
   - CSV、HTML、ZIPなど複数形式で出力可能

## ファイル構成

```
kkk/
├── index.html           # メインUI
├── css/style.css       # UIスタイル
├── js/                 # JavaScriptモジュール
│   ├── app.js         # メインアプリケーション
│   ├── html-import.js # HTML解析エンジン
│   ├── html-export.js # HTML生成エンジン
│   ├── csv-data.js    # CSV処理
│   ├── zip-export.js  # ZIP生成
│   └── data-service.js# データ永続化層
├── csv/                # サンプルCSVデータ
├── config/             # 設定ファイル・koukoku.htmlテンプレート
├── SETUP.md           # 詳細セットアップガイド
└── README.md          # このファイル
```

## 技術スタック

- **フロントエンド**: HTML5 + CSS3 + Vanilla JavaScript
- **データ形式**: CSV, JSON, ZIP
- **クラウド連携**: SharePoint Online（オプション）
- **ブラウザ互換性**: Chrome, Firefox, Edge, Safari

## 3. アーキテクチャ詳細

### 3.1 システム全体図

```
┌─────────────────────────────────────────────────────────────┐
│                 Browser (Single Page App)                    │
├─────────────────────────────────────────────────────────────┤
│  index.html (UI) + style.css                               │
│         ↓                                                    │
│  js/app.js (メインアプリケーション)                          │
│  ├─→ js/html-import.js (HTML解析)                          │
│  ├─→ js/html-export.js (HTML生成)                          │
│  ├─→ js/csv-data.js (CSV処理)                              │
│  ├─→ js/zip-export.js (ZIP生成)                            │
│  └─→ js/data-service.js (データ永続化)                      │
│                 ↓                                            │
│          グローバル状態管理                                   │
│          - allAnnouncements[]                               │
│          - allLinks[]                                       │
│          - allSettings[]                                    │
└────────────────┬─────────────────────────────────────────────┘
                 │
         ┌───────┴────────────────────┐
         │                            │
    ┌────▼────────┐          ┌───────▼──────┐
    │  CSV Mode    │          │  SharePoint  │
    │  (デフォルト) │          │   Mode       │
    │  メモリ保存  │          │  (オプション) │
    │  手動DL      │          │  API連携     │
    └──────────────┘          └──────────────┘
```

### 3.2 データフロー

#### 取り込みフロー
```
既存 R8kokoku.html
        ↓
HtmlImport.parse(htmlSource)
  ├─ 1段目table → settingsFrom() → 注意事項抽出
  ├─ table rows → 公告行ごとに解析
  └─ anchors → PDFリンク抽出
        ↓
配列作成:
  - announcements[] {ID,Category,Garrison,BidDate,Remarks,Sort,Status}
  - links[] {ID,KokokuID,Text,FileName,URL,Type,Sort}
  - settings[] {ID,Type,Text,URL,Sort}
        ↓
app.js で replaceImportedData(data)
        ↓
メモリに格納：allAnnouncements, allLinks, allSettings
        ↓
render(allAnnouncements) でUI表示
```

#### 編集フロー
```
UI入力 (form submit)
        ↓
saveAnnouncement() / addSetting() / deleteAnnouncement()
        ↓
メモリ配列を更新
  - 新規: push()
  - 修正: splice() → 再挿入
  - 削除: splice()
        ↓
CSV Mode: メモリのみ
SharePoint Mode: DataService.add/update/remove()
        ↓
filterAnnouncements() で再フィルタ → render()
        ↓
UI更新
```

#### 出力フロー
```
メモリ状態 (allAnnouncements, allLinks, allSettings)
        ↓
        ├─→ CsvData.toCsv() ─→ kokoku.csv, links.csv, settings.csv
        ├─→ HtmlExport.create() ─→ R8kokoku.html（公告DBの場合）
        │   └─→ HtmlExport.openPreview() でブラウザ新窓表示
        └─→ ZipExport.create() ─→ nafin.zip（更新分／全データ）
             (更新分 vs 全データ)
```

### 3.3 モジュール詳細仕様

#### **js/html-import.js** - HTML解析エンジン

**入力**
- HTMLソース (string)

**出力**
```javascript
{
  announcements: [
    {
      ID: "1",                    // 一意識別子 (内部生成)
      Category: "NEW",            // 区分: "NEW" | "" | "結果"
      Garrison: "札幌",          // 駐屯地名
      BidDate: "R8.9.10",        // 入札日
      Remarks: "",               // 備考
      Sort: "1",                 // ソート順序
      Status: "公告登録"          // 状態: "公告登録" | "内容修正" | "入札終了登録" | "公告反映済" | "結果反映済"
    },
    ...
  ],
  links: [
    {
      ID: "1",                   // 一意識別子
      KokokuID: "1",            // 属する公告ID
      Text: "品名 ほか99件",    // リンク表示テキスト
      FileName: "080827-xxx.pdf", // ファイル名（URL から自動抽出）
      URL: "R8/be/080827-xxx.pdf", // 相対URLパス
      Type: "公告",             // "公告" | "変更公告"
      Sort: "1"                 // 複数リンク時の順序
    },
    ...
  ],
  settings: [
    {
      ID: "1",
      Type: "date",             // date 固定
      Text: "令和８年８月２７日現在",
      URL: "",                  // 未使用
      Sort: "1"
    },
    ...
  ]
}
```

**解析ルール詳細**
1. **基準日抽出**
   - 「令和○年○月○日現在」の文字列だけを date として処理
   - タイトル、注意事項、外部リンクは原本テンプレートから変更しない

2. **リンク抽出**
   - 相対URL変換: `/nafin/R{年度}/` 以降を抽出 → `R8/be/xxx.pdf` など
   - ファイル名抽出: URL の最後の `/` 以降
   - `https://.pdf/` は自動除外（ダミーリンク）
   - 複数リンクは Sort 順で管理

3. **公告行解析**
   - テーブルの各 `<tr>` をスキャン
   - TD が 5個以上の行を処理対象
   - セル0: Category (区分)
   - セル1: Garrison (駐屯地)
   - セル2: PDFリンク群 (複数の `<a>` 要素)
   - セル3: BidDate (入札日)
   - セル4: Remarks (備考)

#### **js/html-export.js** - HTML生成エンジン

**入力**
```javascript
HtmlExport.create(
  announcements[],  // 公告配列
  links[],          // リンク配列
  settings[]        // 設定配列
)
```

**出力**
- 完全な R8kokoku.html テキスト（内自動スタイル+JavaScript含む）

**生成HTML構造**（完全準拠）

```html
<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>R8年度入札公告一覧</title>
  <style>
    /* 全スタイル内埋め込み */
    body { margin:0; background:#fff; }
    table { border-collapse:collapse; }
    th { background-color:#008b8b; color:white; }
    /* 追加スタイル... */
  </style>
</head>
<body>

<!-- ==== 1段目テーブル：タイトル + 注意事項 ==== -->
<table border="0" width="100%">
<colgroup>
  <col style="width:30%">
  <col style="width:70%">
</colgroup>
<tbody>
<tr>
  <th>
    <h1>令和8年度<span style="color:red;">入札公告</span>一覧</h1>
  </th>
  <th style="font-size:12px;text-align:left;">
    ■ 注意事項1<br>
    ■ 注意事項2<br>
    ■ <a href="https://...">外部リンク</a>
  </th>
</tr>
<tr>
  <th colspan="2" align="left"></th>
</tr>
</tbody>
</table>

<!-- ==== 2段目テーブル：検索UI ==== -->
<table width="100%">
<colgroup>
  <col style="width:60%">
  <col style="width:20%">
  <col style="width:20%">
</colgroup>
<tbody>
<tr>
  <th align="left">
    <label style="font-size:15px;">品名等で検索:</label>
    <input type="text" id="searchInput" 
           style="width:275px;height:25px;font-size:15px;border:1px solid black;"
           placeholder="キーワード">
    <br>
    <label style="font-size:15px;">駐屯地で検索:</label>
    <select id="searchInput2" 
            style="width:300px;height:25px;font-size:15px;border:1px solid black;border-radius:2px;">
      <option value="">全て</option>
      <option value="札幌">札幌</option>
      <option value="真駒内">真駒内</option>
      <!-- 駐屯地リスト自動生成 -->
    </select>
    <br>
    <label>令和８年８月２７日現在</label>
  </th>
</tr>
</tbody>
</table>

<!-- ==== 公告テーブル ==== -->
<table border="1" id="myTable" style="border-collapse:collapse;" 
       width="100%" cellpadding="3" cellspacing="0" align="left">
<colgroup>
  <col style="width:5%">
  <col style="width:20%">
  <col style="width:45%">
  <col style="width:15%">
  <col style="width:15%">
</colgroup>
<thead>
<tr style="background-color:#008b8b;color:white;" align="center">
  <th>区分</th>
  <th>駐屯地</th>
  <th>品名</th>
  <th id="sortDate" style="cursor:pointer;">入札日▲▼</th>
  <th>備考</th>
</tr>
</thead>
<tbody>

<!-- 行: i % 2 で背景色を #fafdff または #f0fff0 に交互配置 -->
<tr style="background-color:#fafdff;">
  <td align="center"><font color="red">NEW</font></td>
  <td align="center">札幌</td>
  <td>
    <a href="R8/be/080827-xxx.pdf" target="_blank">品名</a><br>
    <a href="R8/be/080827-yyy.pdf" target="_blank">別紙</a>
  </td>
  <td align="center">R8.9.10</td>
  <td align="center"></td>
</tr>

<tr style="background-color:#f0fff0;">
  <td align="center"><font color="red">結果</font></td>
  ...
</tr>

</tbody>
</table>

<!-- ==== インラインJavaScript ==== -->
<script>
(function(){
  var input = document.getElementById('searchInput');
  var station = document.getElementById('searchInput2');
  var table = document.getElementById('myTable');
  var descending = false;
  
  function filter(){
    // キーワード検索 + 駐屯地フィルタ実装
  }
  
  function sortDate(){
    // 入札日でソート実装
  }
  
  input.onkeyup = filter;
  station.onchange = filter;
  document.getElementById('sortDate').onclick = sortDate;
})();
</script>

</body>
</html>
```

**重要な仕様**
- ✅ CSS はすべてインライン (外部参照なし)
- ✅ JavaScript は1つの `<script>` タグ内
- ✅ CDN/外部ライブラリ依存なし
- ✅ UTF-8 自動宣言
- ✅ 交互行背景色（#fafdff ↔ #f0fff0）
- ✅ 見出しは #008b8b + 白字
- ✅ NEW/結果/区分空欄の区別表示
- ✅ 複数リンクは `<br>` で区切り
- ✅ target="_blank" でPDF開く

#### **js/csv-data.js** - CSV処理

**変換仕様**

```javascript
// Object → CSV
CsvData.toCsv([
  {ID:"1", Category:"NEW", Garrison:"札幌", ...},
  ...
], ["ID", "Category", "Garrison", ...])

// 出力:
// ID,Category,Garrison,...
// 1,NEW,札幌,...
// 2,変更,真駒内,...

// CSV → Object
CsvData.fromCsv("ID,Name\n1,A\n2,B", ["ID", "Name"])
// [{ID:"1", Name:"A"}, {ID:"2", Name:"B"}]
```

**CSV 3ファイル仕様**

|ファイル名|役割|主要列|
|-------|------|-----|
|kokoku.csv|公告マスタ|ID, Category, Garrison, BidDate, Remarks, Sort, Status|
|links.csv|PDFリンク|ID, KokokuID, Text, FileName, URL, Type, Sort|
|settings.csv|基準日|ID, Type, Text, URL, Sort（date 1行のみ）|

#### **js/zip-export.js** - ZIP生成

**実装方式**
- ZIP ヘッダをバイナリで直接構築
- File API + Blob で圧縮ファイル生成
- Base64 エンコードなし（直接バイナリ）

**ZIP 内部構造**
```
nafin/
├── R{年度}kokoku.html  (生成HTML。例：R8kokoku.html、R9kokoku.html)
└── R8/be/
    ├── 080827-xxx.pdf  (アップロード済みPDF)
    ├── 080827-yyy.pdf
    └── ...
```

**使用方法**
```javascript
ZipExport.create([
  {name: "nafin/R{年度}kokoku.html", content: htmlString},
  {name: "nafin/R{年度}/be/xxx.pdf", file: File},
  ...
], function(blob){
  // blob をダウンロード
})
```

## 4. 運用・保守

### 4.1 CSVモード運用

公告予定のダミーデータは4種類のCSVに分けています。各DBに新規・内容修正・別投稿者の公告予定3件、本リスト8件があります。本リスト内の掲載終了2件から結果作業の仮行も自動表示されます。公告は物品購入・保守役務、工事は改修・補修工事、OPは用品の見積依頼、公募は売店などの設置・経営希望者募集を例にしています。すべて架空の動作確認用です。

| 種別 | 公告予定 | 予定のPDFリンク |
|---|---|---|
| 公告 | csv/kokoku.csv | csv/links.csv |
| 工事 | csv/kouji.csv | csv/kouji_links.csv |
| OP | csv/op.csv | csv/op_links.csv |
| 公募 | csv/kobo.csv | csv/kobo_links.csv |

4種類のCSV保存先と設定は用意済みです。サンプルPDFの実ファイルは含みません。SharePointの実リストは接続できないため、作成有無を確認していません。必要な実リスト名と列型は4.2.1節を参照してください。

**流れ**
1. index.html をWebサーバに配置
2. ユーザーがブラウザで開く
3. HTML取り込み → 編集 → CSV/HTML/ZIP出力
4. ダウンロードしたファイルを配布

公告予定リストと公告リストの「PDF確認」は、選択中のPDFがあればそのファイルを開きます。SharePointモードで再読込した後は設定したPDF保存フォルダー、CSVモードでPDF本体がメモリにない場合は公開URLを開きます。

**利点**
- サーバ側の処理なし
- データはメモリのみ
- 簡単デプロイ

**制限**
- ページ再読み込み時にデータ消失
- 複数ユーザーでの同時編集非対応

### 4.2 SharePoint モード運用

**前提条件**
- Microsoft 365 テナント
- SharePoint Online サイト
- Azure AD 認証

**設定**
```
config.txt:
DATA_MODE=SHAREPOINT
WEB_ROOT=/sites/finance
SETTINGS_LIST=kokoku_settings
ANNOUNCEMENT_LIST=kokoku
LINK_LIST=kokoku_links
PDF_LIBRARY=nafin/R8/be
```

**利点**
- クラウドストレージ
- データ永続化
- 複数ユーザー対応
- 履歴管理

### 4.2.1 必要なSharePointリストと列（2026-09-22）

以下は現在の `config/config.txt`、`js/data-service.js`、`js/sp.js` に対応する構成です。実環境のリスト作成・権限設定・接続試験は手動で実施します。記載は試験完了を意味しません。

| 対象 | 公告リスト | リンクリスト | 設定リスト | PDF保存フォルダー（設定値） |
|---|---|---|---|---|
| 物件・役務 | kokoku | kokoku_links | kokoku_settings | nafin/R8/be |
| 工事 | kouji | kouji_links | kouji_settings | nafin/R8/kouji |
| オープンカウンター | op | op_links | op_settings | nafin/R8/op |
| 公募 | kobo | kobo_links | kobo_settings | nafin/R8/kobo |

並び順の列は12リストすべてで `sortorder`（1行テキスト）として作成してください。`sort` は環境によって予約名として拒否されるため使用しません。アプリ内部・CSVの `Sort` は、SharePointへの読み込み・追加・更新時に `sortorder` へ変換されます。

合計12リストです。公告予定と公開公告は同じ公告リストに保存し、`listkind` で区別します。CSVの予定用・公開用ファイルごとに別のSharePointリストを作る必要はありません。PDF本体はリスト列ではなくドキュメントライブラリ内のフォルダーに保存します。

列は以下の英小文字名で作成して内部名を確定し、その後必要なら表示名を日本語へ変更してください。追加列はすべて存在する必要がありますが、値の入力は任意（空欄可）にします。標準のタイトル列も入力必須を解除してください。アプリはタイトルを保存しません。

**4つの公告リストに共通する追加列**

| 内部名 | アプリ項目 | SharePoint列型 | 内容・値の例 |
|---|---|---|---|
| category | Category | 1行テキスト | NEW／空欄／結果 |
| garrison | Garrison | 1行テキスト | 札幌などの駐屯地名 |
| biddate | BidDate | 1行テキスト | R8.9.10（和暦文字列） |
| remarks | Remarks | 複数行テキスト（プレーンテキスト、追記なし） | 備考 |
| sortorder | Sort | 1行テキスト | 表示順の整数文字列（例：1） |
| status | Status | 1行テキスト | 公告登録、内容修正、公告反映済など |
| operationdate | OperationDate | 1行テキスト（255文字） | アプリの最終操作日時・操作者（下記参照） |
| fiscalyear | FiscalYear | 1行テキスト | 入札日から算出した年度（R8、R9など） |
| listkind | ListKind | 1行テキスト | planned＝公告予定、published＝公開公告 |
| publicstate | PublicState | 1行テキスト | 公告掲載中／掲載終了／結果掲載中 |
| verifiedat | VerifiedAt | 1行テキスト | HTML照合成功日時（ISO 8601） |
| worktype | WorkType | 1行テキスト | 通常公告は空欄、結果作業はRESULT |
| sourceannouncementid | SourceAnnouncementID | 1行テキスト | 結果作業が上書きする元公告のID |
| workflowkey | WorkflowKey | 1行テキスト（一意の値を強制） | 結果作業の重複防止キー（RESULT:元公告ID） |
| resultsubmittedbyid | ResultSubmittedById | 1行テキスト | 結果PDFを保存したユーザーID |
| resultsubmittedbyname | ResultSubmittedByName | 1行テキスト | 結果PDFを保存したユーザー名 |
| resultsubmittedat | ResultSubmittedAt | 1行テキスト | 結果PDFの保存日時（ISO 8601） |

**4つのリンクリストに共通する追加列**

| 内部名 | アプリ項目 | SharePoint列型 | 内容 |
|---|---|---|---|
| kokokuid | KokokuID | 1行テキスト | 同じ種別の公告リストのIDを保持 |
| text | Text | 1行テキスト | 品名・PDFリンクの表示名 |
| filename | FileName | 1行テキスト | PDFファイル名 |
| url | URL | 1行テキスト | R8/be/xxx.pdf などの相対URL |
| type | Type | 1行テキスト | 公告、変更公告など |
| sortorder | Sort | 1行テキスト | 同じ公告内のリンク順序 |

**4つの設定リストに共通する追加列**

| 内部名 | アプリ項目 | SharePoint列型 | 内容 |
|---|---|---|---|
| type | Type | 1行テキスト | date |
| text | Text | 1行テキスト | 基準日 |
| url | URL | 1行テキスト | 現在は未使用、空欄 |
| sortorder | Sort | 1行テキスト | 1 |

設定リストには、基準日の `type=date` を1件登録します。作業年度は保存せず、起動時に日本時間のカレンダーから決定します。

**SharePoint標準列（追加作成しない）**

| 標準列 | 型 | 使用方法 |
|---|---|---|
| ID（RESTではId） | 自動採番の整数 | 各リストの項目ID。CSVのIDをそのまま採番させるものではありません |
| 作成者（Author） | ユーザーまたはグループ | 公告の投稿者。AuthorIdとAuthor/Titleとして読み込み |
| 作成日時（Created） | 日付と時刻 | 公告の投稿日時。画面では日本時間表示 |

`AuthorId`、`AuthorName`、`Created` を同名の独自列として作成しないでください。CSVの投稿者情報と異なり、SharePointではログインユーザーと標準列を使用します。

**列型の注意点**

- 現コードは列の型に応じた保存値の自動変換を行いません。`sortorder`・`sourceannouncementid`・`kokokuid` は数値の意味を持ちますが、現実装に合わせてテキスト列としています。数値列・参照列への変更には保存処理の対応が必要です。
- `kokokuid` は保存時に文字列へ統一します。新規公告にはSharePointが返したIDを設定し、リンクの親IDにも反映します。
- `biddate`・`operationdate`・`verifiedat` は標準Createdと異なりテキスト列です。URL列も「ハイパーリンクまたは画像」ではなくテキスト列です。
- 1行テキストの長さに収まる品名・ファイル名・URLで試験してください。長い値を扱う場合は列設計と入力制限の確認が必要です。
- 既存公告の `listkind` が空欄だと予定側へ読み込まれます。公開公告は正本のHTMLと対応を確認して `published` と公開状態を設定してください。

**年度切り替え**

- 年度は入札日から算出します。R9.3.31はR8年度、R9.4.1はR9年度です。
- 起動時の作業年度は日本時間のカレンダーと同期します。1月から3月は前年の年度、4月から12月は現在の令和年を年度として使用します。
- 上部メニューの「作業年度」は一般ユーザーと管理者の両方がR8年度からR12年度まで切り替えられます。選択は再読込時に保存せず、カレンダー年度へ戻ります。
- 公告予定リストと公告リストには選択年度の公告だけを表示します。HTML・ZIP・公開HTML照合・PDF保存先も同じ年度へ切り替わります。
- SharePointでは、公告を削除しても元のPDFは削除しません。同じ品名・入札日で再登録する場合も、担当者がファイル名を変える必要はありません。PDFを保存するときだけ、対象DB・年度の保存先に候補名があるかを1件ずつ確認します。`例.pdf` が残っていれば `例_2.pdf`、それもあれば `例_3.pdf` とし、元のPDFは上書きしません。結果PDFは `例_kk_2.pdf` のように採番します。確定した名前はPDFリンクとZIP出力に使われます。PDFを選び直していない編集では元のリンクを維持します。
- フォルダーの全件取得は行いません。100個の候補が連続して使われている場合は、その場でエラーを表示して停止します。PDF本体の保存後にチェックイン確認だけが失敗した場合は、画面を閉じずに「診断」を確認してください。「再保存」は同じPDFのチェックインを再確認し、ファイルを増やしません。
- 入札日の年度と作業年度が一致しない場合は、公告、結果、PDFを保存せず警告します。別年度の作業は、先に上部メニューを対象年度へ切り替えてから行います。
- 未保存の入力または選択PDFがある間は年度を切り替えません。
- 公開HTML名は作業年度とDB別の種別に連動します。例：公告 `R8kokoku.html`／`R9kokoku.html`、工事 `R8koukoku_kouji.html`／`R9koukoku_kouji.html`、オープンカウンター `R8open.html`、公募 `R8koubo.html`。ZIP内の4種類のHTML見出し・ブラウザタイトルも年度と種別に合わせます。
- 結果は登録日にかかわらずコピー元公告の年度へ保存・掲載します。PDF保存先と掲載終了PDFも元公告年度のフォルダーを使用します。
- HTML取込は入札日から対象年度を確認します。SharePointモードは選択中の区分の公告・リンクを全件削除してから登録します（全年度・予定一覧・アプリで追加した公告も対象）。別区分・PDF・設定は削除せず、基準日はHTMLに合わせて更新します。CSVモードは対象年度だけを置き換えます。リンク先PDFの存在確認は行いません。

**接続設定**

`config/config.txt` の `DATA_MODE=SHAREPOINT` と `WEB_ROOT` に接続先サイトを指定します。`SHAREPOINT_SITE_URL` は現コードでは使用しません。DB別の `DB_..._ANNOUNCEMENT_LIST`・`LINK_LIST`・`SETTINGS_LIST` が優先されます。PDF保存先の `DB_..._PDF_LIBRARY` は実環境の既存フォルダーに合わせてください（例：`/sites/finance/nafin/R8/be`）。公開サイトの `PUBLIC_SITE_URL` とは別の設定です。接続はSharePointにログインしたブラウザーのセッションとXMLHttpRequestによるREST APIを使用します。

設定内の公開HTML名、`ENDED_PDF_URL`、`PDF_LIBRARY` に含まれる `R8` は年度パスのテンプレートとして扱われます。上部メニューでR9年度へ切り替えると、実際の出力名とPDF保存先ではR9へ置き換わります。

### 4.2.2 実環境での手動試験（未実施）

権限と以下の動作は実環境で試験します。試験結果には実施日・ブラウザーのバージョン・対象DB・期待結果・実際の結果を記録し、不一致は要修正として残してください。

| 試験項目 | 確認内容 |
|---|---|
| リスト・型・保存 | 4種類すべてで追加・修正・削除し、再読込後の公告、リンク、基準日、公開状態を照合する。追加列の欠落・型エラーも確認する |
| 投稿者権限 | 通常の公告予定では、一般ユーザーは自分の投稿のみ修正・削除できることを確認する。SharePointリストからの直接操作でも制限されることを確認する |
| 結果作業 | 投稿者Aの公告の掲載終了後、結果作業が1件だけ表示され、一般ユーザーBが結果を登録し、別の一般ユーザーCが修正できることを確認する。保存済みの結果作業の削除と本リストへの登録は管理者だけが実行できることも確認する |
| 管理者権限 | CSV・SharePointともアプリのパスワードで管理者機能を有効化する。ユーザー取得失敗・パスワード不一致では有効化しない。SharePoint側の読み書き権限は別途必要。クライアント側のパスワードは操作切替用であり、データのアクセス制御にはSharePointの権限を使用する |
| 関連データの権限 | 公告だけでなくリンクリストとPDF保存先も確認する。リンク項目の作成者と公告の投稿者が異なる場合も試す |
| 保存途中の失敗 | テスト環境でPDF・リンク保存の失敗を発生させ、公告だけ残るか、警告表示、再保存による重複や孤立ファイルの有無を確認する |
| 同時更新 | 2ユーザーで同じデータを読み込んで更新し、古いETagによる更新・削除が拒否されることを確認する。ETagを取得できない場合も更新を止める |
| CSVと選択PDF | 未出力の変更・選択PDFを持った状態で再読込・一覧切替を試し、警告で中止できることを確認する。破棄して進めた場合はメモリ上の変更が失われる。CSV出力後の再取込も確認する |
| Edge 95・IE11 | 起動、一覧の幅、日付入力、PDF選択、CSV・HTML・ZIP出力、SharePoint接続を各実機で確認する |
| 公開までの一連の操作 | テストPDFを使って新規公告、本リスト登録、管理者による掲載終了・結果登録、ZIP作成・展開、掲載先でのリンクとPDF内容まで確認する |
| PDFアップロード | 右上の「診断」から「PDF保存診断」を実行し、対象DBの保存フォルダーへ接続できることを確認する。公告PDF・結果PDFを実際に保存し、成功記録を確認する。権限なし、存在しないフォルダー、容量超過でも原因別の診断が表示されることを確認する |

権限の詳細は [OWNERSHIP.md](OWNERSHIP.md) も参照してください。

### 4.2.3 操作者・操作日時と保存処理

公告・工事・オープンカウンター・公募の予定／公告リストで、投稿者・投稿日時は元の公告のままです。操作者・操作日時は新規登録、内容修正、PDF差し替え、追加・結果の登録、公告リストへの移動、差し戻し、掲載終了などの**業務操作**を保存した時に更新します。表示は日本時間、秒単位です。結果・追加の作業行を保存した時点では元公告は変更せず、本リストへの反映時に元公告の操作記録を更新します。

- 上下移動による並び順の保存、公開HTML照合、更新分／全データZIPに伴う状態更新では操作者・操作日時を変更しません。SharePoint標準の更新者・更新日時は管理操作でも変わるので、アプリの表示とは異なります。
- 既存の `operationdate`（1行テキスト）に `ISO日時|op1|ユーザーID|表示名` の形式で保存します。列追加は不要です。255文字を超える場合はIDで表示します。アプリの画面やCSVでは日時と操作者を分けて扱います。SharePointの標準列には書き込みません。
- 旧データは従来表示していた更新者・更新日時（日時がない場合は旧操作日時）を初回の管理操作時に保持します。改修前に上書きされた情報は復元しません。旧版で再保存すると記録が失われるため、プログラム一式を同時に更新して利用者全員が画面を再読み込みしてください。

ブラウザー互換性に関する通知：起動時に必要な機能を検査し、利用できない機能がある場合は画面上部の赤い「エラー通知」に対象の操作を表示します。プログラム読込失敗・未処理の実行時エラーも同じ通知欄に表示します。Edge 95・IE11という名前だけでは非対応にしません。日付入力・showPickerは代替操作があるため必須機能として扱いません。表示崩れやすべての互換性問題を自動検知するものではなく、実機試験は引き続き必要です。

右上の「診断」には「PDF保存診断」があります。CSVモードではPDFがメモリ上に保持されること、SharePointモードではDB別のPDF保存フォルダーへ接続できることを表示します。PDF選択時には拡張子、0 bytes、ブラウザーの読込機能、容量を記録します。実際の保存時には保存先・ファイル名・容量と成否を記録し、HTTP 401/403はログインまたは権限、404は保存先、409/412は競合、413は容量制限として案内します。フォルダー接続だけでは書き込み権限と容量上限を確定できないため、最終判定にはテストPDFの実保存が必要です。

- 既存公告は更新競合を確認し、PDF・リンク・不要リンク削除の完了後に公告本体と操作記録を保存します。新規公告はリンク登録に必要な親IDを先に取得し、最後に操作記録を確定します。「再保存」は失敗した処理から再開します。元公告への反映後に作業データ削除だけが失敗した場合は、反映済みと明示し、再保存で後処理のみを再開します。
- 公告移動はSharePoint IDを保持して `listkind` を保存します。並べ替えは各行の `sortorder` を保存し、再読込時にも順序を復元します。削除と基準日の保存も結果を確認します。
- SharePoint更新・削除は読込時のETagを使用します。競合時は上書きせず止めます。応答に次のETagがない場合は次回更新前に再読込が必要です。
- SharePointのHTML取込は最新データを取得し、削除件数を確認してからリンク・公告の順で全件削除し、新しい公告・リンクを登録します。処理状況ウィンドウは完了まで表示し、エラー時は停止状態と「続きから再実行」を表示します。通信応答待ちは完了件数が進みません。処理は一括トランザクションではありません。登録中にページを閉じると途中のデータが残るため、完了まで閉じず、失敗時は同じ画面で再実行してください。
- 新規公告を本リストへ移動した段階では「公開待ち」です。管理者が公告リストの「掲載終了」を押すと、状態を掲載終了、区分を空欄の青い表示、リンクを設定済みの共通掲載終了PDFへ切り替えます。同時に公告予定リストへ「結果作業」を表示し、本リストへの反映前はログイン中の全員が結果を登録・修正できます。結果PDFは通常公告の命名規則に `_kk` を付け、最後に保存したユーザーと日時を記録します。管理者の「本リストへ登録」は新規行を増やさず元公告を上書きします。ZIP作成とダウンロード開始が成功した後に対象公告を公開済みにし、SharePointへ保存します。保存失敗時は未保存警告と再保存ボタンを表示します。HTML単体出力・プレビューでは公開済みにしません。公開HTML照合は公開後の一致確認です。
- 結果作業の仮行は掲載終了データから画面上で作成します。結果保存時にSharePointまたはCSVへ実データを追加するため、仮行自体はCSVへ出力しません。`workflowkey` の一意制約で同じ元公告への同時登録を防止します。
- ZIPのPDFバイナリ破損を修正し、ファイル読込失敗時には成功扱いにしません。
- 未保存の編集や選択PDFがある場合は、ページ離脱・DB／モード切替時に警告します。CSVとPDFをブラウザーへ永続保存する機能はありません。ブラウザーの強制終了からの復元はできません。

複数リスト・PDFの保存は単一トランザクションではありません。通信切断でサーバー処理の成否が不明になった場合は、再試行の前に実リストを確認してください。特に新規登録の応答を受け取れなかった場合は重複登録の確認が必要です。実際のダウンロード保存完了はブラウザーから取得できないため、ZIPは保存先でも確認してください。

### 4.3 拡張・カスタマイズ ポイント

**HTML テンプレート変更**
- `js/html-export.js` の `HtmlExport.create()` 内のHTML文字列を編集
- 例：カラースキーム、注意事項フォーマット

**駐屯地リスト追加/削除**
- 登録画面の選択肢は `index.html`、保存時の許可リストは `js/app.js`、PDF名用コードは `js/filename-generator.js`、公開ページの検索候補は共通テンプレート `config/koukoku.html` で管理します。
- 札幌地本（`sac`）、旭川地本（`asc`）、帯広地本（`obc`）、函館地本（`hex`）は、同じ地名の駐屯地とは別の選択肢です。公告予定リスト・公告リストの絞り込みには、対象年度の登録データにある名称が表示されます。

**新規フィールド追加**
- `index.html` でフォーム要素追加
- `js/app.js` でイベントハンドラ追加
- CSVスキーマ変更

**SharePoint 統合強化**
- `js/sp.js` で認証処理を追加実装
- メタデータ列、バージョン管理、通知機能など

## 5. ライセンス・著作権

Copyright © 2026 Defense Agency of Japan

## 6. 最終更新

2026年8月29日

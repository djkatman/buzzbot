# X BuzzBot - Chrome拡張機能 Phase 1

- X API不使用 · サーバーコスト$0

---

## ファイル構成

```
buzzbot/
├── manifest.json          # 拡張機能の定義
├── content/
│   ├── content.js         # ★ DOMスキャン・BuzzScore算出
│   └── content.css        # 注入スタイル（Phase 1は空）
├── background/
│   └── worker.js          # ★ Service Worker・ストレージ管理
├── sidepanel/
│   ├── index.html         # サイドパネルHTML
│   ├── sidepanel.css      # サイドパネルスタイル
│   └── sidepanel.js       # ★ UI制御・AI生成・投稿操作
├── options/
│   └── options.html       # 設定画面（APIキー入力）
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

---

## インストール手順

1. Chrome で `chrome://extensions` を開く
2. 右上の「デベロッパーモード」をONにする
3. 「パッケージ化されていない拡張機能を読み込む」をクリック
4. この `buzzbot` フォルダを選択する
5. X BuzzBot がインストールされる

---

## 初期設定

1. 拡張機能アイコンを右クリック →「オプション」を開く
2. APIキーを入力する
   - OpenAI: https://platform.openai.com/api-keys で取得（推奨）
   - Claude: https://console.anthropic.com で取得
3. 「保存する」をクリック

---

## 使い方

1. X.com を開いてログインする
2. 拡張機能アイコンをクリック → サイドパネルが開く
3. タイムラインをスクロールすると自動でバズ投稿を検出
4. バズ一覧の「✨ AI生成」ボタンを押す
5. 3パターンの投稿案が生成される
6. 「今すぐ投稿」または「📅 予約」を選ぶ

---

## Phase 1 実装済み機能

- [x] DOMスキャン（いいね/RT/返信/閲覧数の取得）
- [x] BuzzScore算出ロジック
- [x] MutationObserver による自動スキャン
- [x] Chrome Storage へのデータ保存
- [x] サイドパネルUI（3タブ）
- [x] OpenAI / Claude API 連携
- [x] AI投稿生成（3パターン）
- [x] レート制御（15分間隔・1日30投稿）
- [x] 設定画面（APIキー・各種パラメータ）

## Phase 2 予定（次回実装）

- [ ] 成長率（GrowthRate）算出
- [ ] トレンドクラスタリング
- [ ] 類似度チェック（Cosine Similarity）

## Phase 3 予定

- [ ] Chrome Alarms によるスケジュール自動投稿
- [ ] DOM投稿操作の安定化
- [ ] 投稿ログダッシュボード

---

## トラブルシューティング

**バズ投稿が検出されない**
→ X.comを開いてタイムラインをスクロールしてください
→ 「今すぐスキャン」ボタンを押してください

**AI生成でエラーが出る**
→ 設定画面でAPIキーを確認してください
→ OpenAI の場合、残高があるか確認してください（$5〜$10程度で数ヶ月使えます）

**投稿ボタンが動かない**
→ X.comのタブがアクティブになっているか確認してください
→ Xにログインしているか確認してください

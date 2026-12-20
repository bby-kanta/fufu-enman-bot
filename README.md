# 夫婦円満Bot

夫婦の月次ミーティングを支援するための、プライバシー優先のAI連携システムです。

まず全体像を理解したい場合は、GitHub Pagesの **[アーキテクチャやさしい解説](https://bby-kanta.github.io/fufu-enman-bot/)** を参照してください。

現在このリポジトリには、**Muse Custom Connector用API + 承認済み議題の共有領域 + Dify夫婦共有Bot連携 + TODO永続化 + LINE通知基盤** を実装しています。

## 現在の実装状態

実装済み:

- Muse専用の最小操作
  - `GET /v1/whoami`
  - `POST /v1/share-topics`（pending下書き作成。共有はされない）
  - `GET /v1/share-topics`（本人の議題だけ）
  - `POST /v1/share-topics/:id/revoke`（本人の取消しだけ）
- 本人専用Bearerトークン認証
  - リクエスト本文の `user_id` は使わず、トークンから本人を特定
  - トークンはD1にハッシュ化して保存
- 二段階承認
  - Museはpending下書きしか作れない
  - 本人がブラウザ確認ページで明示承認した時だけ `approved`
  - `privacy_confirmation` のような自己申告フラグは受け付けない
- 夫婦共有Bot用の分離された読み取りAPI
  - `GET /v1/central/shared-topics`
  - 夫婦共有Bot用トークンでのみアクセス可能
  - `approved` かつ未取消しの議題だけ返す
- D1永続化、冪等キー、本文ハッシュ、取消し、監査ログ
- Cloudflare Workers/Vitestによる19件の統合テスト
- Dify夫婦共有BotアプリのDSL管理・import/publish自動化
- Workers経由でDifyへ承認済み議題だけを渡す中央API
- 合意事項/TODOのD1永続化、個人Muse向けTODO確認・完了API
- 個人Muse向け週次TODOリマインドの正本プロンプト
- LINE夫婦グループ通知基盤（webhook署名検証、グループ検出、明示的active化、テスト投稿）
- LINEグループ内の `/agenda` コマンドによるアジェンダ生成・投稿

未実装:

- LINE上での自由入力・双方向会話
- Google Calendar連携（Phase 5）
- 月次自動化（Phase 6）

## 最重要のプライバシー不変条件

1. 妻のMuseは妻のトークンだけを使う
2. 夫のMuseは夫のトークンだけを使う
3. 個人Botの会話履歴はWorkers/D1/Dify/LINEへ送らない
4. Museから送信されるのは最小化した議題本文だけ
5. `POST /v1/share-topics` は共有ではなくpending下書き作成
6. 夫婦共有Botが読めるのはブラウザ確認ページで承認された議題だけ
7. 夫婦共有Bot・LINEグループから個人Botの相談内容は参照できない
8. 生理周期などの特別な個人情報は共有領域に保存しない

## ローカル開発

```bash
cd cloudflare
npm install
cp .dev.vars.example .dev.vars
npm run dev

# 別ターミナルで（リポジトリ内ならどこでも可）:
fufu seed-local
```

ローカルトークン（`fufu seed-local` の出力にも表示されます）:

- 妻: `feb_dev_wife_token`
- 夫: `feb_dev_husband_token`
- 夫婦共有Bot: `.dev.vars` の `CENTRAL_API_KEY`

例:

```bash
curl http://localhost:8787/v1/whoami \
  -H "Authorization: Bearer feb_dev_wife_token"

curl http://localhost:8787/v1/share-topics \
  -X POST \
  -H "Authorization: Bearer feb_dev_wife_token" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: local-test-001" \
  -d '{
    "title":"家事分担について",
    "situation":"最近、家事の負担に偏りを感じている",
    "feelings_or_impact":"自分ばかり負担しているように感じて疲れている",
    "request":"家事の分担について改めて相談したい",
    "desired_outcome":"双方が納得できる家事分担を決めたい"
  }'
```

返ってきた `approval_url` をブラウザで開き、チェックボックスを入れて承認すると夫婦共有領域に登録されます。

夫婦共有Botとして読む例:

```bash
curl http://localhost:8787/v1/central/shared-topics \
  -H "Authorization: Bearer dev-central-key-change-me"
```

## Cloudflare bootstrap / 検証

Cloudflare側の初期構築と再検証はWrangler中心IaCとして自動化しています。

```bash
npx wrangler login
fufu cloudflare bootstrap
```

`fufu cloudflare bootstrap` は、D1確認/作成、リモートマイグレーション、secret確認、デプロイ、公開API smoke testまで冪等に実行します。source of truthの境界は `docs/infrastructure.md` を参照してください。

日常の検証:

```bash
cd cloudflare
npm run typecheck
npm test
npm audit
fufu smoke   # リポジトリ内のどこからでも実行可
```

現時点では `npm audit` は0件です。依存は`ws`の脆弱性回避のため `overrides.ws = 8.23.1` を設定しています。

## ディレクトリ

```text
cloudflare/           Cloudflare Workers API（TypeScript）、D1マイグレーション、wrangler設定
  src/                Workers API本体
  migrations/         D1マイグレーション
  test/               Workersランタイム統合テスト
local/                Mac側のGoコード（ops CLI `fufu` + 常駐puller `fufu-puller`）
dify/                 Dify DSLテンプレート
prompts/              Muse/Dify用プロンプト
docs/                 設計・セットアップ・運用手順
```

`npm` 系コマンドは `cloudflare/` で実行します。運用操作はGo製CLIの `fufu` を使います（`cd local && go build -o ~/.local/bin/fufu ./cmd/fufu` でインストール）。

## 次にやること

1. 妻Muse専用サブエージェントを作成し、connector登録と実機PoCを行う
2. 夫Museのconnectorを新しいOpenAPIへ更新し、週次TODO確認を有効化する
3. LINE Messaging APIチャネルを作成し、夫婦グループ通知を有効化する
4. 必要ならLINEコマンドによるアジェンダ生成など、双方向連携へ拡張する

詳細は `docs/infrastructure.md`、`docs/setup-cloudflare.md`、`docs/muse-setup.md`、`docs/dify.md`、`docs/action-items.md`、`docs/line.md` を参照してください。

# Dify夫婦共有BotのIaC

Dify夫婦共有Botは、Difyコンソールの手編集ではなく、**Git管理したDSLをsource of truth**にして管理します。

## source of truth

| 対象 | source of truth | 備考 |
|---|---|---|
| Difyアプリ構造 | `dify/shared-couple-agent.template.yml` | advanced-chatのDSLテンプレート |
| 夫婦共有Botの人格・禁止事項 | `prompts/shared-couple-agent.md` | build時にDSLへ埋め込む |
| 生成済みDSL | `dist/dify/shared-couple-agent.yml` | 生成物。Gitには入れない |
| 作成・import・publish | `scripts/bootstrap-dify.mjs` | difyctlを使った冪等なbootstrap |

## 前提

```bash
# difyctl 1.21.0以降
difyctl login --cloud
```

`difyctl`が`~/.local/bin/difyctl`以外にある場合は、`DIFYCTL_PATH`で指定します。複数workspaceがある場合は`DIFY_WORKSPACE_ID`を指定します。指定がなければdefault workspaceを使います。

## 実行

```bash
npm run bootstrap:dify
```

bootstrapが行うこと:

1. `prompts/shared-couple-agent.md`を`dify/shared-couple-agent.template.yml`へ埋め込み、`dist/dify/shared-couple-agent.yml`を生成
2. ログイン中アカウントのdefault workspaceを確認
3. `夫婦共有Bot`というadvanced-chatアプリを検索。なければ作成
4. 現在のdraftをexportし、`draft_hash`を取得
5. `difyctl check console_app dsl`でDSL検証
6. DSLをdraftへimport
7. DSLのSHA-256から`dsl-xxxxxxxx`というversion名を作り、同じversionが最新publish済みならpublishをスキップ
8. 未publishまたは差分がある場合だけpublish
9. Service APIを有効化
10. Webappは既定で無効化

2回目以降も同じDSLなら新しいversionを作らず、publishはスキップされます。draftへのimportは、コンソール手編集があった場合でもGit側へ戻すために毎回行います。

## 現在のDify設計

- mode: `advanced-chat`
- model: `gpt-5.4-mini` / provider `langgenius/openai/openai`
- memory: 有効
- memory window: 有効、20件
- 入力変数:
  - `task`: `agenda` / `facilitate` / `summarize_agreements`
  - `month`: `YYYY-MM`
  - `topics_json`: 承認済み共有議題のJSON配列
- webapp: 既定では無効

memoryは同じconversation内だけの文脈です。月次ミーティングごとに新しいconversationを使い、翌月へ持ち越さない運用にします。`window.enabled = false`はmemory無効ではないため、window制限を明示しています。

Difyの会話継続時も、現行のchatflowでは`task`・`month`・`topics_json`を毎回送る必要があります。そのためWorkers側は毎回これらを組み立ててDifyへ渡します。

## Webappを使いたい場合

既定では、公開Webappは無効です。DifyのWebapp URLを一時的に使いたい場合だけ、環境変数で有効化できます。

```bash
DIFY_WEBAPP_ENABLED=true npm run bootstrap:dify
```

通常は無効のままにし、将来のLINE/専用UI経由に寄せます。

## Service API keyだけ手動

Dify Cloud server 1.20時点では、difyctlの公開カタログにService API keyの作成・削除・ローテーション操作がありません。そのため、次だけDifyコンソールで1回行います。

1. 夫婦共有Botアプリを開く
2. APIアクセス/Service APIキー画面でキーを作成
3. キーをコピー
4. Workers secret `DIFY_API_KEY`へ登録

キーはGitにもチャットにも貼りません。Workersへの登録は`npx wrangler secret put DIFY_API_KEY`で行います。`wrangler.jsonc`では`DIFY_API_KEY`をrequired secretとして宣言しているため、登録後に`npm run bootstrap`で存在確認できます。

将来difyctlがAPI key管理に対応したら、`scripts/bootstrap-dify.mjs`へ追加します。

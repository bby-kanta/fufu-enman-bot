# Dify夫婦共有BotのIaC

Dify夫婦共有Botは、Difyコンソールの手編集ではなく、**Git管理したDSLをsource of truth**にして管理します。

## source of truth

| 対象 | source of truth | 備考 |
|---|---|---|
| Difyアプリ構造 | `dify/shared-couple-agent.template.yml` | advanced-chatのDSLテンプレート |
| 夫婦共有Botの人格・禁止事項 | `prompts/shared-couple-agent.md` | build時にDSLへ埋め込む |
| 生成済みDSL | `dist/dify/shared-couple-agent.yml` | 生成物。Gitには入れない |
| 作成・import・publish | `fufu dify bootstrap` | difyctlを使った冪等なbootstrap |

## 前提

```bash
# difyctl 1.21.0以降
difyctl login --cloud
```

`difyctl`が`~/.local/bin/difyctl`以外にある場合は、`DIFYCTL_PATH`で指定します。複数workspaceがある場合は`DIFY_WORKSPACE_ID`を指定します。指定がなければdefault workspaceを使います。

## 実行

```bash
fufu dify bootstrap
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
- model: `gpt-5-mini` / provider `langgenius/openai/openai`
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
DIFY_WEBAPP_ENABLED=true fufu dify bootstrap
```

通常は無効のままにし、将来のLINE/専用UI経由に寄せます。

## Service API keyだけ手動

Dify Cloud server 1.20時点では、difyctlの公開カタログにService API keyの作成・削除・ローテーション操作がありません。そのため、次だけDifyコンソールで1回行います。

1. 夫婦共有Botアプリを開く
2. APIアクセス/Service APIキー画面でキーを作成
3. キーをコピー
4. Workers secret `DIFY_API_KEY`へ登録

キーはGitにもチャットにも貼りません。Workersへの登録は`npx wrangler secret put DIFY_API_KEY`で行います。`wrangler.jsonc`では`DIFY_API_KEY`をrequired secretとして宣言しているため、登録後に`fufu cloudflare bootstrap`で存在確認できます。

将来difyctlがAPI key管理に対応したら、`fufu dify bootstrap`（`local/internal/cli/dify_bootstrap.go`）へ追加します。

## セルフホスト構成（現在の本番）

2026-12時点の本番はDify Cloudではなく、Mac上のセルフホスト構成です。

```text
Cloudflare Workers
  ↓ https://usermacbook-air.tail3840d9.ts.net/v1 （Tailscale Funnel、/v1のみ公開）
このMacの nginx (Docker) :8080
  ↓
Dify CE 1.20 (Docker Compose、/Users/user/dify/docker)
  ↓ host.docker.internal:11434
Ollama (brew services、0.0.0.0:11434で待受け)
  モデル: swallow-qwen3:8b (fuukeidaisuki/qwen3-swallow-v0.2:8b-rl のタグ)
```

### 構成要素の管理場所

| 対象 | 場所 | 備考 |
|---|---|---|
| Dify CE | `/Users/user/dify/docker` で `docker compose up -d` | `restart: always` 付き |
| Dify管理アカウント | メール `admin@fufu-enman.local`、パスワードはキーチェーン `fufu-enman-dify-local-admin` | ローカル専用 |
| Ollama | `~/Library/LaunchAgents/sh.brew.ollama.plist` | `OLLAMA_HOST=0.0.0.0:11434` を追加済み。編集後は `brew services restart` ではなく `launchctl bootout` + `bootstrap` で反映（brewがplistを再生成するため） |
| Tailscale Funnel | `tailscale funnel --bg --set-path /v1 http://localhost:8080/v1` | `/v1` 以外は公開しない。管理画面はインターネットから到達不可 |
| スリープ防止 | `~/Library/LaunchAgents/local.fufu-keep-awake.plist`（`caffeinate -s`） | AC電源接続時のみスリープ防止 |
| Docker Desktop自動起動 | settings-store.json の `AutoStart: true` | ログイン時に起動 |

### セルフホスト側のDSLビルド

```bash
fufu dify build-dsl \
  --provider langgenius/ollama/ollama \
  --model swallow-qwen3:8b \
  --out dist/dify/shared-couple-agent.selfhost.yml
```

セルフホストDifyへのimportはdifyctlを`http://localhost:8080`へログインし直して行います。

```bash
difyctl login --server http://localhost:8080 --insecure
# ブラウザで /device を開きコードを承認（要コンソールログイン）
```

### 品質上の注意

- 8Bモデルの生成には1件あたり2〜4分かかる。Workers側のfetch timeoutは300秒に引き上げ済み
- qwen3系はthinkingを有効にしたまま使う。無効化すると速くならない上に創作防止ルールの遵守が悪化することを確認済み
- thinkタグはWorkers側の`stripThinkTags`で除去する
- 創作防止ルール（「出力の根拠」節）はクラウド・セルフホスト両方に効く。変更したら両方へpublishすること

### クラウドへの切り戻し

1. `wrangler.jsonc`の`DIFY_API_BASE_URL`を`https://api.dify.ai/v1`へ戻す
2. Dify CloudでAPI keyを再作成し`npx wrangler secret put DIFY_API_KEY`で更新（セルフホスト用キーで上書き済みのため）
3. `cd cloudflare && npm run deploy`

### ジョブキューとpull worker

`/agenda`は同期実行ではなく、D1の`dify_jobs`テーブルにenqueueされます。Mac上のpull worker（Go製、`local/cmd/pull-worker`）が30秒ごとに中央APIをポーリングし、pending jobをclaimしてローカルDifyで実行、結果を中央APIへ返します。LINEへの投稿はWorkers側で行います。

- Macがスリープ中でもjobは失われず、起きたときに処理される
- pull型なのでTailscale Funnelでの公開は不要になった（後述のとおり段階的に縮小可能）
- claimから15分経っても完了しないjobは再claimされる。失敗は3回までリトライし、超えたらfailedになってLINEへ失敗通知が出る
- 設定は`~/.config/fufu-enman/puller.env`（chmod 600）。バイナリは`~/.local/bin/fufu-puller`
- 起動は`~/Library/LaunchAgents/local.fufu-puller.plist`

ビルドと再インストール:

```bash
cd local && go build -o ~/.local/bin/fufu-puller ./cmd/pull-worker
launchctl kickstart -k gui/$(id -u)/local.fufu-puller
```

### 運用上の制約

- Macが再起動するとログイン画面で止まる。ログインしないとDocker・Ollama・Tailscaleが上がらないので、再起動後は1回ログインが必要
- macOSのアップデート自動再起動は無効化推奨
- 蓋を閉じた運用はAC電源接続が前提（`caffeinate -s`はAC時だけ有効）

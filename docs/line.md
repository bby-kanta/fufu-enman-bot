# LINE連携（夫婦グループ通知）

現時点のLINE連携は **夫婦グループへの通知 + 限定コマンド** です。active化された夫婦グループで `/agenda` を送ると、承認済み議題からアジェンダを生成してLINEへ投稿できます。LINE上での自由入力・双方向会話はまだありません。

## 1. できること

次のcentral APIが成功したとき、有効化された夫婦グループへLINE投稿します。

- `POST /v1/central/dify/chat`
  - Difyが返したアジェンダ/ファシリテーション/まとめ本文を投稿
- `POST /v1/central/meetings/summarize`
  - 保存されたTODO件数、保留件数、TODO概要を投稿

また、active化された夫婦グループで次を送るとアジェンダ生成を開始します。

```text
/agenda
```

コマンドは非同期で実行されます。LINE webhookへはすぐ200を返し、Difyでの生成が終わったら同じグループへpush投稿します。重複webhook deliveryを避けるため、LINE webhook event IDだけを記録します。メッセージ本文は保存しません。

`/agenda` に追加の文章を付けても、現時点ではコマンドとして扱いません。追加指示付きで生成したい場合は、これまでどおり `meeting:admin` を使ってください。

LINE未設定やグループ未有効化でもこれらのAPI自体は失敗しません。レスポンスの `line_notification` に `sent:false` と理由が入ります。

## 2. 料金

LINE Messaging APIのpush送信はメッセージ通数にカウントされます。日本のコミュニケーションプランは月額0円で月200通までですが、グループ送信は送信対象人数でカウントされます。妻・夫の2人だけのグループなら、1回の投稿でおおよそ2通です。

replyではなくpushなので、月次アジェンダ数件なら無料枠に収まる想定です。ただしLINE側の料金体系は変更される可能性があるため、運用前に公式の最新情報を確認してください。

## 3. 初回セットアップ

### 3.1 LINE Developersでチャネルを作る

1. LINE DevelopersコンソールでProviderを作成または選択
2. Messaging APIチャネルを作成
3. チャネルシークレットを確認
4. 長期チャネルアクセストークンを発行
5. LINE Official Account Manager側で、必要に応じて挨拶メッセージと自動応答を無効化
6. Messaging API設定で `Allow bot to join group chats`（Botのグループ参加許可）を有効化

チャネルシークレットとアクセストークンはGitにもチャットにも貼らないでください。

### 3.2 Workers secretへ登録

値は対話プロンプトにだけ入力します。コマンドライン引数には書かないでください。

```bash
npx wrangler secret put LINE_CHANNEL_SECRET
npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN
```

ローカル開発で使う場合だけ `.dev.vars` に入れます。`.dev.vars` はGit管理対象外です。

### 3.3 デプロイとマイグレーション

```bash
npm run typecheck
npm test
npm run bootstrap
```

`0003_line_targets.sql` により、LINEグループ検出用の `line_targets` テーブルが追加されます。

### 3.4 Webhook URLを設定

LINE DevelopersのMessaging APIチャネルで、Webhook URLに次を設定します。

```text
https://fufu-enman-api.kan-kan19980928.workers.dev/line/webhook
```

「Webhookの利用」を有効化し、必要ならLINE DevelopersのVerify/検証ボタンで疎通確認します。

このWebhookはLINE署名 `x-line-signature` をHMAC-SHA256で検証します。署名が不正なら401を返します。現時点ではメッセージへ返信せず、グループIDの検出だけを行います。

### 3.5 夫婦グループへBotを追加

1. 妻・夫だけのLINEグループを作る
2. 作成したLINE公式アカウント/Botをグループへ追加する
3. グループで任意のメッセージを1件送る

Botが参加したイベントまたはグループ内メッセージがWebhookへ届くと、Workersがグループを `line_targets` に登録します。この時点ではまだ **activeではありません**。誤ったグループへ機密情報を送らないため、自動有効化はしません。

### 3.6 対象グループを有効化

```bash
npm run line:admin -- list
```

グループが1件だけなら、そのまま有効化できます。

```bash
npm run line:admin -- activate
```

複数ある場合はlistの内部IDを指定します。

```bash
npm run line:admin -- activate --id linetarget_...
```

テスト投稿:

```bash
npm run line:admin -- test
```

無効化:

```bash
npm run line:admin -- deactivate --id linetarget_...
```

`line-admin.mjs` は `.dev.vars` または環境変数の `CENTRAL_API_KEY` を使います。central keyやLINE secretは表示しません。target IDも先頭/末尾だけのマスク表示にします。

## 4. 日常の使い方

### LINEグループから実行

active化済みの夫婦グループで次を送ります。

```text
/agenda
```

数秒〜数十秒後に、Difyが生成した今月のアジェンダが同じグループへ投稿されます。対象月は実行時点の日本時間の月です。コマンドは1グループあたり5分間に3件までです。

### Macから実行

対象月や追加指示を変えたい場合は、これまでどおりcentral API経由で実行できます。基本形:

```bash
npm run meeting:admin -- agenda
```

対象月や追加指示を変える場合:

```bash
npm run meeting:admin -- agenda --month 2026-05 --query "今月の議題を優先度順に整理してください"
```

返ってきた `conversation_id` を使って会話を継続できます。現時点ではLINEから返信するのではなく、運営者側でcentral APIを叩く形です。

```bash
npm run meeting:admin -- chat --task facilitate --conversation-id <conversation_id> --query "夫婦で話し合ったので、次の論点を整理してください"
```

合意事項/TODOへ保存し、LINEへまとめを投稿するには:

```bash
npm run meeting:admin -- summarize --conversation-id <conversation_id>
```

`meeting:admin` も `.dev.vars` または環境変数の `CENTRAL_API_KEY` を使います。central keyは表示しません。

## 5. 通知内容とプライバシー

LINEグループへ送られるもの:

- Dify夫婦共有Botの回答本文
- 対象月
- 承認済み議題件数
- ミーティング要約で保存されたTODO件数と概要
- 保留件数

送られないもの:

- 個人Museの相談履歴
- LINEグループ内のメッセージ本文（Workersは `/agenda` かどうかの判定だけをメモリ上で行い、本文は保存しません）

Botがグループから退出したイベントを受け取った場合、そのグループは自動的にinactiveになります。
- pending/cancelled/withdrawn議題
- Dify API key
- LINE secret/access token
- central API key
- 個人connector token

ただし、LINEへ投稿された内容はLINEおよびグループ参加者から見えます。夫婦2人だけの専用グループに限定し、仕事用・家族用・テスト用グループをactiveにしないでください。

## 6. トラブルシューティング

### `npm run line:admin -- list` で何も出ない

- Webhook URLが `/line/webhook` になっているか
- LINE DevelopersでWebhook利用が有効か
- `LINE_CHANNEL_SECRET` が正しいか
- Botがグループに参加しているか
- グループでメッセージを送ったか

### `/agenda` を送っても投稿されない

- 対象グループが `npm run line:admin -- list` で `[active]` になっているか
- コマンドが余計な文章なしの `/agenda` になっているか
- 5分間に3件を超えて送っていないか
- Workers logsや監査ログに `line_agenda_command_failed` がないか
- `DIFY_API_KEY` と `LINE_CHANNEL_ACCESS_TOKEN` がWorkers secretへ登録されているか

### central APIレスポンスが `line_not_configured`

`LINE_CHANNEL_ACCESS_TOKEN` がWorkers secretへ登録されていません。登録後にdeployし直してください。

### central APIレスポンスが `no_active_line_group`

グループは検出済みでもactive化されていません。

```bash
npm run line:admin -- list
npm run line:admin -- activate --id linetarget_...
```

### LINE API 401/403

チャネルアクセストークンが無効または失効している可能性があります。LINE Developersで再発行し、Workers secretを更新してください。

### LINE投稿は失敗したがcentral API自体は成功している

通知は副次的な処理なので、central API自体は成功したままです。`line_notification.reason` と監査ログの `line_notification_failed` を確認してください。

# 夫専用Personal Muse セットアップ/更新指示

この文書は、Museへ渡すためのセットアップ指示です。この文書を読んだMuseは、夫専用Personal Museの新規作成または既存更新を行ってください。

## 目的

夫専用のPersonal Agentを作成または更新し、次の3点を実現してください。

1. GitHub上の正本プロンプトに従った夫専用Museにする
2. Fufu Enman Husband Connectorを最新のOpenAPIへ更新する
3. 週次TODO確認タスクと週次プロンプト差分確認タスクを設定する

## 正本プロンプト

次のURLを読み込み、夫専用Personal Agentのシステムプロンプト/カスタム指示として使ってください。

https://raw.githubusercontent.com/bby-kanta/fufu-enman-bot/main/prompts/husband-muse.md

- 内容を改変・要約しないでください
- Museの仕様上そのまま保存できない場合は、変更が必要な箇所を一覧化して本人に確認してください
- 既存の夫専用Museがある場合は、古い指示を残したまま二重化せず、正本へ更新してください
- 夫専用Museがない場合は新規作成してください
- Shared Agents/custom agent作成機能が使えない場合は、夫専用のside chatまたは保存済み指示として再現してください

## Custom Connector

次のconnectorを新規作成または更新してください。

- connector名: Fufu Enman Husband Connector
- agent-facing instructions: https://fufu-enman-api.kan-kan19980928.workers.dev/llms.txt
- OpenAPI: https://fufu-enman-api.kan-kan19980928.workers.dev/openapi.json
- 認証: HTTP Bearer authentication

利用可能にする操作は次だけにしてください。

- whoami
- createShareTopic
- listMyTopics
- revokeMyTopic
- listMyActionItems
- completeMyActionItem

制約:

- 汎用curlや任意URLへ送信できるHTTP capabilityは作らないでください
- tokenはSecure Credentials Storeの入力画面だけで受け取ってください
- tokenをチャット本文へ貼らないでください
- tokenを表示・復唱・ログ出力しないでください
- 既存connectorにcredentialが残っている場合は、それを保持したまま更新してください
- credentialを再入力する必要がある場合だけ、本人にSecure Credentials Store経由で入力を求めてください
- createShareTopicは共有ではなくpending下書き作成です
- approval_urlへはアクセスせず、承認操作を代行しないでください

## 定期タスク

Museの定期タスク機能が使える場合は、次の2つを設定してください。既に同じ目的のタスクがある場合は、複製せず更新してください。

### 1. 正本プロンプト差分確認

毎週日曜 09:00 JST:

- 正本プロンプトURLを読み込む
- 現在のサブエージェント指示と差分を確認する
- 差分がない場合は何もしない
- 差分がある場合は無断で上書きせず、変更内容の要約と適用可否を本人に確認する
- 本人が承認した場合だけ更新する
- 自動更新できない場合は、差分と手動適用手順を報告する

### 2. 週次TODO確認

毎週日曜 09:10 JST:

- listMyActionItemsをstatus=open、scope=mineで呼ぶ
- 夫担当または夫婦双方担当の未完了TODOだけを確認する
- 督促ではなく、期限・内容・次の小さな一歩を優しく整理して報告する
- 未完了がない場合は、その旨だけを短く報告する
- 本人が明示的に「やった」「完了にして」と言った場合だけcompleteMyActionItemを使う
- 本人が明示的に求めない限りscope=allを使い、妻担当のTODOを確認しない

定期タスク機能が使えない場合は、無理に再現せず、その旨と代替運用を本人に報告してください。

## 初期確認

セットアップ/更新後、次を実行してください。

1. whoamiを呼び、roleがhusbandであることを確認する
2. listMyActionItemsをstatus=open、scope=mineで呼び、APIが使えることを確認する
3. 0件でもエラーでなければ成功とする
4. tokenや個人情報は表示しない

最後に、次の4項目だけを簡潔に報告してください。

- 夫専用Museを新規作成したか、既存を更新したか
- connectorが最新操作に対応したか
- 2つの定期タスクを設定できたか
- token再入力が必要かどうか

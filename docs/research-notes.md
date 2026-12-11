# 調査メモ（2026-12-11時点）

## Muse Custom Connector

確認した情報:

- Meta公式ヘルプは「コネクタ一覧にないサービスにはCustom Connectorを作成できる」と案内している
- MuseはサービスのAPI情報を取得し、認証情報をSecure Credentials Storeに保存できる
- MetaはCustom Connectorをレビューしないため利用は自己責任
- 公開の詳細プロトコル仕様は薄いが、REST API + OpenAPI + Bearer tokenで接続できる事例とテンプレートがある
- Custom Connector公開にはMetaへの登録不要だが、公式ディレクトリ掲載は別途レビュー

参考:

- https://www.meta.com/help/superintelligence/1687253048996149/
- https://platform.muse.ai/docs
- https://github.com/AstroxNetwork/muse-connector-template

重要な注意: 公開テンプレートや事例は公式の完全な仕様保証ではありません。そのため最初に `whoami` とpending作成だけで実機検証します。

## Dify Cloud

確認した情報:

- Sandboxは無料
- 200 message credits
- 1 workspace / 1 member / 5 apps
- 5,000 API Rate Limit/month
- APIキーはバックエンドだけで使う必要がある
- Dify CloudのAPI base URLは `https://api.dify.ai/v1`

参考:

- https://dify.ai/pricing/dify-cloud
- https://docs.dify.ai/en/api-reference/guides/get-started

無料枠はPoCには十分ですが、月次運用でメッセージクレジットが不足する場合は、Gemini等の自分のモデルAPIキーをDifyに設定するか、Difyの有料プランを検討します。

## Cloudflare Workers / D1

確認した情報（Free plan）:

- Workers: 100,000 requests/day
- D1: 5 million rows read/day
- D1: 100,000 rows written/day
- D1 storage: 5GB total
- D1 databases: 10
- D1最大DBサイズ: Freeは500MB

参考:

- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/d1/platform/pricing/
- https://developers.cloudflare.com/d1/platform/limits/

夫婦2人・月数件の議題なら無料枠で十分です。

## LINE Messaging API

確認した情報:

- 日本のコミュニケーションプランは月額0円
- 無料メッセージは月200通
- 応答メッセージはメッセージ通数にカウントされない
- グループトークに参加できる
- Webhook署名検証が必須

参考:

- https://developers.line.biz/ja/docs/messaging-api/pricing/
- https://developers.line.biz/ja/docs/messaging-api/overview/
- https://developers.line.biz/ja/docs/messaging-api/receiving-messages/

注意: 夫婦2人のグループへ1通送ると送信対象人数でカウントされます。通知は必要最小限にします。

## Google Calendar API

確認した情報:

- Standard Tierは無料
- Google Workspace APIの標準利用では日次上限がある
- 夫婦のカレンダー登録だけなら通常は十分

参考:

- https://developers.google.com/workspace/calendar/api/guides/quotas
- https://developers.google.com/workspace/guides/quota-usage-tiers

GCP側ではOAuth同意画面、Calendar API有効化、OAuth clientまたはservice accountの設計が必要です。共有カレンダーへ書き込む方式はPhase 5で確定します。

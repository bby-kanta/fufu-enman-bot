# 外部サービス登録メモ

## 今すぐ必要なもの

### 1. Cloudflare

用途: Workers API、D1、将来的なLINE Webhook

手順は `docs/setup-cloudflare.md` を参照。

### 2. 独自ドメイン（推奨）

用途: Muse Custom Connectorの固定ホスト

- PoCでは `workers.dev` でもよい
- 本番では `api.example.com` 推奨
- Connector登録後にホストを変えると再登録が必要になる可能性がある

## Phase 3で必要なもの

### Dify Cloud

用途: 夫婦共有Bot

登録時の注意:

1. Dify Cloudアカウント作成
2. Sandboxプランで開始
3. 夫婦共有Bot用アプリを1つ作成
4. アプリ内でAPIキーを発行
5. APIキーはMuseやLINEへ渡さず、Workers secret `DIFY_API_KEY` に保存
6. モデルはDifyの無料creditsで試し、不足したらGemini/OpenAI等のAPIキーをDifyに設定

夫婦共有Botプロンプトは `prompts/shared-couple-agent.md` を使用。

## Phase 4で必要なもの

### LINE Developers / LINE公式アカウント

用途: 夫婦共有Botとの会話、通知

手順概要:

1. LINE DevelopersコンソールでProvider作成
2. Messaging APIチャネル作成
3. チャネルシークレットとチャネルアクセストークンを発行
4. Workers secretへ保存
   - `LINE_CHANNEL_SECRET`
   - `LINE_CHANNEL_ACCESS_TOKEN`
5. Webhook URLはWorkersの `/line/webhook`
6. 現時点はpush通知のみ。日本のコミュニケーションプランでは月200通まで無料だが、グループ送信は送信対象人数でカウントされる
7. 詳細な有効化手順は `docs/line.md` を参照

注意: 個人Botの相談内容はLINEへ送らない。LINEは夫婦共有Bot専用。

## Phase 5で必要なもの

### Google Cloud / Google Calendar API

用途: 月次ミーティング予定管理

登録概要:

1. GCPプロジェクト作成
2. Google Calendar APIを有効化
3. OAuth同意画面を設定
4. OAuth clientを作成
5. 夫婦共有カレンダーまたは代表者カレンダーへのアクセス方法を決める

方式は2択。

| 方式 | 特徴 |
|---|---|
| OAuthでユーザー承認 | 本人のカレンダーへ安全にアクセスできるが初回同意が必要 |
| Service Account + カレンダー共有 | サーバー連携しやすいが共有設定が必要 |

プライバシー要件上、妻の生理周期はGoogle/夫婦共有Botへ送らず、候補日だけを扱います。

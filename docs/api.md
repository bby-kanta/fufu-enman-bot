# API仕様（Phase 2）

ベースURLはデプロイ先。例: `https://api.example.com`

OpenAPIは `/openapi.json`、Muse向けの自然言語仕様は `/llms.txt` で公開します。

## 1. 認証

### 個人Muse用

```http
Authorization: Bearer feb_...
```

- 妻・夫それぞれ別トークン
- トークンから本人を特定する
- リクエスト本文の `user_id` は使用しない

### 夫婦共有Bot用

```http
Authorization: Bearer <CENTRAL_API_KEY>
```

- Workers secretに保存
- 個人Museには渡さない

## 2. 個人Muse向けAPI

### `GET /v1/whoami`

トークン所有者を確認します。

応答例:

```json
{
  "role": "wife",
  "display_name": "妻",
  "operations": ["whoami", "createShareTopic", "listMyTopics", "revokeMyTopic"],
  "privacy": {
    "can_read_partner_topics": false,
    "central_bot_reads_only_approved_topics": true
  }
}
```

### `POST /v1/share-topics`

議題のpending下書きを作ります。**この時点では夫婦共有Botに共有されません。**

ヘッダー:

```http
Authorization: Bearer <個人トークン>
Content-Type: application/json
Idempotency-Key: <下書きごとのUUID>
```

リクエスト:

```json
{
  "title": "家事分担について",
  "situation": "最近、家事の負担に偏りを感じている",
  "feelings_or_impact": "自分ばかり負担しているように感じて疲れている",
  "request": "家事の分担について改めて相談したい",
  "desired_outcome": "双方が納得できる家事分担を決めたい"
}
```

制約:

| 項目 | 最大長 |
|---|---:|
| title | 80文字 |
| situation | 1200文字 |
| feelings_or_impact | 1200文字 |
| request | 1200文字 |
| desired_outcome | 1200文字 |

未知フィールドは拒否します。`privacy_confirmation` を送っても承認済みにはなりません。

201応答例:

```json
{
  "status": "pending_approval",
  "shared": false,
  "topic": {
    "id": "topic_...",
    "status": "pending"
  },
  "approval_url": "https://api.example.com/approve/approval_...",
  "instruction_for_muse": "Nothing has been shared yet..."
}
```

`approval_url` はセキュリティのため初回応答にだけ含めます。冪等リプレイでは再表示しません。

### `GET /v1/share-topics`

本人の議題だけを返します。相手の議題は返しません。

```json
{
  "topics": [
    {
      "id": "topic_...",
      "role": "wife",
      "status": "approved",
      "visible_to_central_bot": true
    }
  ]
}
```

### `POST /v1/share-topics/{id}/revoke`

本人の議題だけを取り消します。

- pending -> cancelled
- approved -> withdrawn
- withdrawnになると夫婦共有Botの一覧から即時消える
- 他人のIDを指定した場合は404

## 3. ブラウザ承認ページ

### `GET /approve/{approval_token}`

Museではなく本人がブラウザで開くページです。

表示内容:

- 議題本文
- 提案者role
- 対象月
- 共有前であることの注意
- 同意チェックボックス
- 承認/取消しボタン

### `POST /approve/{approval_token}`

フォーム送信でのみ状態遷移します。

承認に必要な条件:

- `action=approve`
- `confirm_share=yes`
- `content_hash` が一致
- statusがpending
- 承認期限内

取消し:

- `action=cancel`
- `content_hash` が一致

## 4. 夫婦共有Bot向けAPI

### `GET /v1/central/shared-topics`

夫婦共有Bot用トークンでのみ呼べます。`approved` かつ未取消しの議題だけを返します。

クエリ:

- `month=YYYY-MM`（任意）
- `limit=1..100`（任意、デフォルト50）

応答例:

```json
{
  "topics": [
    {
      "id": "topic_...",
      "proposer_role": "wife",
      "month_key": "2026-12",
      "title": "家事分担について",
      "situation": "...",
      "feelings_or_impact": "...",
      "request": "...",
      "desired_outcome": "...",
      "approved_at": "2026-12-11T10:00:00.000Z"
    }
  ],
  "privacy": {
    "approved_only": true,
    "includes_pending_topics": false,
    "includes_personal_bot_conversations": false
  }
}
```

返らないもの:

- pending/cancelled/withdrawn/expired議題
- 相談履歴
- 承認URL
- connector token
- 個人を直接特定するID（roleのみ返す）

## 5. エラー形式

RFC 9457風のJSONです。

```json
{
  "type": "about:blank",
  "title": "Unauthorized",
  "status": 401,
  "detail": "valid person-specific bearer token required"
}
```

## 6. データモデル

### users

- `id`
- `role` (`wife` / `husband`、unique)
- `display_name`

### connector_tokens

- `token_hash`（平文は保存しない）
- `user_id`
- `revoked_at`

### share_topics

- `id`
- `user_id`, `role`
- `month_key`
- 5項目の本文
- `content_hash`
- `approval_token_hash`（平文は保存しない）
- `status` (`pending` / `approved` / `cancelled` / `withdrawn`)
- `idempotency_key`
- `expires_at`, `approved_at`, `cancelled_at`, `withdrawn_at`

### audit_logs

- actor/action/target/metadata
- 議題本文やトークンは保存しない

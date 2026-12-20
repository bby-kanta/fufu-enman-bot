# 合意事項/TODOと週次リマインド

このドキュメントは、夫婦ミーティングで決めたTODOをどこに保存し、個人Museがどう確認するかを示します。

## 役割分担

```text
Dify夫婦共有Bot
  - ミーティング中の会話をファシリテーションする
  - 会話から合意事項/保留事項をJSONに整理する

Workers API
  - DifyのJSONをschema検証する
  - 合意事項をD1のaction_itemsテーブルへ保存する
  - 個人Museへ自分/双方担当のTODOだけを返す

D1
  - TODOのsource of truth
  - status、担当、期限、完了日時、監査ログを保持する
```

DifyはTODO台帳ではありません。Difyのmemoryは同じconversation内の会話文脈用で、永続的なTODO管理には使いません。

## 保存されるTODO

`meeting_action_items`相当の情報は、D1の`action_items`テーブルに保存します。

- `month_key`: 対象月
- `topic`: 議題
- `decision`: 合意した行動
- `assignee_role`: `wife` / `husband` / `both`
- `due_date`: 期限。任意
- `check_next_month`: 翌月確認するか
- `status`: `open` / `done`
- `dedupe_key`: 同じ合意の重複登録を防ぐハッシュ
- `completed_at` / `completed_by_user_id`

Difyが返した生の会話やJSON全文は保存しません。schema検証を通った合意事項だけを保存します。

## 中央側API

生成はすべて非同期ジョブです。WorkersはDifyと直接通信せず、D1の`dify_jobs`にenqueueし、Macのpull workerが実行します。

### ジョブを登録する

```http
POST /v1/central/jobs
Authorization: Bearer <CENTRAL_API_KEY>
```

body例:

```json
{
  "task": "facilitate",
  "month": "2026-05",
  "conversation_id": "<dify conversation id>",
  "query": "お互いの意見を一度整理してください"
}
```

`task`は`agenda` / `facilitate` / `summarize_agreements`。enqueue時点で`month`の`approved`議題だけがスナップショットされ、`topics_json`としてジョブに積まれます。pending/withdrawnの議題や個人Museの会話は含まれません。`summarize_agreements`では`conversation_id`が必須です。

### 結果を取得する

```http
GET /v1/central/jobs/<job_id>
Authorization: Bearer <CENTRAL_API_KEY>
```

`status`が`completed`になると`answer`が入ります。`summarize_agreements`ジョブの場合、完了時にWorkersが回答JSONを検証して`action_items`へ登録し、結果を`postprocess`に入れます。通常は`fufu meeting`コマンドがこのポーリングを行います。
```

WorkersはDifyへ`summarize_agreements`を実行し、返ってきたJSONを検証して`action_items`へupsertします。同じ`dedupe_key`の合意を再importしても重複作成せず、完了済みTODOをopenへ戻しません。

## 個人Muse向けAPI

### TODO一覧

```http
GET /v1/action-items?status=open&scope=mine
Authorization: Bearer <本人connector token>
```

既定は`scope=mine`で、次だけを返します。

- 自分担当のTODO
- 夫婦双方担当のTODO

`scope=all`は相手担当も見えますが、共有ミーティングで合意した内容とはいえ、個人Museは本人が明示的に求めた時だけ使います。

### TODO完了

```http
POST /v1/action-items/:id/complete
Authorization: Bearer <本人connector token>
```

- 自分担当または双方担当なら完了できる
- 相手だけに割り当てられたTODOは完了できない
- すでにdoneなら`already_completed: true`を返し、二重完了でも壊れない

## 週次リマインド方針

個人Museの定期タスクでは、週1回`listMyActionItems`を`status=open&scope=mine`で呼びます。

- 督促ではなく、期限と次の小さな一歩を整理する
- 未完了がなければ短く報告する
- 本人が「やった」「完了にして」と明示した時だけ`completeMyActionItem`を使う
- `scope=all`は本人の明示的要求がある時だけ使う

TODOは「相手を監視するためのもの」ではなく、夫婦で合意したことを忘れないための共有メモとして扱います。

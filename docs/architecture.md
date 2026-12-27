# システムアーキテクチャ

## 1. 論理構成

```text
妻
 |
 | 個人相談（外部に送信しない）
 v
妻専用Muse
 |
 | 必要最小限の議題だけを pending 下書きとして送信
 | Authorization: Bearer <妻専用トークン>
 v
Cloudflare Workers ------------------+
 |                                   |
 | pending保存                        | 夫婦共有Bot用トークンで approved だけ読取
 v                                   |
Cloudflare D1                        v
 |                               Dify Cloud（夫婦共有Bot）
 |                                   |
 |<--------- アジェンダ等（Phase 3）---+
 |
 | 本人がブラウザ確認ページで明示承認
 v
pending -> approved

夫側も同じ構成

LINE連携:
Workers -> LINE Messaging API -> 夫婦グループ（現時点は一方通行通知）

Phase 5以降:
Workers -> Google Calendar API -> 共有カレンダー
```

## 2. MuseからDify/LINEへ直接送らない理由

Museは個人の相談相手であり、夫婦共有領域や夫婦グループへの投稿権限を直接持たせない方が安全です。

- 妻・夫それぞれのMuseには本人専用トークンだけを持たせる
- Museが呼べるのはWorkersの少数操作だけ
- Dify APIキー、LINEチャネルシークレット、夫婦共有Bot用トークンはMuseに渡さない
- Workersが認証・認可・入力検証・監査ログ・最小化を強制する

## 3. 共有ライフサイクル

```text
Museが下書き作成
  status=pending
  夫婦共有Botからは見えない
        |
        v
本人が approval_url を開く
        |
        +-- 共有しない -> cancelled
        |
        +-- 承認する -> approved
                          夫婦共有Botが読める
                                |
                                v
                          本人が取消し -> withdrawn
                          夫婦共有Botから消える
```

期限切れのpendingは `expired` として扱います。期限切れ状態はDB上のstatusを書き換えず、API表示時に判定します。

## 4. 編集ではなく再承認

承認後の本文をMuseやAPI経由で上書きすると、本人が承認した内容と夫婦共有Botが読む内容がズレます。そのため更新APIは用意せず、次の運用にします。

1. 旧議題をwithdrawnにする
2. 修正した内容で新しいpending下書きを作る
3. 再度ブラウザで承認する

## 5. データ分離

### 個人Botがアクセスできるもの

- 自分のpending/approved/cancelled/withdrawn/expired議題
- 自分の議題の取消し

### 個人Botがアクセスできないもの

- 相手の議題
- 夫婦共有議題一覧
- Dify API
- LINE送信
- 承認操作

### 夫婦共有Botがアクセスできるもの

- `approved` で未取消しの議題
- 提案者role（wife/husband）
- 共有に必要な5項目だけ

### 夫婦共有Botがアクセスできないもの

- pending議題
- cancelled/withdrawn議題
- 個人Botの会話履歴
- 個人Bot用トークン
- 承認URL

## 6. 今後のDify/LINEの責務

### Dify

夫婦共有Botの会話ファシリテーション担当です。memoryは同じconversation内だけに限定し、月次ミーティングごとに新しいconversationを使います。TODO台帳などの永続DBにはせず、Workersから渡された承認済み議題と現在の会話を使って以下を生成します。

- 類似議題の統合
- 優先順位付け
- アジェンダ
- ファシリテーション質問
- 合意事項/保留事項の草案

### LINE

LINEは夫婦共有Botとの限定的な対話・通知専用です。夫婦グループへの通知に加え、active化されたグループ内の `/agenda` コマンドでアジェンダ生成・投稿ができます。自由入力の双方向会話は未実装です。個人Botの相談内容は送りません。Webhook署名はWorkersで検証し、グループは自動有効化せずcentral管理者が明示的にactive化します。LINEメッセージ本文は保存せず、`/agenda` コマンドの判定だけをメモリ上で行います。詳細は `docs/line.md` を参照してください。

### Google Calendar

カレンダー連携はPhase 5で行います。生理周期は妻専用のowner-scopedデータとして中央D1に保存され（夫・共有Botからは構造上到達不可）、候補日の計算は `GET /v1/cycle-candidates` がサーバ側で行います。決定した日程は共有情報として `PUT /v1/meeting-schedule` で記録され、LINEグループへの自動投稿と `/when` コマンドでの照会ができます。 議題にはMuse経由で事前の提案（suggestions）を添えられ、承認済み議題は夫婦双方のMuseから読めて提案も付けられます。提案はauthor_role付きでアジェンダ生成に含まれます。 議題にはライフサイクル（undiscussed/monitoring/done/dropped）があり、activeな議題は月をまたいでアジェンダに載り続けます。話し合いの結論は日付単位でtopic_progressにupsert記録され、TODOはaction_itemsがtopic_idで議題に紐づきます（Museからの直接作成と、従来の要約自動抽出の両方が同じテーブルに入ります）。

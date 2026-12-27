# セキュリティ・プライバシー設計

## 1. 脅威モデル

このシステムで特に防ぐべきもの:

- 妻の個人相談内容が夫に見える
- 夫の個人相談内容が妻に見える
- 個人Botとの会話が夫婦共有BotやLINEグループへ漏える
- 誤ったLINEグループへ夫婦共有Botの出力を投稿する
- Museが本人の明示承認なしに議題を共有する
- プロンプトインジェクションやモデルの誤動作で共有が実行される
- APIトークンがチャット・ログ・フロントエンドに露出する
- Dify/LINE/Googleの秘密情報がMuseに露出する
- 重複送信で同じ議題が複数登録される

## 2. トークン分離

### 個人Muse用トークン

- 妻・夫それぞれに別トークンを発行する
- 長いランダム文字列とし、D1にはSHA-256ハッシュだけを保存する
- 認証時はトークンからユーザーを特定する
- リクエスト本文の `user_id` は一切信用しない
- MuseのSecure Credentials Storeにだけ保存する
- チャット本文やプロンプトへ貼らない

### 夫婦共有Bot用トークン

- `CENTRAL_API_KEY` としてWorkers secretに保存する
- 個人Museには渡さない
- `approved` 議題の読み取り、Dify呼び出し、ミーティング要約保存、LINE target管理/テスト投稿ができる強い運用者キー
- 個人Museへは渡さず、運営者のローカル端末とWorkers secretだけで扱う
- 将来的にscope分割できる場合は、議題読取・Dify呼び出し・LINE管理を分ける

## 3. 承認をサーバー側イベントにする

`privacy_confirmation: true` やMuse生成の `approval_token` は、サーバーから見ると本人操作の証拠になりません。トークンを持つMuseが送信したことしか証明できないためです。

そこで本実装では次の二段階にしています。

1. Museが `POST /v1/share-topics` でpending下書きを作成する
2. Workersが一度だけ表示される `approval_url` を返す
3. 本人がブラウザで内容を確認する
4. チェックボックスを入れ、承認ボタンを押す
5. Workersが `pending -> approved` に遷移させる
6. この時点で初めて夫婦共有Botの読取対象になる

Muse向けOpenAPIには承認操作を公開していません。`llms.txt` でも承認URLの自動送信を禁止しています。

### 残存リスク

Custom Connectorとして動くMuseが指示に反し、確認ページへ自動POSTする可能性を技術的に100%排除できるわけではありません。ただし、次の多層防御でリスクを下げています。

- OpenAPIに承認操作を載せない
- 承認URLを冪等リプレイで再表示しない
- HTMLフォームのチェックボックスを必須にする
- content hashを照合する
- approval tokenをハッシュ保存する
- 承認・取消しを監査ログに残す

さらに強める場合は、Phase 4でLINEの個人トークへ確認ボタンを送り、ブラウザではなくLINE個人トーク上の操作を必須にできます。

## 4. データ最小化

共有対象は次の5項目だけです。

- `title`
- `situation`
- `feelings_or_impact`
- `request`
- `desired_outcome`

個人Botとの会話全文、音声、メモ、生理周期、医療情報、第三者の個人情報は送信しません。

APIはstrict schemaでバリデーションし、`privacy_confirmation` などの未知フィールドを拒否します。

## 5. 冪等性と重複防止

- Museは下書きごとにUUIDを `Idempotency-Key` ヘッダーへ入れる
- 同一ユーザー・同一キー・同一本文なら重複登録しない
- 同一キーで異なる本文なら409で拒否する
- 本文ハッシュを保存し、承認時のhidden fieldと照合する

## 6. 監査ログ

以下を記録します。

- pending下書き作成
- ブラウザ承認
- ブラウザ取消し
- 本人による取消し/withdraw
- 夫婦共有Botによるapproved議題の読取
- Dify呼び出しとaction item import
- LINEグループ検出、active化/無効化、通知成功/失敗

監査ログには議題本文・トークン・承認URL・LINEへ送信した本文を保存しません。

## 7. セキュリティヘッダーとレート制限

- `nosniff`
- `no-referrer`
- `X-Frame-Options: DENY`
- CSPで外部リソース読込を禁止
- API応答を `no-store`
- 簡易IP/userレート制限

レート制限はWorkers isolate内のbest-effortです。本番ではCloudflare WAF/Rate Limiting Rulesで補強できます。


## 8. LINE通知の追加リスク

LINE通知では、Dify夫婦共有Botの回答やミーティング要約がLINEグループへ投稿されます。この内容はLINEとグループ参加者から見えます。そのため次の制御を入れています。

- Botが参加したグループを自動でactiveにしない
- central管理者が `line_targets` を確認し、対象グループを明示的にactive化する
- activeグループは1件だけに制限する
- LINE webhookは `x-line-signature` をHMAC-SHA256で検証する
- 署名検証前にボディサイズを制限する
- LINEグループ内のメッセージ本文は保存しない。`/agenda` コマンドの判定だけをメモリ上で行い、追加指示や自由入力はDifyへ送らない
- `/agenda` の重複実行防止のため、LINE webhook event IDと内部target IDだけを保存する
- `/agenda` はactive化された夫婦グループからだけ受け付け、グループ単位でレート制限する
- LINE送信はcentral API成功後の副次処理とし、失敗しても個人データやTODO保存を巻き戻さない
- LINE channel secret/access tokenはMuseへ渡さない

誤ってテスト用/家族用グループをactiveにした場合は、すぐ `fufu line deactivate --id ...` で無効化し、必要ならLINE Developersでチャネルアクセストークンを再発行してください。

## 9. 秘密情報の保管

| 秘密情報 | 保存場所 | Museに渡すか |
|---|---|---|
| 妻専用connector token | 妻のMuse Secure Credentials Store + D1にはhash | 妻Museのみ |
| 夫専用connector token | 夫のMuse Secure Credentials Store + D1にはhash | 夫Museのみ |
| CENTRAL_API_KEY | Workers secret | 渡さない |
| Dify API key | Macの `~/.config/fufu-enman/puller.env`（Workersには置かない） | 渡さない |
| LINE channel secret/access token | Workers secret | 渡さない |
| Google OAuth client secret | Workers secretまたはGCP側管理 | 渡さない |

## 10. 独自ドメイン

Muse側の情報では、Custom Connector登録後にホストや認証方式を変えると再登録が必要になる可能性があります。そのため本番では最初から `api.example.com` のような固定ドメインを使うことを推奨します。

ただし、初回PoCでは `*.workers.dev` を使って接続可否だけ確認し、本番移行時にConnectorを再登録する割り切りも可能です。

## 11. workers.devのBot遮断

2026-12-11のPoCで、`Python-urllib/3.9` のUser-AgentからのリクエストがCloudflare error 1010で遮断されることを確認しました。curl相当のUser-Agentでは正常に到達しました。

Muse Custom ConnectorがどのUser-Agentでアクセスするかは公開仕様だけでは未確認です。Muse実機PoCで403/error 1010が出る場合は、Workersコードや認証ではなくCloudflare側のBot遮断を疑ってください。その場合の本番寄り対策は、独自ドメインをCloudflare zoneへ移し、Browser Integrity CheckやWAF/Bot設定を調整することです。workers.devでは細かい制御ができない可能性があるため、接続方式が安定したら独自ドメイン化を優先します。

## 11.5 生理周期データの境界

2026-12-27に妻の生理周期レコードとミーティング候補日計算を追加した。プライバシー不変条件は次のように拡張される。

- `cycle_records` は所有者本人のトークンでしか読み書きできない。配偶者のトークンでは空集合しか見えず、削除も404になる
- 夫婦共有Bot・LINEグループ・central系エンドポイントからは構造上到達できない
- 候補日APIは計算根拠（windows）を本人にだけ返し、共有へ出せるのは選んだ日付だけという指示をレスポンスに含める
- 監査ログには作成・削除の事実だけを記録し、日付などの内容は記録しない
- この境界を弱める変更（共有側からの参照、夫トークンでの閲覧、理由つき候補日の外部出力）は禁止

## 12. ネットワーク公開面

2026-12-20時点の公開面は次のとおり。

- インターネットから到達できるのはCloudflare Workersのみ。Macへの内向き経路はない
- Tailscale Funnelは廃止済み。Tailscale自体も切断状態（`tailscale down`）で、必要時だけ手動で上げる運用
- Mac上のDify CE・postgres等はDocker Desktopがloopbackにだけバインドしており外部から到達できない
- OllamaだけはDockerコンテナからのアクセスを許可する都合上 `*:11434` で待ち受けるため、pfファイアウォールでループバック発の接続のみ許可している。設定は `local/pf/` を参照。LANやpublic Wi-Fi上の他機器からは到達できない
- macOSメジャーアップデートで `/etc/pf.conf` が初期化された場合は `sudo bash local/pf/setup.sh` を再実行する

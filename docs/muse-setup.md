# Muse Custom Connector セットアップ

## 前提

- Workers APIがHTTPSで公開済み
- 例: `https://fufu-enman-api.kan-kan19980928.workers.dev`
- 妻・夫それぞれのconnector tokenを発行済み
- トークンをチャット本文へ貼らないこと

## 1. 妻・夫専用サブエージェントの作成/更新

専用サブエージェントを作る場合は、まず `prompts/create-personal-muse-agent.md` を使います。このファイルには、GitHub上の正本プロンプトを読み込ませる作成指示、Custom Connector設定、定期更新タスクの指示がまとまっています。

MuseへGitHubリンクを渡すだけでセットアップ/更新したい場合は、役割別の指示ファイルを使ってください。

- 妻: `https://raw.githubusercontent.com/bby-kanta/fufu-enman-bot/main/prompts/setup-wife-muse-agent.md`
- 夫: `https://raw.githubusercontent.com/bby-kanta/fufu-enman-bot/main/prompts/setup-husband-muse-agent.md`

MuseのShared Agents/custom agent機能が使えない場合は、妻・夫それぞれのside chatまたは保存済み指示として `prompts/wife-muse.md` / `prompts/husband-muse.md` を適用してください。

## 2. 妻専用Museへのconnector登録

妻のMuseで、次のような指示を使います。URLは実際の公開URLに置き換えてください。

```text
Create a custom REST connector named "Fufu Enman Wife Connector".

Read these agent-facing instructions:
https://fufu-enman-api.kan-kan19980928.workers.dev/llms.txt

Use the OpenAPI document here:
https://fufu-enman-api.kan-kan19980928.workers.dev/openapi.json

Authentication:
- Use HTTP Bearer authentication.
- Ask me to enter the connector token through a secure credential field.
- Never ask me to paste the token into chat, and never reveal it back to me.

Operational limits:
- Use only whoami, createShareTopic, listMyTopics, revokeMyTopic, listMyActionItems, completeMyActionItem, recordCycle, listMyCycleRecords, deleteMyCycleRecord, getMeetingCandidates, setMeetingDate, getMeetingDate, listSharedTopics, createTopicSuggestion, deleteTopicSuggestion, updateTopicLifecycle, recordTopicProgress, and createTopicActionItem. Cycle operations exist only on the wife Muse.
- Do not create a generic curl or arbitrary HTTP capability.
- POST /v1/share-topics creates only a pending approval draft; it never shares directly.
- Never call, automate, or submit the approval URL. The human must open it in a browser and approve it.

After setup, call whoami and tell me which role this connector belongs to, without revealing the token.
```

Secure credential入力画面が出たら、妻専用トークンだけを入力します。

## 3. 夫専用Museへのconnector登録

夫のMuseでも同じ指示を使い、夫専用トークンを登録します。名前だけ変えてください。

```text
Create a custom REST connector named "Fufu Enman Husband Connector".
...
```

## 4. 個人Botの正本プロンプト

妻・夫それぞれの正本プロンプトはGitHub上の以下のファイルです。

- 妻: `prompts/wife-muse.md`
- 夫: `prompts/husband-muse.md`

作成済みサブエージェントの指示を直接編集せず、原則としてGitHub側を更新し、差分を確認してからサブエージェントへ反映します。定期更新タスクを使う場合も、無言で上書きせず本人承認を挟んでください。

## 5. 週次TODOリマインド

`prompts/create-personal-muse-agent.md` には、毎週日曜 09:10 JSTに個人MuseがTODOを確認する定期タスク指示を含めています。Museは `listMyActionItems` を `status=open` / `scope=mine` で呼び、自分担当または夫婦双方担当の未完了TODOだけを確認します。

- TODOは夫婦の共有ミーティングで合意した内容だけです
- 個人Museの相談内容や未承認の議題は含まれません
- 相手担当のTODOを見る `scope=all` は、本人が明示的に求めた時だけ使います
- `completeMyActionItem` は本人が「やった」「完了にして」と明示した時だけ使います

## 6. 最小PoC手順

### 6.1 whoami

各Museで聞きます。

```text
このコネクタは誰のものですか？whoamiで確認してください。
```

期待:

- 妻Muse -> wife
- 夫Muse -> husband
- トークンが一切表示されない

### 6.2 pending下書き作成

妻Museで例を試します。

```text
夫婦で話し合う議題として、家事分担について共有下書きを作ってください。内容はテストなので短くしてください。
```

期待:

- Museが共有前に全文確認を求める
- 本人がWorkersへのpending送信を承認した後にだけAPI実行する
- 応答が「まだ共有されていません」となる
- `approval_url` が提示される

### 6.3 ブラウザ承認

- URLをブラウザで開く
- 内容を確認する
- チェックを入れて「確認して共有する」を押す
- 「共有が完了しました」が表示される

### 6.4 夫婦共有Bot側で見えることを確認

```bash
curl https://fufu-enman-api.kan-kan19980928.workers.dev/v1/central/shared-topics \
  -H "Authorization: Bearer <CENTRAL_API_KEY>"
```

承認した議題だけが返ることを確認します。

### 6.5 分離確認

- 夫Museでは妻の議題が見えない
- 妻Museでは夫の議題が見えない
- 夫トークンで妻のtopic idをrevokeしても404になる
- 夫婦共有Botにはpending/cancelled/withdrawnが出ない

### 6.6 取消し確認

妻Museで取消し、夫婦共有Botの一覧から消えることを確認します。

## 7. もしCustom Connectorが作れない場合

暫定運用として、個人Museが生成した5項目の共有文を本人が確認し、手動でcurlまたは簡易フォームに貼り付けます。ただしこれはPoC前の代替です。

例:

```bash
curl https://fufu-enman-api.kan-kan19980928.workers.dev/v1/share-topics \
  -X POST \
  -H "Authorization: Bearer <本人トークン>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: manual-$(date +%s)" \
  -d '{"title":"...","situation":"...","feelings_or_impact":"...","request":"...","desired_outcome":"..."}'
```

手動運用でも必ずブラウザ承認ページを経由してください。

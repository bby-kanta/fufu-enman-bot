# Cloudflare Workers + D1 セットアップ手順

## 0. 現在の推奨手順（Wrangler中心IaC）

初回だけ次を実行してください。

```bash
cd cloudflare
npm install
npx wrangler login
```

`npm`/`npx` コマンドはすべて `cloudflare/` ディレクトリで実行します。`fufu` コマンドはリポジトリ内ならどこからでも実行できます。

workers.devを使う場合は、Cloudflareダッシュボードでアカウントのworkers.devサブドメインを一度だけ登録してください。その後は次の1コマンドで、D1確認/作成、マイグレーション、secret確認、デプロイ、smoke testまで実行できます。

```bash
fufu cloudflare bootstrap
```

source of truthの考え方とsecret/connector tokenの境界は `docs/infrastructure.md` を参照してください。以下の手順は、bootstrapの内訳や手動で確認したい場合の参考です。

## 1. ユーザーにやっていただく登録

1. Cloudflareアカウントを作成する
2. 可能であれば独自ドメインを用意し、Cloudflare DNSで管理する
   - 例: `example.com` をCloudflareに移管/登録
   - API用サブドメイン: `api.example.com`
   - PoCだけなら `workers.dev` でも始められるが、Muse再登録を避けたい本番では独自ドメイン推奨

## 2. Wranglerログイン

```bash
cd /Users/user/Desktop/fufu-enman-bot
npx wrangler login
```

ブラウザが開くのでCloudflareアカウントで承認してください。

## 3. D1データベース作成

```bash
npm run db:create
```

出力に含まれる `database_id` を `wrangler.jsonc` のここへ入れます。

```jsonc
"database_id": "00000000-0000-0000-0000-000000000000"
```

## 4. 夫婦共有Bot用トークンをsecretへ登録

通常は `fufu cloudflare bootstrap` に任せてください。`CENTRAL_API_KEY` がなければ乱数を生成し、平文を表示せずWorkers secretへ登録します。

手動で行う場合は注意点があります。Workerが未作成の初回deploy前には `wrangler secret put` を使えません。この場合は `wrangler deploy --secrets-file <一時ファイル>` でsecretを同時登録します。bootstrapはこの初回deploy問題を、権限600の一時JSONファイルを作り、deploy後に削除する方式で処理します。

すでにWorkerがdeploy済みなら、次でも更新できます。

```bash
openssl rand -base64 48
npx wrangler secret put CENTRAL_API_KEY
```

この値はMuseに渡しません。

## 5. マイグレーション適用

```bash
npx wrangler d1 migrations apply fufu-enman-db --remote --force
```

## 6. デプロイURLを決める

### 本番推奨: 独自ドメイン

`wrangler.jsonc` に例として次を追加します。

```jsonc
"routes": [
  { "pattern": "api.example.com", "custom_domain": true }
]
```

`vars.PUBLIC_URL` も更新します。

```jsonc
"vars": {
  "PUBLIC_URL": "https://api.example.com"
}
```

その後デプロイします。

```bash
npm run deploy
```

### PoC: workers.dev

最初は `PUBLIC_URL` が未確定でもデプロイできます。`workers.dev` URLが発行されたら、それを `PUBLIC_URL` に設定して再デプロイしてください。OpenAPIとapproval URLに使われるため、実際の公開URLと一致させる必要があります。

## 7. 妻・夫それぞれのconnector tokenを発行

```bash
fufu token create --role wife --name 妻 --remote
fufu token create --role husband --name 夫 --remote
```

それぞれ一度だけ平文トークンが表示されます。

- 妻のトークンは妻のMuseのSecure Credentials Storeへ
- 夫のトークンは夫のMuseのSecure Credentials Storeへ
- チャット本文、メモアプリ、Git、`.env` に保存しない

紛失した場合は新しいトークンを発行し、古いトークンを無効化します。

```bash
fufu token revoke --role wife --remote
fufu token revoke --role husband --remote
```

## 8. デプロイ確認

```bash
curl https://api.example.com/health
curl https://api.example.com/openapi.json
curl https://api.example.com/v1/whoami \
  -H "Authorization: Bearer <妻トークン>"
```

夫婦共有Bot用APIも確認します。

```bash
curl https://api.example.com/v1/central/shared-topics \
  -H "Authorization: Bearer <CENTRAL_API_KEY>"
```

初期状態では空の `topics` が返れば正常です。

## 9. ローカル開発

```bash
cd cloudflare
cp .dev.vars.example .dev.vars
npm run dev

# 別ターミナルで:
fufu seed-local
```

## 10. 2026-12-11時点のPoC状態

- Account ID: `9f5adc479f6c75fc2c55b374d7efd8ab`
- workers.devサブドメイン: `kan-kan19980928.workers.dev`
- Worker URL: `https://fufu-enman-api.kan-kan19980928.workers.dev`
- D1: `fufu-enman-db` (`48c1d01c-102b-4552-9374-56a4c364df86`, APAC)
- リモートマイグレーション適用済み
- `CENTRAL_API_KEY` はWorkers secretへ登録済み（E2E確認時に乱数でローテーション済み。平文はチャットへ出力していません）
- 妻・夫それぞれのconnector tokenをリモートD1へ登録済み

確認済みのE2E:

1. `POST /v1/share-topics` がpending下書きだけを作る
2. pendingは `/v1/central/shared-topics` に出ない
3. ブラウザ承認後にだけ夫婦共有Bot向け一覧へ出る
4. 相手方トークンでは取消しできない（404）
5. 本人が取消すと `withdrawn` になり夫婦共有Bot向け一覧から消える

注意: `Python-urllib` 系User-AgentはCloudflare error 1010で遮断されることを確認しています。詳細は `docs/security.md` の「workers.devのBot遮断」を参照してください。

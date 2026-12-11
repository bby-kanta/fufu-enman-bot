# Cloudflare Workers + D1 セットアップ手順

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

## 4. 中央Bot用トークンをsecretへ登録

まず乱数を生成します。

```bash
openssl rand -base64 48
```

生成した文字列を使って登録します。

```bash
npx wrangler secret put CENTRAL_API_KEY
```

プロンプトが出たら、生成した文字列を貼り付けます。この値はMuseに渡しません。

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
npm run token:create -- --role wife --name 妻 --remote
npm run token:create -- --role husband --name 夫 --remote
```

それぞれ一度だけ平文トークンが表示されます。

- 妻のトークンは妻のMuseのSecure Credentials Storeへ
- 夫のトークンは夫のMuseのSecure Credentials Storeへ
- チャット本文、メモアプリ、Git、`.env` に保存しない

紛失した場合は新しいトークンを発行し、古いトークンを無効化します。

```bash
npm run token:revoke -- --role wife --remote
npm run token:revoke -- --role husband --remote
```

## 8. デプロイ確認

```bash
curl https://api.example.com/health
curl https://api.example.com/openapi.json
curl https://api.example.com/v1/whoami \
  -H "Authorization: Bearer <妻トークン>"
```

中央Bot用APIも確認します。

```bash
curl https://api.example.com/v1/central/shared-topics \
  -H "Authorization: Bearer <CENTRAL_API_KEY>"
```

初期状態では空の `topics` が返れば正常です。

## 9. ローカル開発

```bash
cp .dev.vars.example .dev.vars
npm run seed:local
npm run dev
```

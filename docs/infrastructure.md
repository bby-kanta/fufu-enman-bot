# インフラ管理方針（Wrangler中心IaC）

このプロジェクトでは、Cloudflareダッシュボードではなく **リポジトリ内のコードと設定ファイルをsource of truth** にします。ダッシュボードは状態確認と、初回だけ必要なアカウント操作に限定します。

## 1. source of truth

| 対象 | source of truth | 備考 |
|---|---|---|
| Worker本体 | `cloudflare/src/` | TypeScriptコード |
| Worker名・アカウント・公開設定 | `cloudflare/wrangler.jsonc` | `name`, `account_id`, `workers_dev`, `preview_urls` |
| 互換性設定 | `cloudflare/wrangler.jsonc` | `compatibility_date`, `compatibility_flags` |
| 公開URL | `cloudflare/wrangler.jsonc` | `vars.PUBLIC_URL`。OpenAPIと承認URLに使う |
| D1バインディング | `cloudflare/wrangler.jsonc` | `d1_databases` |
| DBスキーマ | `cloudflare/migrations/` | SQLマイグレーション |
| 必要なsecret名 | `cloudflare/wrangler.jsonc` | `secrets.required`。値は置かない |
| デプロイ・初期化手順 | `fufu cloudflare bootstrap`（Go: `local/internal/cli`） | 冪等なbootstrap |
| DifyアプリDSL | `dify/shared-couple-agent.template.yml` + `prompts/shared-couple-agent.md` | `fufu dify bootstrap`でimport/publish。詳細は`docs/dify.md` |
| LINE通知のtarget管理 | D1 `line_targets` + `fufu line` | Webhookで検出し、central管理者が明示的にactive化。詳細は`docs/line.md` |
| 公開API確認 | `fufu smoke` | health/OpenAPI/llms.txt/任意token確認 |
| connector token発行・失効 | `fufu token create` / `fufu token revoke` | 運用データなのでIaCには直接書かない |

## 2. ダッシュボードでしか扱わないもの

| 対象 | 理由 |
|---|---|
| Cloudflareアカウント作成 | IaC対象外 |
| workers.devサブドメインの初回登録 | アカウント全体で1個だけの初期設定。APIはあるが、このプロジェクトではbootstrap対象外 |
| MuseのSecure Credentials Store | Cloudflare外のサービス |
| Dify/LINE/Googleの登録・OAuth同意 | 各外部サービス側の初期設定 |

これら以外のWorker設定をダッシュボードで手変更しないでください。手変更した場合は、`wrangler.jsonc` に反映してから `fufu cloudflare bootstrap` で再デプロイします。

## 3. 初期構築・再構築

前提:

```bash
npm install
npx wrangler login
```

workers.devで始める場合は、初回だけCloudflareダッシュボードでアカウントのworkers.devサブドメインを登録してください。登録後は次を実行します。

```bash
fufu cloudflare bootstrap
```

bootstrapが行うこと:

1. `wrangler whoami` でログイン確認
2. `wrangler.jsonc` の `account_id` とログイン中アカウントの一致確認
3. D1 `fufu-enman-db` の存在確認
4. D1がなければAPACで作成し、`database_id` を `wrangler.jsonc` へ反映
5. リモートD1マイグレーション適用
6. `secrets.required` のsecret存在確認
7. `CENTRAL_API_KEY` がなければランダム生成（値は表示しない）
8. Workerデプロイ。初回deployなどでsecret未登録の場合は、権限600の一時JSONファイルを使う `wrangler deploy --secrets-file` でsecretを同時登録し、deploy後に一時ファイルを削除
9. 公開API smoke test
10. 妻・夫のconnector token登録数を確認

既に存在するD1やsecretは上書きしません。特に `CENTRAL_API_KEY` は既存ならローテーションせず、そのまま使います。

## 4. 日常のデプロイ確認

コードや `wrangler.jsonc` を変更した後:

```bash
cd cloudflare
npm run typecheck
npm test
cd ..
fufu cloudflare bootstrap
```

デプロイだけなら `cd cloudflare && npm run deploy` でも構いませんが、環境差分の確認も含めて `fufu cloudflare bootstrap` を使う方が安全です。

公開APIだけ確認したい場合:

```bash
fufu smoke
```

任意でトークン確認もできます。トークンはコマンド履歴に残したくない場合、シェル変数へ読み込んでから実行してください。

```bash
WIFE_CONNECTOR_TOKEN=... HUSBAND_CONNECTOR_TOKEN=... fufu smoke
```

夫婦共有Bot確認も任意です。

```bash
CENTRAL_API_KEY=... fufu smoke
```

## 5. secretの扱い

Gitに入れてよいもの:

- secret名（`CENTRAL_API_KEY` など）
- secretが必要であるという宣言
- secret生成・登録スクリプト

Gitに入れてはいけないもの:

- `CENTRAL_API_KEY` の値
- 妻・夫connector tokenの平文
- Dify APIキー
- LINE channel secret/access token
- Google OAuth secret

`CENTRAL_API_KEY` はbootstrapが必要時だけ乱数生成してWorkers secretへ登録します。平文は出力しません。Dify連携時に必要になったら、その時点でローテーションしてDify側へ安全に登録します。

なお、ユーザー向けの名称は「夫婦共有Bot」に統一します。一方、`CENTRAL_API_KEY`、`/v1/central/shared-topics`、監査ログの `central` は初期実装時点の内部識別子であり、デプロイ済みsecret・APIパス・DB制約との互換性のため残しています。内部識別子を将来変更する場合はエイリアスとDBマイグレーションを併用し、表記変更と混同しないようにしてください。

自動生成できないsecret（`DIFY_API_KEY` など）は、同名の環境変数へ値を入れてbootstrapを実行すると、deploy時の一時secrets-file経由で登録できます。値は出力せず、一時ファイルもdeploy後に削除します。`LINE_CHANNEL_SECRET` と `LINE_CHANNEL_ACCESS_TOKEN` は任意secretなので、LINE連携時に `npx wrangler secret put ...` で登録します。

## 6. connector tokenはIaCではなく運用データ

妻・夫のconnector tokenはインフラ設定ではなく、個人に紐づく運用データです。そのためTerraformやWrangler設定へ値を書きません。

発行:

```bash
fufu token create --role wife --name 妻 --remote
fufu token create --role husband --name 夫 --remote
```

失効:

```bash
fufu token revoke --role wife --remote
fufu token revoke --role husband --remote
```

平文トークンは発行時だけ表示し、Muse Secure Credentials Storeにだけ保存します。

## 7. 将来Terraformを入れる境界

現時点ではTerraformを使わず、Wrangler中心で十分です。次の要件が出たらTerraform hybridを検討します。

- 独自ドメインとDNSレコード管理
- WAF custom rules / rate limiting rules
- Browser Integrity CheckやBot関連設定の明示管理
- 複数環境（dev/prod）の厳密な再現
- 他のCloudflareリソース追加

その場合も、WorkerのTypeScript bundle/deployはWranglerに残し、TerraformはDNS・zone設定・D1・custom domainなどの土台管理に限定するのが扱いやすいです。

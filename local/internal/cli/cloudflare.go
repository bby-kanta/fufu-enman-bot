package cli

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

func printTail(result commandResult, lineCount int) {
	if text := tailLines(result.Output, lineCount); text != "" {
		fmt.Println(text)
	}
}

func cmdBootstrapCloudflare(args []string) {
	config, err := readWranglerConfig()
	if err != nil {
		fail(err.Error())
	}
	workerName := config.Name
	accountID := config.AccountID
	d1Bindings := config.D1Databases

	if workerName == "" {
		fail("wrangler.jsonc に name がありません。")
	}
	if accountID == "" {
		fail("wrangler.jsonc に account_id がありません。意図しないアカウントへのデプロイを防ぐため必須にしています。")
	}
	if len(d1Bindings) != 1 {
		fail("wrangler.jsonc の d1_databases は1件だけを想定しています。")
	}
	dbName := d1Bindings[0].DatabaseName
	if dbName == "" {
		fail("wrangler.jsonc の d1_databases[0].database_name がありません。")
	}

	step("Wranglerログインとアカウント確認")
	whoami, err := runWrangler([]string{"whoami"}, true)
	if err != nil {
		fail(err.Error())
	}
	if whoami.Status != 0 {
		fail("Wranglerにログインできません。先に `npx wrangler login` を実行してください。")
	}
	if !regexp.MustCompile(regexp.QuoteMeta(accountID)).MatchString(whoami.Output) {
		fail(fmt.Sprintf("wrangler.jsonc の account_id (%s) とログイン中のアカウントが一致しません。", accountID))
	}
	fmt.Printf("account_id ok: %s\n", accountID)

	step("D1データベース確認")
	listResult, err := runWrangler([]string{"d1", "list", "--json"}, false)
	if err != nil {
		fail(err.Error())
	}
	var databases []map[string]any
	if err := parseJSONOutput(listResult.Stdout, &databases); err != nil {
		fail("`wrangler d1 list --json` の出力を配列として解釈できませんでした。")
	}
	databaseID := ""
	found := false
	for _, item := range databases {
		if item["name"] == dbName {
			found = true
			for _, key := range []string{"uuid", "id", "database_id"} {
				if value, ok := item[key].(string); ok && value != "" {
					databaseID = value
					break
				}
			}
		}
	}

	if !found {
		fmt.Printf("%s がないため APAC に作成します。\n", dbName)
		createResult, err := runWrangler([]string{"d1", "create", dbName, "--location", "apac"}, false)
		if err != nil {
			fail(err.Error())
		}
		printTail(createResult, 16)
		combined := createResult.Stdout + "\n" + createResult.Stderr
		match := regexp.MustCompile(`(?i)database_id\s*=\s*"([0-9a-f-]+)"`).FindStringSubmatch(combined)
		if match == nil {
			match = regexp.MustCompile(`(?i)"database_id"\s*:\s*"([0-9a-f-]+)"`).FindStringSubmatch(combined)
		}
		if match == nil {
			fail("D1作成出力から database_id を取得できませんでした。wrangler.jsonc を手動確認してください。")
		}
		databaseID = match[1]
		if err := replaceConfigStringValue("database_id", databaseID); err != nil {
			fail(err.Error())
		}
		fmt.Printf("wrangler.jsonc database_id updated: %s\n", databaseID)
	} else {
		fmt.Printf("%s exists: %s\n", dbName, databaseID)
		if d1Bindings[0].DatabaseID != databaseID {
			if err := replaceConfigStringValue("database_id", databaseID); err != nil {
				fail(err.Error())
			}
			fmt.Printf("wrangler.jsonc database_id updated: %s\n", databaseID)
		}
	}

	step("D1マイグレーション適用")
	migrationResult, err := runWrangler([]string{"d1", "migrations", "apply", dbName, "--remote", "--force"}, false)
	if err != nil {
		fail(err.Error())
	}
	printTail(migrationResult, 10)

	step("Workers secrets確認")
	config, err = readWranglerConfig()
	if err != nil {
		fail(err.Error())
	}
	requiredSecrets := config.Secrets.Required
	secretsToUpload := map[string]string{}
	if len(requiredSecrets) == 0 {
		fmt.Println("required secrets はありません。")
	} else {
		existingNames := map[string]bool{}
		secretListResult, err := runWrangler([]string{"secret", "list"}, true)
		if err != nil {
			fail(err.Error())
		}
		if secretListResult.Status == 0 {
			var existingSecrets []map[string]any
			if err := parseJSONOutput(secretListResult.Stdout, &existingSecrets); err == nil {
				for _, item := range existingSecrets {
					if name, ok := item["name"].(string); ok {
						existingNames[name] = true
					}
				}
			}
		} else {
			lowerOutput := strings.ToLower(secretListResult.Output)
			workerMissing := strings.Contains(lowerOutput, "worker") && strings.Contains(lowerOutput, "not found")
			if !workerMissing {
				fail(fmt.Sprintf("Workers secrets一覧を取得できませんでした。\n%s", secretListResult.Output))
			}
			fmt.Println("Workerがまだ存在しないため、required secretsは初回deploy時に --secrets-file で登録します。")
		}

		for _, secretName := range requiredSecrets {
			if existingNames[secretName] {
				fmt.Printf("%s: exists\n", secretName)
				continue
			}
			if secretName != "CENTRAL_API_KEY" {
				value := os.Getenv(secretName)
				if value == "" {
					fail(fmt.Sprintf("%s がありません。値の生成方法を自動判断できません。環境変数 %s に値を設定して bootstrap を再実行するか、deploy済みWorkerでは wrangler secret put で登録してください。", secretName, secretName))
				}
				secretsToUpload[secretName] = value
				fmt.Printf("%s: read from environment; the value will not be printed\n", secretName)
				continue
			}
			secretsToUpload[secretName] = randomBase64URL(48)
			fmt.Printf("%s: generated in memory; the value will not be printed\n", secretName)
		}
	}

	step("Workerデプロイ")
	deployArgs := []string{"deploy"}
	var secretsDirectory string
	if len(secretsToUpload) > 0 {
		dir, err := os.MkdirTemp("", "fufu-enman-secrets-")
		if err != nil {
			fail(err.Error())
		}
		secretsDirectory = dir
		encoded, _ := json.Marshal(secretsToUpload)
		secretsFile := filepath.Join(secretsDirectory, "secrets.json")
		if err := os.WriteFile(secretsFile, encoded, 0o600); err != nil {
			fail(err.Error())
		}
		deployArgs = append(deployArgs, "--secrets-file", secretsFile)
	}
	deployResult, deployErr := runWrangler(deployArgs, false)
	if secretsDirectory != "" {
		_ = os.RemoveAll(secretsDirectory)
	}
	if deployErr != nil {
		fail(deployErr.Error())
	}
	printTail(deployResult, 14)

	if len(requiredSecrets) > 0 {
		verifyResult, err := runWrangler([]string{"secret", "list"}, true)
		if err != nil {
			fail(err.Error())
		}
		if verifyResult.Status != 0 {
			fail(fmt.Sprintf("デプロイ後のWorkers secrets確認に失敗しました。\n%s", verifyResult.Output))
		}
		var verifiedSecrets []map[string]any
		verifiedNames := map[string]bool{}
		if err := parseJSONOutput(verifyResult.Stdout, &verifiedSecrets); err == nil {
			for _, item := range verifiedSecrets {
				if name, ok := item["name"].(string); ok {
					verifiedNames[name] = true
				}
			}
		}
		var missing []string
		for _, secretName := range requiredSecrets {
			if !verifiedNames[secretName] {
				missing = append(missing, secretName)
			}
		}
		if len(missing) > 0 {
			fail(fmt.Sprintf("デプロイ後もrequired secretsが不足しています: %v", missing))
		}
		fmt.Println("required secrets verified")
	}

	step("公開API smoke test")
	if runSmokeInline() {
		fail("smoke test に失敗しました。公開URL・デプロイ状態・Cloudflare側遮断を確認してください。")
	}

	step("connector token登録状態の確認")
	tokenStatusSQL := `
SELECT u.role, COUNT(ct.id) AS active_tokens
FROM users u
LEFT JOIN connector_tokens ct ON ct.user_id = u.id AND ct.revoked_at IS NULL
GROUP BY u.role
ORDER BY u.role;
`
	tokenStatusResult, err := runWrangler(
		[]string{"d1", "execute", dbName, "--remote", "--json", "--command", tokenStatusSQL},
		true,
	)
	if err != nil {
		fail(err.Error())
	}
	var missingTokenRoles []string
	if tokenStatusResult.Status == 0 {
		var rows []struct {
			Results []struct {
				Role         string `json:"role"`
				ActiveTokens int    `json:"active_tokens"`
			} `json:"results"`
		}
		if err := parseJSONOutput(tokenStatusResult.Stdout, &rows); err != nil {
			fmt.Printf("token status query was successful but output could not be parsed: %s\n", err)
		} else if len(rows) > 0 {
			counts := map[string]int{}
			for _, row := range rows[0].Results {
				counts[row.Role] = row.ActiveTokens
			}
			for _, role := range []string{"wife", "husband"} {
				count := counts[role]
				fmt.Printf("%s: active connector tokens=%d\n", role, count)
				if count == 0 {
					missingTokenRoles = append(missingTokenRoles, role)
				}
			}
		}
	} else {
		fmt.Println("token status query failed; skipping this non-critical check")
	}

	fmt.Println("\nBootstrap complete.")
	fmt.Printf("Worker: %s\n", config.Vars["PUBLIC_URL"])
	if len(missingTokenRoles) > 0 {
		fmt.Println("\n次にconnector tokenを発行してください。平文トークンはGitにも docs にも保存しません。")
		for _, role := range missingTokenRoles {
			displayName := "夫"
			if role == "wife" {
				displayName = "妻"
			}
			fmt.Printf("  fufu token create --role %s --name %s --remote\n", role, displayName)
		}
	} else {
		fmt.Println("妻・夫のconnector tokenは登録済みです。平文トークンが必要な場合はMuseのSecure Credentials Storeを確認するか、失効後に再発行してください。")
	}
}

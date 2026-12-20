package cli

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const difyAppName = "夫婦共有Bot"
const difyAppDescription = "夫婦の月次ミーティングを支援する共有Bot。approved議題だけを使い、個人Botの会話履歴は参照しない。"

func difyctlPath() string {
	if value := os.Getenv("DIFYCTL_PATH"); value != "" {
		return value
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "difyctl"
	}
	return filepath.Join(home, ".local", "bin", "difyctl")
}

// runDify mirrors scripts/bootstrap-dify.mjs: difyctl receives the JSON input
// document on stdin via `--input @-` and always gets `--json` for output.
func runDify(args []string, input any) (map[string]any, error) {
	commandArgs := append([]string{}, args...)
	var stdin string
	if input != nil {
		commandArgs = append(commandArgs, "--input", "@-")
		encoded, err := json.Marshal(input)
		if err != nil {
			return nil, err
		}
		stdin = string(encoded)
	}
	commandArgs = append(commandArgs, "--json")
	result, err := runCommand("", difyctlPath(), commandArgs, stdin, true)
	if err != nil {
		return nil, err
	}
	if result.Status != 0 {
		detail := result.Stderr
		if detail == "" {
			detail = result.Stdout
		}
		if detail == "" {
			detail = fmt.Sprintf("exit status %d", result.Status)
		}
		return nil, fmt.Errorf("difyctl %s failed\n%s", strings.Join(args, " "), strings.TrimSpace(detail))
	}
	stdout := strings.TrimSpace(result.Stdout)
	if stdout == "" {
		return map[string]any{}, nil
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(stdout), &parsed); err != nil {
		return nil, fmt.Errorf("difyctl %s returned non-JSON output: %.500s", strings.Join(args, " "), stdout)
	}
	return parsed, nil
}

func anySlice(value any) []any {
	if items, ok := value.([]any); ok {
		return items
	}
	return nil
}

func cmdBootstrapDify(args []string) {
	fs := flag.NewFlagSet("dify bootstrap", flag.ExitOnError)
	provider := fs.String("provider", "", "Dify model provider (default: langgenius/openai/openai)")
	model := fs.String("model", "", "model name (default: gpt-5-mini)")
	_ = fs.Parse(args)

	dslPath, err := writeDifyDsl(*provider, *model, "")
	if err != nil {
		fail(err.Error())
	}
	yamlBytes, err := os.ReadFile(dslPath)
	if err != nil {
		fail(err.Error())
	}
	yaml := string(yamlBytes)
	digest := dslDigest(yaml)
	versionName := "dsl-" + digest[:8]

	account, err := runDify([]string{"describe", "account"}, nil)
	if err != nil {
		fail(err.Error())
	}
	workspaceID := os.Getenv("DIFY_WORKSPACE_ID")
	if workspaceID == "" {
		workspaceID, _ = account["default_workspace_id"].(string)
	}
	if workspaceID == "" {
		if workspaces := anySlice(account["workspaces"]); len(workspaces) > 0 {
			if first, ok := workspaces[0].(map[string]any); ok {
				workspaceID, _ = first["id"].(string)
			}
		}
	}
	if workspaceID == "" {
		fail("No Dify workspace found for the logged-in account")
	}

	appsResult, err := runDify([]string{"get", "console_app"}, nil)
	if err != nil {
		fail(err.Error())
	}
	var matches []map[string]any
	for _, item := range anySlice(appsResult["data"]) {
		if app, ok := item.(map[string]any); ok && app["name"] == difyAppName {
			matches = append(matches, app)
		}
	}
	if len(matches) > 1 {
		fail(fmt.Sprintf("Multiple Dify apps named %s; refusing to choose one", difyAppName))
	}

	appID := ""
	created := false
	if len(matches) == 1 {
		appID, _ = matches[0]["id"].(string)
	}
	if appID == "" {
		result, err := runDify([]string{"create", "console_app", "advanced_chat"}, map[string]any{
			"workspace_id":    workspaceID,
			"name":            difyAppName,
			"description":     difyAppDescription,
			"icon":            "🤝",
			"icon_background": "#E0F2FE",
			"icon_type":       "emoji",
		})
		if err != nil {
			fail(err.Error())
		}
		for _, key := range []string{"id", "app_id"} {
			if value, ok := result[key].(string); ok && value != "" {
				appID = value
				break
			}
		}
		if appID == "" {
			if data, ok := result["data"].(map[string]any); ok {
				appID, _ = data["id"].(string)
			}
		}
		if appID == "" {
			fail(fmt.Sprintf("create app response did not include an id: %v", result))
		}
		created = true
	}

	beforeExport, err := runDify([]string{"export", "console_app", "dsl"}, map[string]any{"app_id": appID})
	if err != nil {
		fail(err.Error())
	}
	draftHash, _ := beforeExport["draft_hash"].(string)
	if draftHash == "" {
		fail("Dify draft export did not include draft_hash")
	}

	check, err := runDify([]string{"check", "console_app", "dsl"}, map[string]any{
		"app_id":       appID,
		"yaml_content": yaml,
	})
	if err != nil {
		fail(err.Error())
	}
	if check["valid"] != true {
		issues := check["issues"]
		if issues == nil {
			issues = check
		}
		fail(fmt.Sprintf("Dify DSL check failed: %v", issues))
	}

	imported, err := runDify([]string{"import", "console_app", "dsl"}, map[string]any{
		"app_id":       appID,
		"mode":         "yaml-content",
		"yaml_content": yaml,
		"draft_hash":   draftHash,
	})
	if err != nil {
		fail(err.Error())
	}
	if imported["status"] != "completed" {
		fail(fmt.Sprintf("Dify DSL import did not complete: %v", imported))
	}

	latestVersion, err := runDify([]string{"get", "console_app", "version"}, map[string]any{
		"app_id":     appID,
		"limit":      1,
		"named_only": true,
	})
	if err != nil {
		fail(err.Error())
	}
	latestName := ""
	for _, key := range []string{"data", "items", "versions"} {
		if rows := anySlice(latestVersion[key]); len(rows) > 0 {
			if first, ok := rows[0].(map[string]any); ok {
				latestName, _ = first["marked_name"].(string)
			}
			break
		}
	}

	publishAction := "skipped"
	var publishResult any
	if latestName != versionName {
		result, err := runDify([]string{"publish", "console_app"}, map[string]any{
			"app_id":         appID,
			"marked_name":    versionName,
			"marked_comment": "sha256:" + digest,
		})
		if err != nil {
			fail(err.Error())
		}
		publishResult = result
		publishAction = "published"
	}

	serviceAPI, err := runDify([]string{"set", "service_api"}, map[string]any{"app_id": appID, "enabled": true})
	if err != nil {
		fail(err.Error())
	}
	webappEnabled := os.Getenv("DIFY_WEBAPP_ENABLED") == "true"
	webapp, err := runDify([]string{"set", "webapp", "advanced_chat"}, map[string]any{"app_id": appID, "enabled": webappEnabled})
	if err != nil {
		fail(err.Error())
	}
	serviceAPIState, err := runDify([]string{"describe", "service_api"}, map[string]any{"app_id": appID})
	if err != nil {
		fail(err.Error())
	}
	webappState, err := runDify([]string{"describe", "webapp", "advanced_chat"}, map[string]any{"app_id": appID})
	if err != nil {
		fail(err.Error())
	}

	var serviceAPIOut any = serviceAPI
	if serviceAPIState["enabled"] == true {
		serviceAPIOut = serviceAPIState
	}
	webappEnabledOut := webappEnabled
	if value, ok := webappState["enabled"].(bool); ok {
		webappEnabledOut = value
	} else if value, ok := webapp["enabled"].(bool); ok {
		webappEnabledOut = value
	}

	summary := map[string]any{
		"ok": true,
		"app": map[string]any{
			"id":      appID,
			"name":    difyAppName,
			"created": created,
		},
		"dsl": map[string]any{
			"path":         dslPath,
			"sha256":       digest,
			"version_name": versionName,
			"check":        "valid",
			"import":       imported["status"],
		},
		"publish": map[string]any{
			"action": publishAction,
			"result": publishResult,
		},
		"service_api": serviceAPIOut,
		"webapp": map[string]any{
			"enabled": webappEnabledOut,
		},
		"manual_next_step": "difyctl does not expose Service API key management. Create/copy the app API key once in the Dify console, then set it as LOCAL_DIFY_API_KEY in ~/.config/fufu-enman/puller.env and restart the pull worker.",
	}
	encoded, _ := json.MarshalIndent(summary, "", "  ")
	fmt.Println(string(encoded))
}

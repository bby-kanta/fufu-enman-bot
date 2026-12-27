package cli

import (
	"crypto/sha256"
	"encoding/hex"
	"flag"
	"fmt"
	"os"
	"time"
)

// cmdDeployDify overwrites the existing live workflow app's draft with the
// locally built DSL and publishes it. Unlike bootstrap (first-time setup,
// which imports a brand-new app), deploy targets the already-configured app
// so the Service API key and puller configuration stay untouched. Defaults
// match the production self-hosted model because that is what this app runs.
func cmdDeployDify(args []string) {
	fs := flag.NewFlagSet("dify deploy", flag.ExitOnError)
	provider := fs.String("provider", "langgenius/ollama/ollama", "Dify model provider")
	model := fs.String("model", "swallow-qwen3:8b", "model name")
	appID := fs.String("app-id", os.Getenv("DIFY_APP_ID"), "existing app id to overwrite (or DIFY_APP_ID)")
	_ = fs.Parse(args)

	if *appID == "" {
		fail("--app-id or DIFY_APP_ID is required. Find it with: difyctl get console_app --json")
	}

	dslPath, err := writeDifyDsl(*provider, *model, "")
	if err != nil {
		fail(err.Error())
	}
	raw, err := os.ReadFile(dslPath)
	if err != nil {
		fail(fmt.Sprintf("reading built DSL: %s", err))
	}
	digestBytes := sha256.Sum256(raw)
	digest := hex.EncodeToString(digestBytes[:])

	exported, err := runDify([]string{"export", "console_app", "dsl"}, map[string]any{"app_id": *appID})
	if err != nil {
		fail(fmt.Sprintf("exporting current draft: %s", err))
	}
	draftHash, _ := exported["draft_hash"].(string)
	if draftHash == "" {
		fail("export did not return draft_hash")
	}

	imported, err := runDify([]string{"import", "console_app", "dsl"}, map[string]any{
		"app_id":       *appID,
		"draft_hash":   draftHash,
		"mode":         "yaml-content",
		"yaml_content": string(raw),
	})
	if err != nil {
		fail(fmt.Sprintf("import overwrite failed: %s", err))
	}
	if imported["status"] != "completed" {
		fail(fmt.Sprintf("import did not complete: %v", imported))
	}

	versionName := "dsl-" + digest[:8]
	if len(versionName) > 20 {
		versionName = versionName[:20]
	}
	published, err := runDify([]string{"publish", "console_app"}, map[string]any{
		"app_id":         *appID,
		"marked_name":    versionName,
		"marked_comment": fmt.Sprintf("sha256:%s deployed %s", digest, time.Now().UTC().Format(time.RFC3339)),
	})
	if err != nil {
		fail(fmt.Sprintf("publish failed: %s", err))
	}

	fmt.Printf("deployed and published app=%s version=%v dsl_sha256=%s\n", *appID, published["version_id"], digest[:12])
}

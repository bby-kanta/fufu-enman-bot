package cli

import (
	"flag"
	"fmt"
	"net/http"
	"os"
)

type lineTarget struct {
	ID         string `json:"id"`
	TargetID   string `json:"target_id"`
	Active     bool   `json:"active"`
	LastSeenAt string `json:"last_seen_at"`
}

func maskTargetID(value string) string {
	if len(value) <= 10 {
		return value
	}
	return value[:4] + "…" + value[len(value)-4:]
}

func listLineTargets() []lineTarget {
	status, body, err := centralRequest("GET", "/v1/central/line/targets", nil)
	if err != nil {
		fail(err.Error())
	}
	if status != http.StatusOK {
		fail(fmt.Sprintf("target list failed: HTTP %d %v", status, body))
	}
	targets := []lineTarget{}
	if raw, ok := body["targets"].([]any); ok {
		for _, item := range raw {
			if entry, ok := item.(map[string]any); ok {
				target := lineTarget{
					ID:       stringValue(entry["id"]),
					TargetID: stringValue(entry["target_id"]),
					Active:   entry["active"] == true,
				}
				target.LastSeenAt = stringValue(entry["last_seen_at"])
				targets = append(targets, target)
			}
		}
	}
	return targets
}

func stringValue(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	return ""
}

func printTargets(targets []lineTarget) {
	if len(targets) == 0 {
		fmt.Println("LINE group targets はまだありません。Botを夫婦グループへ追加し、グループで任意のメッセージを送ってください。")
		return
	}
	for _, target := range targets {
		state := "[inactive]"
		if target.Active {
			state = "[active]"
		}
		fmt.Printf("%s %s target=%s last_seen=%s\n", state, target.ID, maskTargetID(target.TargetID), target.LastSeenAt)
	}
}

func selectTarget(targets []lineTarget, id string, activeOnly bool) lineTarget {
	if id != "" {
		for _, target := range targets {
			if target.ID == id {
				return target
			}
		}
		fail("target not found: " + id)
	}
	var candidates []lineTarget
	for _, target := range targets {
		if !activeOnly || target.Active {
			candidates = append(candidates, target)
		}
	}
	if len(candidates) == 1 {
		return candidates[0]
	}
	fail("--id を指定してください。`fufu line list` で対象を確認できます。")
	return lineTarget{}
}

func cmdLine(args []string) {
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" || args[0] == "-h" {
		fmt.Print(`Usage:
  fufu line list
  fufu line activate [--id linetarget_...]
  fufu line deactivate [--id linetarget_...]
  fufu line test [--text "メッセージ"]
`)
		return
	}

	fs := flag.NewFlagSet("line", flag.ExitOnError)
	id := fs.String("id", "", "target id")
	text := fs.String("text", "", "message text")

	switch args[0] {
	case "list":
		printTargets(listLineTargets())
	case "activate", "deactivate":
		_ = fs.Parse(args[1:])
		target := selectTarget(listLineTargets(), *id, args[0] == "deactivate")
		status, body, err := centralRequest("POST", "/v1/central/line/targets/"+target.ID+"/"+args[0], nil)
		if err != nil {
			fail(err.Error())
		}
		if status != http.StatusOK {
			fail(fmt.Sprintf("%s failed: HTTP %d %v", args[0], status, body))
		}
		fmt.Printf("%sd: %s target=%s\n", args[0], target.ID, maskTargetID(target.TargetID))
	case "test":
		_ = fs.Parse(args[1:])
		message := *text
		if message == "" {
			message = "LINE通知テストです。夫婦共有Botからの投稿設定ができました。"
		}
		status, body, err := centralRequest("POST", "/v1/central/line/test", map[string]string{"text": message})
		if err != nil {
			fail(err.Error())
		}
		if status != http.StatusOK {
			fail(fmt.Sprintf("test push failed: HTTP %d %v", status, body))
		}
		fmt.Println("LINE test push sent.")
	default:
		fmt.Fprintf(os.Stderr, "unknown command: %s\n", args[0])
		os.Exit(1)
	}
}

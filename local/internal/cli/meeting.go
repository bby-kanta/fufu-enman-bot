package cli

import (
	"flag"
	"fmt"
	"net/http"
	"os"
)

func centralPost(path string, body map[string]any) map[string]any {
	status, parsed, err := centralRequest("POST", path, body)
	if err != nil {
		fail(err.Error())
	}
	if status != http.StatusOK {
		fail(fmt.Sprintf("request failed: HTTP %d %v", status, parsed))
	}
	return parsed
}

func printLineNotification(body map[string]any) {
	value, ok := body["line_notification"].(map[string]any)
	if !ok {
		return
	}
	if value["sent"] == true {
		fmt.Println("LINE notification: sent")
	} else {
		reason := "unknown"
		if text, ok := value["reason"].(string); ok && text != "" {
			reason = text
		}
		fmt.Printf("LINE notification: not sent (%s)\n", reason)
	}
}

func cmdMeeting(args []string) {
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" || args[0] == "-h" {
		fmt.Print(`Usage:
  fufu meeting agenda [--month YYYY-MM] [--query "追加指示"]
  fufu meeting chat --task facilitate --query "メッセージ" [--month YYYY-MM] [--conversation-id id]
  fufu meeting summarize --conversation-id id [--month YYYY-MM]
`)
		return
	}

	fs := flag.NewFlagSet("meeting", flag.ExitOnError)
	month := fs.String("month", "", "YYYY-MM")
	query := fs.String("query", "", "query text")
	task := fs.String("task", "", "task type")
	conversationID := fs.String("conversation-id", "", "conversation id")

	switch args[0] {
	case "agenda":
		_ = fs.Parse(args[1:])
		text := *query
		if text == "" {
			text = "今月の承認済み議題から、夫婦ミーティングのアジェンダを日本語で作ってください。"
		}
		body := map[string]any{"task": "agenda", "query": text}
		if *month != "" {
			body["month"] = *month
		}
		result := centralPost("/v1/central/dify/chat", body)
		fmt.Println(stringValue(result["answer"]))
		fmt.Printf("conversation_id: %s\n", stringValue(result["conversation_id"]))
		fmt.Printf("topic_count: %v\n", result["topic_count"])
		printLineNotification(result)
	case "chat":
		_ = fs.Parse(args[1:])
		if *task != "agenda" && *task != "facilitate" && *task != "summarize_agreements" {
			fail("--task must be agenda, facilitate, or summarize_agreements")
		}
		if *query == "" {
			fail("--query is required")
		}
		body := map[string]any{"task": *task, "query": *query}
		if *month != "" {
			body["month"] = *month
		}
		if *conversationID != "" {
			body["conversation_id"] = *conversationID
		}
		result := centralPost("/v1/central/dify/chat", body)
		fmt.Println(stringValue(result["answer"]))
		fmt.Printf("conversation_id: %s\n", stringValue(result["conversation_id"]))
		fmt.Printf("topic_count: %v\n", result["topic_count"])
		printLineNotification(result)
	case "summarize":
		_ = fs.Parse(args[1:])
		if *conversationID == "" {
			fail("--conversation-id is required")
		}
		body := map[string]any{"conversation_id": *conversationID}
		if *month != "" {
			body["month"] = *month
		}
		result := centralPost("/v1/central/meetings/summarize", body)
		fmt.Printf("imported_count: %v\n", result["imported_count"])
		deferredCount := 0
		if deferred, ok := result["deferred"].([]any); ok {
			deferredCount = len(deferred)
		}
		fmt.Printf("deferred_count: %d\n", deferredCount)
		if items, ok := result["action_items"].([]any); ok {
			for _, item := range items {
				entry, ok := item.(map[string]any)
				if !ok {
					continue
				}
				due := ""
				if date := stringValue(entry["due_date"]); date != "" {
					due = fmt.Sprintf(" (due %s)", date)
				}
				fmt.Printf("- [%s] %s: %s%s\n", stringValue(entry["assignee_role"]), stringValue(entry["topic"]), stringValue(entry["decision"]), due)
			}
		}
		printLineNotification(result)
	default:
		fmt.Fprintf(os.Stderr, "unknown command: %s\n", args[0])
		os.Exit(1)
	}
}

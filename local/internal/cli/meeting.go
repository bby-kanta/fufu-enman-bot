package cli

import (
	"flag"
	"fmt"
	"net/http"
	"os"
	"time"
)

func enqueueJob(body map[string]any) string {
	status, parsed, err := centralRequest("POST", "/v1/central/jobs", body)
	if err != nil {
		fail(err.Error())
	}
	if status != http.StatusCreated {
		fail(fmt.Sprintf("enqueue failed: HTTP %d %v", status, parsed))
	}
	jobID := stringValue(parsed["job_id"])
	if jobID == "" {
		fail(fmt.Sprintf("enqueue response did not include job_id: %v", parsed))
	}
	return jobID
}

func fetchJob(jobID string) (int, map[string]any, error) {
	return centralRequest("GET", "/v1/central/jobs/"+jobID, nil)
}

// pollJob waits until the job reaches a terminal state and returns its final
// status document. It exits the process on failure or timeout.
func pollJob(jobID string, timeoutSeconds int) map[string]any {
	deadline := time.Now().Add(time.Duration(timeoutSeconds) * time.Second)
	started := time.Now()
	lastStatus := ""
	for {
		status, body, err := fetchJob(jobID)
		if err != nil {
			fail(err.Error())
		}
		if status != http.StatusOK {
			fail(fmt.Sprintf("job status failed: HTTP %d %v", status, body))
		}
		jobStatus := stringValue(body["status"])
		switch jobStatus {
		case "completed":
			fmt.Printf("\rcompleted in %s                    \n", time.Since(started).Round(time.Second))
			return body
		case "failed":
			fmt.Println()
			fail(fmt.Sprintf("job failed: %s", stringValue(body["error"])))
		}
		if time.Now().After(deadline) {
			fmt.Println()
			fail(fmt.Sprintf("timeout after %ds waiting for job %s (status: %s)", timeoutSeconds, jobID, jobStatus))
		}
		if jobStatus != lastStatus {
			fmt.Printf("\njob %s: %s", jobID, jobStatus)
			lastStatus = jobStatus
		} else {
			fmt.Print(".")
		}
		time.Sleep(5 * time.Second)
	}
}

func printChatResult(body map[string]any) {
	fmt.Println(stringValue(body["answer"]))
	fmt.Printf("conversation_id: %s\n", stringValue(body["conversation_id"]))
	fmt.Printf("topic_count: %v\n", body["topic_count"])
	fmt.Println("LINE notification: posted automatically on completion when a group is active")
}

func cmdMeeting(args []string) {
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" || args[0] == "-h" {
		fmt.Print(`Usage:
  fufu meeting agenda [--month YYYY-MM] [--query "追加指示"] [--timeout 600]
  fufu meeting chat --task facilitate --query "メッセージ" [--month YYYY-MM] [--conversation-id id] [--timeout 600]
  fufu meeting summarize --conversation-id id [--month YYYY-MM] [--timeout 600]

Jobs are enqueued centrally and executed by the pull worker on the Mac.
This command polls until the job completes (usually a few minutes).
`)
		return
	}

	fs := flag.NewFlagSet("meeting", flag.ExitOnError)
	month := fs.String("month", "", "YYYY-MM")
	query := fs.String("query", "", "query text")
	task := fs.String("task", "", "task type")
	conversationID := fs.String("conversation-id", "", "conversation id")
	timeout := fs.Int("timeout", 600, "seconds to wait for completion")

	switch args[0] {
	case "agenda":
		_ = fs.Parse(args[1:])
		body := map[string]any{"task": "agenda"}
		if *query != "" {
			body["query"] = *query
		}
		if *month != "" {
			body["month"] = *month
		}
		jobID := enqueueJob(body)
		printChatResult(pollJob(jobID, *timeout))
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
		jobID := enqueueJob(body)
		printChatResult(pollJob(jobID, *timeout))
	case "summarize":
		_ = fs.Parse(args[1:])
		if *conversationID == "" {
			fail("--conversation-id is required")
		}
		body := map[string]any{"task": "summarize_agreements", "conversation_id": *conversationID}
		if *month != "" {
			body["month"] = *month
		}
		jobID := enqueueJob(body)
		result := pollJob(jobID, *timeout)

		postprocess, ok := result["postprocess"].(map[string]any)
		if !ok {
			fail("job completed but postprocess result is missing")
		}
		if errValue := stringValue(postprocess["error"]); errValue != "" {
			fail(fmt.Sprintf("summary post-processing failed: %s (the LLM answer is stored in the job but no action items were imported)", errValue))
		}
		fmt.Printf("imported_count: %v\n", postprocess["imported_count"])
		deferredCount := 0
		if deferred, ok := postprocess["deferred"].([]any); ok {
			deferredCount = len(deferred)
		}
		fmt.Printf("deferred_count: %d\n", deferredCount)
		if items, ok := postprocess["action_items"].([]any); ok {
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
		fmt.Println("LINE notification: posted automatically on completion when a group is active")
	default:
		fmt.Fprintf(os.Stderr, "unknown command: %s\n", args[0])
		os.Exit(1)
	}
}

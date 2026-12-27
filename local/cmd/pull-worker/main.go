// Command pull-worker claims dify_jobs from the central Workers API, runs
// them against the local Dify CE instance, and reports results back. It is
// the Go replacement for scripts/pull-worker.mjs and runs as a launchd
// agent on the Mac that hosts Dify/Ollama. Uses only the standard library.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type config struct {
	centralAPIURL    string
	centralAPIKey    string
	localDifyBaseURL string
	localDifyAPIKey  string
	idleSleep        time.Duration
	errorSleep       time.Duration
	difyTimeout      time.Duration
}

type job struct {
	ID             string  `json:"id"`
	Task           string  `json:"task"`
	Month          string  `json:"month"`
	TopicsJSON     string  `json:"topics_json"`
	Query          string  `json:"query"`
	ConversationID *string `json:"conversation_id"`
	Attempts       int     `json:"attempts"`
}

type claimResponse struct {
	Job *job `json:"job"`
}

func loadEnvFile(path string) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		if _, exists := os.LookupEnv(key); !exists {
			os.Setenv(key, value)
		}
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func durationEnv(key string, fallbackMs int) time.Duration {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return time.Duration(n) * time.Millisecond
		}
	}
	return time.Duration(fallbackMs) * time.Millisecond
}

func loadConfig() (config, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return config{}, fmt.Errorf("resolving home dir: %w", err)
	}
	envFile := envOr("PULLER_ENV_FILE", filepath.Join(home, ".config", "fufu-enman", "puller.env"))
	loadEnvFile(envFile)

	cfg := config{
		centralAPIURL:    strings.TrimRight(os.Getenv("CENTRAL_API_URL"), "/"),
		centralAPIKey:    os.Getenv("CENTRAL_API_KEY"),
		localDifyBaseURL: strings.TrimRight(envOr("LOCAL_DIFY_BASE_URL", "http://localhost:8080/v1"), "/"),
		localDifyAPIKey:  os.Getenv("LOCAL_DIFY_API_KEY"),
		idleSleep:        durationEnv("POLL_INTERVAL_MS", 30000),
		errorSleep:       60 * time.Second,
		difyTimeout:      durationEnv("DIFY_TIMEOUT_MS", 600000),
	}
	if cfg.centralAPIURL == "" || cfg.centralAPIKey == "" || cfg.localDifyAPIKey == "" {
		return config{}, fmt.Errorf("missing required config: CENTRAL_API_URL, CENTRAL_API_KEY, LOCAL_DIFY_API_KEY")
	}
	return cfg, nil
}

func centralPost(cfg config, client *http.Client, path string, payload any, out any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("encoding payload: %w", err)
	}
	req, err := http.NewRequest(http.MethodPost, cfg.centralAPIURL+path, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("building request: %w", err)
	}
	req.Header.Set("authorization", "Bearer "+cfg.centralAPIKey)
	req.Header.Set("content-type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("central API %s: %w", path, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 200))
		return fmt.Errorf("central API %s returned HTTP %d: %s", path, resp.StatusCode, string(snippet))
	}
	if out != nil {
		if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
			return fmt.Errorf("decoding central response: %w", err)
		}
	}
	return nil
}

func runJobOnLocalDify(cfg config, j *job) (answer string, conversationID string, messageID string, err error) {
	conversationIDValue := ""
	if j.ConversationID != nil {
		conversationIDValue = *j.ConversationID
	}
	payload := map[string]any{
		"inputs": map[string]string{
			"task":        j.Task,
			"month":       j.Month,
			"topics_json": j.TopicsJSON,
		},
		"query":           j.Query,
		"response_mode":   "blocking",
		"conversation_id": conversationIDValue,
		"user":            "fufu-enman-couple",
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", "", "", fmt.Errorf("encoding dify payload: %w", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), cfg.difyTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.localDifyBaseURL+"/chat-messages", bytes.NewReader(body))
	if err != nil {
		return "", "", "", fmt.Errorf("building dify request: %w", err)
	}
	req.Header.Set("authorization", "Bearer "+cfg.localDifyAPIKey)
	req.Header.Set("content-type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", "", "", fmt.Errorf("local dify call: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 200))
		return "", "", "", fmt.Errorf("local dify returned HTTP %d: %s", resp.StatusCode, string(snippet))
	}
	var decoded struct {
		Answer         string `json:"answer"`
		ConversationID string `json:"conversation_id"`
		MessageID      string `json:"message_id"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		return "", "", "", fmt.Errorf("decoding dify response: %w", err)
	}
	if decoded.Answer == "" {
		return "", "", "", fmt.Errorf("local dify response did not include answer")
	}
	return decoded.Answer, decoded.ConversationID, decoded.MessageID, nil
}

func processJob(cfg config, client *http.Client, j *job) {
	log.Printf("job claimed id=%s task=%s month=%s attempts=%d", j.ID, j.Task, j.Month, j.Attempts)
	answer, conversationID, messageID, err := runJobOnLocalDify(cfg, j)
	if err != nil {
		message := err.Error()
		if len(message) > 400 {
			message = message[:400]
		}
		log.Printf("job failed, reporting id=%s error=%s", j.ID, message)
		failPayload := map[string]string{"error": message}
		if reportErr := centralPost(cfg, client, "/v1/central/jobs/"+j.ID+"/fail", failPayload, nil); reportErr != nil {
			log.Printf("failed to report job failure id=%s error=%v", j.ID, reportErr)
		}
		return
	}
	completePayload := map[string]string{"answer": answer}
	if conversationID != "" {
		completePayload["conversation_id"] = conversationID
	}
	if messageID != "" {
		completePayload["message_id"] = messageID
	}
	if err := centralPost(cfg, client, "/v1/central/jobs/"+j.ID+"/complete", completePayload, nil); err != nil {
		log.Printf("failed to report completion id=%s error=%v", j.ID, err)
		return
	}
	log.Printf("job completed id=%s", j.ID)
}

func main() {
	log.SetFlags(log.LstdFlags | log.LUTC)
	cfg, err := loadConfig()
	if err != nil {
		log.Fatalf("config error: %v", err)
	}
	client := &http.Client{Timeout: 30 * time.Second}
	log.Printf("pull worker started central=%s dify=%s idle=%s", cfg.centralAPIURL, cfg.localDifyBaseURL, cfg.idleSleep)
	var lastHeartbeat time.Time
	consecutiveErrors := 0
	for {
		var claimed claimResponse
		err := centralPost(cfg, client, "/v1/central/jobs/claim", map[string]any{}, &claimed)
		if err != nil {
			consecutiveErrors++
			log.Printf("claim cycle error: %v", err)
			time.Sleep(cfg.errorSleep)
			continue
		}
		if consecutiveErrors > 0 {
			log.Printf("claim cycle recovered after %d consecutive errors", consecutiveErrors)
			consecutiveErrors = 0
		}
		if time.Since(lastHeartbeat) >= 10*time.Minute {
			log.Printf("heartbeat: central poll healthy")
			lastHeartbeat = time.Now()
		}
		if claimed.Job == nil {
			time.Sleep(cfg.idleSleep)
			continue
		}
		processJob(cfg, client, claimed.Job)
	}
}

package cli

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

const defaultPublicURL = "https://fufu-enman-api.kan-kan19980928.workers.dev"

func publicURL() string {
	if value := os.Getenv("PUBLIC_URL"); value != "" {
		return strings.TrimSuffix(value, "/")
	}
	if config, err := readWranglerConfig(); err == nil {
		if value := config.Vars["PUBLIC_URL"]; value != "" {
			return strings.TrimSuffix(value, "/")
		}
	}
	return defaultPublicURL
}

func centralAPIKey() string {
	if value := os.Getenv("CENTRAL_API_KEY"); value != "" {
		return value
	}
	devVars, _ := readDevVars()
	return devVars["CENTRAL_API_KEY"]
}

var centralHTTPClient = &http.Client{Timeout: 10 * time.Minute}

func centralRequest(method, path string, body any) (int, map[string]any, error) {
	key := centralAPIKey()
	if key == "" {
		return 0, nil, fmt.Errorf("CENTRAL_API_KEY がありません。環境変数または cloudflare/.dev.vars に設定してください。値は出力しないでください")
	}
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		reader = bytes.NewReader(encoded)
	}
	url := publicURL() + path
	request, err := http.NewRequest(method, url, reader)
	if err != nil {
		return 0, nil, err
	}
	request.Header.Set("authorization", "Bearer "+key)
	if body != nil {
		request.Header.Set("content-type", "application/json")
	}
	response, err := centralHTTPClient.Do(request)
	if err != nil {
		return 0, nil, fmt.Errorf("request to %s failed: %w", url, err)
	}
	defer response.Body.Close()
	responseBytes, err := io.ReadAll(response.Body)
	if err != nil {
		return 0, nil, err
	}
	parsed := map[string]any{}
	if len(responseBytes) > 0 {
		if err := json.Unmarshal(responseBytes, &parsed); err != nil {
			parsed = map[string]any{"raw": string(responseBytes)}
		}
	}
	return response.StatusCode, parsed, nil
}

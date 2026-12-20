package cli

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
)

type smokeCheck struct {
	name   string
	ok     bool
	detail string
}

func smokeFetch(client *http.Client, baseURL, path, authToken string) (int, string, error) {
	request, err := http.NewRequest("GET", baseURL+path, nil)
	if err != nil {
		return 0, "", err
	}
	request.Header.Set("user-agent", "fufu-enman-smoke/0.2")
	if authToken != "" {
		request.Header.Set("authorization", "Bearer "+authToken)
	}
	response, err := client.Do(request)
	if err != nil {
		return 0, "", err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		return 0, "", err
	}
	return response.StatusCode, string(body), nil
}

func cmdSmoke(args []string) {
	if runSmokeInline() {
		os.Exit(1)
	}
}

// runSmokeInline executes the remote smoke checks in-process and returns true
// when any check failed. It is also called by the cloudflare bootstrap flow.
func runSmokeInline() bool {
	config, err := readWranglerConfig()
	if err != nil {
		fail(err.Error())
	}
	baseURL := publicURL()
	if config.Vars["PUBLIC_URL"] == "" || strings.Contains(baseURL, "example.com") {
		if os.Getenv("PUBLIC_URL") == "" {
			fmt.Fprintln(os.Stderr, "PUBLIC_URL is not configured in wrangler.jsonc")
			os.Exit(2)
		}
	}

	var checks []smokeCheck
	failed := false
	check := func(name string, ok bool, detail string) {
		checks = append(checks, smokeCheck{name, ok, detail})
		if !ok {
			failed = true
			fmt.Fprintf(os.Stderr, "FAIL %s%s\n", name, detailSuffix(detail))
		} else {
			fmt.Printf("ok   %s\n", name)
		}
	}

	client := &http.Client{}

	status, text, err := smokeFetch(client, baseURL, "/health", "")
	if err != nil {
		fail(err.Error())
	}
	check("health endpoint status", status == 200, fmt.Sprintf("status=%d", status))
	if status == 200 {
		var body map[string]any
		_ = json.Unmarshal([]byte(text), &body)
		check("health endpoint body", body["ok"] == true && body["service"] == config.Name, "")
	}

	status, text, err = smokeFetch(client, baseURL, "/openapi.json", "")
	if err != nil {
		fail(err.Error())
	}
	check("openapi endpoint status", status == 200, fmt.Sprintf("status=%d", status))
	if status == 200 {
		var body struct {
			Servers []struct {
				URL string `json:"url"`
			} `json:"servers"`
			Paths map[string]any `json:"paths"`
		}
		_ = json.Unmarshal([]byte(text), &body)
		serverURL := "missing"
		if len(body.Servers) > 0 {
			serverURL = body.Servers[0].URL
		}
		check("openapi server url", serverURL == baseURL, serverURL)
		_, hasWhoami := body.Paths["/v1/whoami"]
		check("openapi exposes whoami", hasWhoami, "")
		exposesApproval := false
		for path := range body.Paths {
			if strings.HasPrefix(path, "/approve/") {
				exposesApproval = true
			}
		}
		check("openapi does not expose approval mutation", !exposesApproval, "")
	}

	status, text, err = smokeFetch(client, baseURL, "/llms.txt", "")
	if err != nil {
		fail(err.Error())
	}
	check("llms.txt endpoint status", status == 200, fmt.Sprintf("status=%d", status))
	check("llms.txt prohibits automated approval", strings.Contains(text, "Do not call, automate, or assist submission of the approval URL"), "")

	for _, pair := range [][2]string{{"wife", "WIFE_CONNECTOR_TOKEN"}, {"husband", "HUSBAND_CONNECTOR_TOKEN"}} {
		role, envName := pair[0], pair[1]
		token := os.Getenv(envName)
		if token == "" {
			fmt.Printf("skip %s whoami (%s not set)\n", role, envName)
			continue
		}
		status, text, err := smokeFetch(client, baseURL, "/v1/whoami", token)
		if err != nil {
			fail(err.Error())
		}
		check(role+" whoami status", status == 200, fmt.Sprintf("status=%d", status))
		if status == 200 {
			var body map[string]any
			_ = json.Unmarshal([]byte(text), &body)
			check(role+" whoami role", body["role"] == role, fmt.Sprintf("%v", body["role"]))
			check(role+" whoami does not leak token", !strings.Contains(text, token), "")
		}
	}

	if centralKey := centralAPIKey(); centralKey != "" {
		status, text, err := smokeFetch(client, baseURL, "/v1/central/shared-topics", centralKey)
		if err != nil {
			fail(err.Error())
		}
		check("central list status", status == 200, fmt.Sprintf("status=%d", status))
		if status == 200 {
			var body struct {
				Privacy map[string]any `json:"privacy"`
			}
			_ = json.Unmarshal([]byte(text), &body)
			check("central list is approved-only", body.Privacy["approved_only"] == true, "")
			check("central response omits pending flag", body.Privacy["includes_pending_topics"] == false, "")
		}
	} else {
		fmt.Println("skip central shared-topics (CENTRAL_API_KEY not set)")
	}

	if !failed {
		fmt.Printf("remote smoke ok: %s\n", baseURL)
	}
	return failed
}

func detailSuffix(detail string) string {
	if detail == "" {
		return ""
	}
	return ": " + detail
}

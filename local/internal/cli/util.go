// Package cli implements the fufu operations CLI that replaces the former
// Node.js scripts. All commands run locally on the operator's Mac and talk
// to wrangler, difyctl, the central Workers API, or local services.
package cli

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

// repoRoot walks up from the working directory until it finds the repository
// root, identified by cloudflare/wrangler.jsonc.
func repoRoot() (string, error) {
	dir, err := os.Getwd()
	if err != nil {
		return "", err
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, "cloudflare", "wrangler.jsonc")); err == nil {
			return dir, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", fmt.Errorf("repository root not found (looked for cloudflare/wrangler.jsonc); run from inside the fufu-enman-bot repo")
		}
		dir = parent
	}
}

func cloudflareDir() (string, error) {
	root, err := repoRoot()
	if err != nil {
		return "", err
	}
	return filepath.Join(root, "cloudflare"), nil
}

// stripJSONCComments removes // and block comments plus trailing commas so
// wrangler.jsonc can be parsed as plain JSON.
func stripJSONCComments(text string) string {
	var out strings.Builder
	inString, escaped, inLine, inBlock := false, false, false, false
	for i := 0; i < len(text); i++ {
		char := text[i]
		var next byte
		if i+1 < len(text) {
			next = text[i+1]
		}
		switch {
		case inLine:
			if char == '\n' {
				inLine = false
				out.WriteByte(char)
			}
			continue
		case inBlock:
			if char == '*' && next == '/' {
				inBlock = false
				i++
			}
			continue
		case inString:
			out.WriteByte(char)
			switch {
			case escaped:
				escaped = false
			case char == '\\':
				escaped = true
			case char == '"':
				inString = false
			}
			continue
		case char == '"':
			inString = true
			out.WriteByte(char)
			continue
		case char == '/' && next == '/':
			inLine = true
			i++
			continue
		case char == '/' && next == '*':
			inBlock = true
			i++
			continue
		}
		out.WriteByte(char)
	}
	trailingComma := regexp.MustCompile(`,\s*([}\]])`)
	return trailingComma.ReplaceAllString(out.String(), "$1")
}

type wranglerConfig struct {
	Name        string `json:"name"`
	AccountID   string `json:"account_id"`
	D1Databases []struct {
		Binding      string `json:"binding"`
		DatabaseName string `json:"database_name"`
		DatabaseID   string `json:"database_id"`
	} `json:"d1_databases"`
	Vars    map[string]string `json:"vars"`
	Secrets struct {
		Required []string `json:"required"`
	} `json:"secrets"`
}

func wranglerConfigPath() (string, error) {
	dir, err := cloudflareDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "wrangler.jsonc"), nil
}

func readWranglerConfig() (wranglerConfig, error) {
	path, err := wranglerConfigPath()
	if err != nil {
		return wranglerConfig{}, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return wranglerConfig{}, fmt.Errorf("reading wrangler.jsonc: %w", err)
	}
	var config wranglerConfig
	if err := json.Unmarshal([]byte(stripJSONCComments(string(raw))), &config); err != nil {
		return wranglerConfig{}, fmt.Errorf("parsing wrangler.jsonc: %w", err)
	}
	return config, nil
}

func replaceConfigStringValue(key, value string) error {
	path, err := wranglerConfigPath()
	if err != nil {
		return err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	pattern := regexp.MustCompile(`("` + regexp.QuoteMeta(key) + `"\s*:\s*")([^"]*)(")`)
	if !pattern.Match(raw) {
		return fmt.Errorf("could not find string config value %q in wrangler.jsonc", key)
	}
	updated := pattern.ReplaceAll(raw, []byte(`${1}`+value+`${3}`))
	return os.WriteFile(path, updated, 0o644)
}

type commandResult struct {
	Status int
	Stdout string
	Stderr string
	Output string
}

func runCommand(dir, command string, args []string, input string, allowFailure bool) (commandResult, error) {
	cmd := exec.Command(command, args...)
	cmd.Dir = dir
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if input != "" {
		cmd.Stdin = strings.NewReader(input)
	}
	err := cmd.Run()
	status := 0
	if err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok {
			status = exitErr.ExitCode()
		} else {
			return commandResult{}, fmt.Errorf("running %s: %w", command, err)
		}
	}
	output := strings.TrimSpace(stdout.String() + "\n" + stderr.String())
	result := commandResult{Status: status, Stdout: stdout.String(), Stderr: stderr.String(), Output: output}
	if status != 0 && !allowFailure {
		return result, fmt.Errorf("command failed: %s %s\n%s", command, strings.Join(args, " "), output)
	}
	return result, nil
}

func runWrangler(args []string, allowFailure bool) (commandResult, error) {
	dir, err := cloudflareDir()
	if err != nil {
		return commandResult{}, err
	}
	return runCommand(dir, "npx", append([]string{"wrangler"}, args...), "", allowFailure)
}

func runWranglerInherit(args []string) error {
	dir, err := cloudflareDir()
	if err != nil {
		return err
	}
	cmd := exec.Command("npx", append([]string{"wrangler"}, args...)...)
	cmd.Dir = dir
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.Stdin = os.Stdin
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("wrangler %s: %w", strings.Join(args, " "), err)
	}
	return nil
}

// parseJSONOutput scans command output for the first JSON value, tolerating
// non-JSON noise wrangler prints around it.
func parseJSONOutput(text string, out any) error {
	trimmed := strings.TrimSpace(text)
	arrayIndex := strings.Index(trimmed, "[")
	objectIndex := strings.Index(trimmed, "{")
	start := -1
	switch {
	case arrayIndex >= 0 && objectIndex >= 0:
		start = min(arrayIndex, objectIndex)
	case arrayIndex >= 0:
		start = arrayIndex
	case objectIndex >= 0:
		start = objectIndex
	}
	if start < 0 {
		return fmt.Errorf("no JSON found in command output")
	}
	return json.Unmarshal([]byte(trimmed[start:]), out)
}

func tailLines(text string, count int) string {
	var lines []string
	for _, line := range strings.Split(strings.TrimSpace(text), "\n") {
		if strings.TrimSpace(line) != "" {
			lines = append(lines, line)
		}
	}
	if len(lines) > count {
		lines = lines[len(lines)-count:]
	}
	return strings.Join(lines, "\n")
}

func readDevVars() (map[string]string, error) {
	dir, err := cloudflareDir()
	if err != nil {
		return nil, err
	}
	values := map[string]string{}
	raw, err := os.ReadFile(filepath.Join(dir, ".dev.vars"))
	if err != nil {
		return values, nil
	}
	for _, line := range strings.Split(string(raw), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		key, value, ok := strings.Cut(trimmed, "=")
		if !ok {
			continue
		}
		values[strings.TrimSpace(key)] = strings.TrimSpace(value)
	}
	return values, nil
}

func fail(message string) {
	fmt.Fprintf(os.Stderr, "\nERROR: %s\n", message)
	os.Exit(1)
}

func step(message string) {
	fmt.Printf("\n==> %s\n", message)
}

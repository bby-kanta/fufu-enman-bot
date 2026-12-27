package cli

import (
	"fmt"
	"os"
)

const usage = `fufu — operations CLI for fufu-enman-bot

Usage:
  fufu <group> <command> [flags]

Cloudflare / Workers:
  cloudflare bootstrap              provision D1, secrets, deploy, smoke test
  smoke                             remote API smoke test
  seed-local                        insert dev users+tokens into local D1
  token create --role wife|husband  issue a connector token
  token revoke --role wife|husband  revoke active connector tokens

Dify:
  dify build-dsl [--provider X] [--model Y] [--out path]
  dify bootstrap                    import DSL, publish, enable service API
  dify deploy [--app-id X]          overwrite existing app draft with built DSL and publish
  dify quality [--model X]          Ollama quality harness

LINE / meetings (central API):
  line list|activate|deactivate|test
  meeting agenda|chat|summarize

Run a command without arguments for its detailed usage.
`

// Run dispatches the CLI. Returns the process exit code.
func Run(args []string) int {
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" || args[0] == "-h" {
		fmt.Print(usage)
		return 0
	}
	group := args[0]
	rest := args[1:]

	switch group {
	case "cloudflare":
		if len(rest) == 0 || rest[0] != "bootstrap" {
			fmt.Fprintln(os.Stderr, "usage: fufu cloudflare bootstrap")
			return 2
		}
		cmdBootstrapCloudflare(rest[1:])
	case "smoke":
		cmdSmoke(rest)
	case "seed-local":
		cmdSeedLocal(rest)
	case "token":
		cmdToken(rest)
	case "dify":
		if len(rest) == 0 {
			fmt.Fprintln(os.Stderr, "usage: fufu dify build-dsl|bootstrap|deploy|quality")
			return 2
		}
		switch rest[0] {
		case "build-dsl":
			cmdBuildDSL(rest[1:])
		case "bootstrap":
			cmdBootstrapDify(rest[1:])
		case "deploy":
			cmdDeployDify(rest[1:])
		case "quality":
			cmdQuality(rest[1:])
		default:
			fmt.Fprintf(os.Stderr, "unknown dify command: %s\n", rest[0])
			return 2
		}
	case "line":
		cmdLine(rest)
	case "meeting":
		cmdMeeting(rest)
	default:
		fmt.Fprintf(os.Stderr, "unknown command group: %s\n\n", group)
		fmt.Fprint(os.Stderr, usage)
		return 2
	}
	return 0
}

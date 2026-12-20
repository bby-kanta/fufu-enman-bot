package main

import (
	"os"

	"github.com/bby-kanta/fufu-enman-bot/local/internal/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:]))
}

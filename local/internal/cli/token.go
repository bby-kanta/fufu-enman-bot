package cli

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
)

func randomBase64URL(byteCount int) string {
	buf := make([]byte, byteCount)
	if _, err := rand.Read(buf); err != nil {
		fail(fmt.Sprintf("generating random bytes: %s", err))
	}
	return base64.RawURLEncoding.EncodeToString(buf)
}

func sha256Hex(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

func sqlString(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "''") + "'"
}

func tokenUsage() {
	fmt.Fprint(os.Stderr, `Usage:
  fufu token create --role wife [--name 妻] [--local|--remote] [--db fufu-enman-db]
  fufu token revoke --role wife [--local|--remote] [--db fufu-enman-db]
`)
	os.Exit(2)
}

func runD1ExecuteInherit(db, mode, sql string) error {
	dir, err := cloudflareDir()
	if err != nil {
		return err
	}
	cmd := exec.Command("npx", "wrangler", "d1", "execute", db, mode, "--command", sql)
	cmd.Dir = dir
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("wrangler d1 execute: %w", err)
	}
	return nil
}

func cmdToken(args []string) {
	if len(args) == 0 {
		tokenUsage()
	}
	fs := flag.NewFlagSet("token", flag.ExitOnError)
	role := fs.String("role", "", "wife or husband")
	name := fs.String("name", "", "display name")
	db := fs.String("db", "fufu-enman-db", "D1 database name")
	local := fs.Bool("local", false, "apply to local D1")
	remote := fs.Bool("remote", false, "apply to remote D1")
	_ = fs.Parse(args[1:])

	if *role != "wife" && *role != "husband" {
		tokenUsage()
	}
	if *local && *remote {
		tokenUsage()
	}
	displayName := *name
	if displayName == "" {
		if *role == "wife" {
			displayName = "妻"
		} else {
			displayName = "夫"
		}
	}

	switch args[0] {
	case "create":
		cmdTokenCreate(*role, displayName, *db, *local, *remote)
	case "revoke":
		cmdTokenRevoke(*role, *db, *local, *remote)
	default:
		tokenUsage()
	}
}

func cmdTokenCreate(role, displayName, db string, local, remote bool) {
	token := "feb_" + randomBase64URL(32)
	tokenHash := sha256Hex(token)
	tokenID := "ctoken_" + randomBase64URL(12)
	userID := "user_" + role
	now := time.Now().Unix()

	sql := fmt.Sprintf(`
INSERT INTO users (id, role, display_name, created_at, updated_at)
VALUES (%s, %s, %s, %d, %d)
ON CONFLICT(role) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at;
INSERT INTO connector_tokens (id, user_id, token_hash, label, created_at)
VALUES (%s, %s, %s, %s, %d);`,
		sqlString(userID), sqlString(role), sqlString(displayName), now, now,
		sqlString(tokenID), sqlString(userID), sqlString(tokenHash), sqlString("Muse "+displayName), now,
	)
	sql = strings.TrimSpace(sql)

	if local || remote {
		mode := "--remote"
		if local {
			mode = "--local"
		}
		if err := runD1ExecuteInherit(db, mode, sql); err != nil {
			fail(err.Error())
		}
		fmt.Fprintf(os.Stderr, "\nInserted token hash into %s (%s).\n", db, mode)
	} else {
		fmt.Fprint(os.Stderr, "\nSQL to insert manually:\n\n")
		fmt.Fprintln(os.Stderr, sql)
	}

	fmt.Printf("\n%s connector token (copy once, then store only in Muse Secure Credentials Store):\n%s\n\n", role, token)
}

func cmdTokenRevoke(role, db string, local, remote bool) {
	now := time.Now().Unix()
	sql := fmt.Sprintf("UPDATE connector_tokens SET revoked_at = %d WHERE user_id = 'user_%s' AND revoked_at IS NULL;", now, role)

	if local || remote {
		mode := "--remote"
		if local {
			mode = "--local"
		}
		if err := runD1ExecuteInherit(db, mode, sql); err != nil {
			fail(err.Error())
		}
		fmt.Printf("\nRevoked active %s connector tokens in %s (%s).\n", role, db, mode)
	} else {
		fmt.Printf("\nSQL to revoke manually:\n\n%s\n\n", sql)
	}
}

func cmdSeedLocal(args []string) {
	users := [][3]string{
		{"wife", "妻", "feb_dev_wife_token"},
		{"husband", "夫", "feb_dev_husband_token"},
	}
	now := time.Now().Unix()
	var statements []string
	for _, user := range users {
		role, name, token := user[0], user[1], user[2]
		hash := sha256Hex(token)
		statements = append(statements,
			fmt.Sprintf("INSERT INTO users (id, role, display_name, created_at, updated_at) VALUES ('user_%s', '%s', '%s', %d, %d) ON CONFLICT(role) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at;", role, role, name, now, now),
			fmt.Sprintf("INSERT OR IGNORE INTO connector_tokens (id, user_id, token_hash, label, created_at) VALUES ('ctoken_dev_%s', 'user_%s', '%s', 'local dev %s', %d);", role, role, hash, name, now),
		)
	}

	if err := runWranglerInherit([]string{"d1", "migrations", "apply", "fufu-enman-db", "--local", "--force"}); err != nil {
		fail(err.Error())
	}
	if err := runD1ExecuteInherit("fufu-enman-db", "--local", strings.Join(statements, "\n")); err != nil {
		fail(err.Error())
	}
	fmt.Println("\nLocal development tokens:")
	for _, user := range users {
		fmt.Printf("%s: %s\n", user[0], user[2])
	}
}

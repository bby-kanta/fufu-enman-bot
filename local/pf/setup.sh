#!/bin/bash
# fufu-ollama firewall setup. Run with: sudo bash /tmp/fufu-pf/setup.sh
set -euo pipefail
cd /tmp/fufu-pf

# 1. Install the anchor rules.
cp fufu-ollama.anchor /etc/pf.anchors/fufu-ollama
chmod 644 /etc/pf.anchors/fufu-ollama

# 2. Reference the anchor from pf.conf (once).
if ! grep -q 'fufu-ollama' /etc/pf.conf; then
  printf '\nanchor "fufu-ollama"\nload anchor "fufu-ollama" from "/etc/pf.anchors/fufu-ollama"\n' >> /etc/pf.conf
fi

# 3. Install the boot-persistence LaunchDaemon.
cp local.fufu-pf.plist /Library/LaunchDaemons/local.fufu-pf.plist
chmod 644 /Library/LaunchDaemons/local.fufu-pf.plist
launchctl bootout system/local.fufu-pf 2>/dev/null || true
launchctl bootstrap system /Library/LaunchDaemons/local.fufu-pf.plist

# 4. Load rules and enable pf now.
pfctl -f /etc/pf.conf
pfctl -e 2>/dev/null || true

echo "--- pf rules now active for port 11434: ---"
pfctl -s rules 2>/dev/null | grep -i 11434 || pfctl -a fufu-ollama -s rules
echo "--- setup done ---"

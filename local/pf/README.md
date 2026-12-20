# Ollama loopback-only firewall (pf)

Ollamaは全インターフェース（`*:11434`）で待ち受けるため、何もしないと
LANやpublic Wi-Fi上の他機器から無認証でアクセスできる。
このpfルールは、ループバック発の接続だけを許可して外部をすべてdropする。

Dockerコンテナからの `host.docker.internal` 経由の接続はvpnkitが
`127.0.0.1` 発で中継するため影響を受けない（実測確認済み）。

## 適用

```bash
sudo bash local/pf/setup.sh
```

`/etc/pf.anchors/fufu-ollama` にルールを置き、`/etc/pf.conf` から参照する。
LaunchDaemon（`local.fufu-pf`）が再起動後にpfを再有効化する。

## 検証

- `curl localhost:11434/api/tags` → 200（ローカル開発は生きている）
- Dockerコンテナから `host.docker.internal:11434` → 200
- LAN内の他機器から `http://<macのIP>:11434/api/tags` → タイムアウト

## 注意

macOSのメジャーアップデートで `/etc/pf.conf` が初期化される場合がある。
アップデート後は `pfctl -a fufu-ollama -s rules` でルールが残っているか確認し、
なければ setup.sh を再実行する。

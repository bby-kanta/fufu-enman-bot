# Project notes for coding agents

- Verification: `npm run typecheck && npm test`; for the Go pull worker run `go build ./... && go vet ./...`; run `npm audit` when dependencies change. For deployed-API verification use `npm run smoke:remote`; for Cloudflare bootstrap/reconciliation use `npm run bootstrap`.
- Treat `wrangler.jsonc` plus `migrations/` as the Cloudflare source of truth. Do not make dashboard-only Worker changes; reflect them in the repo instead.
- Never weaken the privacy invariant: personal Muse tokens must only access their owner's topics, and shared-couple-bot reads must only return `approved` topics.
- Do not introduce an API that lets Muse approve a share topic. Approval must remain a human browser-page action.
- Do not log connector tokens, approval tokens, topic contents, Dify keys, LINE secrets, or personal consultation content.

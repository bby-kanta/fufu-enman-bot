# Project notes for coding agents

- Verification: `cd cloudflare && npm run typecheck && npm test`; for the Go code run `cd local && go build ./... && go vet ./...`; run `npm audit` when dependencies change. For deployed-API verification use `fufu smoke`; for Cloudflare bootstrap/reconciliation use `fufu cloudflare bootstrap`.
- Treat `cloudflare/wrangler.jsonc` plus `cloudflare/migrations/` as the Cloudflare source of truth. Do not make dashboard-only Worker changes; reflect them in the repo instead.
- Never weaken the privacy invariant: personal Muse tokens must only access their owner's topics, with one deliberate exception decided by the owner — both spouses' tokens may read `approved` topics (the shared pool, via `/v1/shared-topics`) and attach suggestions to them. Pending drafts must never be visible to the partner's token. Shared-couple-bot reads must only return `approved` topics.
- Do not introduce an API that lets Muse approve a share topic. Approval must remain a human browser-page action.
- Do not log connector tokens, approval tokens, topic contents, Dify keys, LINE secrets, or personal consultation content.

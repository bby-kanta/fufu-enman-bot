# Project notes for coding agents

- Verification: `npm run typecheck && npm test`; run `npm audit` when dependencies change.
- Never weaken the privacy invariant: personal Muse tokens must only access their owner's topics, and central-bot reads must only return `approved` topics.
- Do not introduce an API that lets Muse approve a share topic. Approval must remain a human browser-page action.
- Do not log connector tokens, approval tokens, topic contents, Dify keys, LINE secrets, or personal consultation content.

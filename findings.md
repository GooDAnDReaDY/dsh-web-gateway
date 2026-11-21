# Findings — Phase D (Release 1)

## Architecture Notes
- `runProviderChain` in `lib/chain.js` takes attempts array `{ name, run }`.
- Providers are wrapped in `withCap` in `lib/index.js`.
- Adding a circuit breaker can wrap runner functions similarly (`withCircuitBreaker`).
- Brave Search Web API: endpoint `https://api.search.brave.com/res/v1/web/search`, header `X-Subscription-Token`.
- DuckDuckGo Lite: endpoint `https://lite.duckduckgo.com/lite/`, parses HTML result links.

## Worktree Cleanup Verification (#77)
- `fix/dsh-web-gateway-config-forms` (SHA: `cb47c95`) is merged into `origin/main` (`0a06d6d`, exit code 0).
- `fix/web-gateway-0.1.7-0.2.0-settings` (SHA: `902a42c`) is merged into `origin/main` (`0a06d6d`, exit code 0).
- Leftover worktrees removed and branches deleted.

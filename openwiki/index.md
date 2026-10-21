# dsh-web-gateway — OpenWiki

Internal project notes. This directory is tracked in Gitea but excluded from npm and the public GitHub tree.

## What this project is

`@goodandready/dsh-web-gateway` adds `web_gateway_search`, `web_gateway_extract`, and `web_gateway_research` to DeepSeek Harness. The tools are a fallback surface for the built-in `web_search` / `web_fetch`, with an explicit `provider:mode` attempt model, free-tier-first ordering, per-mode caps, circuit breaker, telemetry, and SSRF-safe extraction.

## Canonical documents

- Product design: `docs/design/DESIGN.md`
- Current implementation plan: `docs/plans/2026-10-21-audit-65-73.md`
- Public docs: `README.md`, `README.zh.md`, `README.ru.md`
- Release history: `CHANGELOG.md`

## Current work

Audit findings `#65–#73` were fixed on `fix/audit-65-73`, merged in `main`, and released in `0.2.3` on 2026-10-21:

- SSRF connect-time DNS pinning and `undici`
- same-origin health/update routes for remote DSH UI
- DOCX rejection instead of binary garbage
- timeout accounting in the circuit breaker
- bounded JSON provider responses
- stale provider-order/timeout docs
- hidden settings and Keenable health
- documentation standard and `openwiki/`
- dead export cleanup; large-file split decision

## Publication boundary

npm and GitHub contain only product files. `docs/`, `openwiki/`, `AGENTS.md`, `index.md`, tests, plans, `scripts/`, credentials, logs, and audit artifacts stay in Gitea. See `docs/design/DESIGN.md` → "What Is Published".

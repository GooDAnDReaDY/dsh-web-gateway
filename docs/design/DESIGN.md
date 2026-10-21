# DESIGN.md — dsh-web-gateway

## Product / Purpose
- Purpose: resilient fallback web search and page extract for DSH agents when built-in web tools fail.
- Audience: DSH operators and agent users who need multi-provider search.
- Status: public plugin `0.2.2`; audit fixes for #65–#73 on branch `fix/audit-65-73`.

## User Surfaces
- Web/UI: settings card via `plugins.item` and `plugins.row.config` (collapsed by default). `settings.plugin.item` was retired before DSH 0.1.7-rc.2.
- DSH tools: `web_gateway_search`, `web_gateway_extract`, `web_gateway_research`.
- API: `/api/dsh-web-gateway/health` and `/api/dsh-web-gateway/update`.
- CLI: none.
- Docs: README.md / README.zh.md / README.ru.md; internal `openwiki/` and `docs/`.

## Route Policy

| Route | Methods | Access check | Notes |
|---|---|---|---|
| `/api/dsh-web-gateway/health` | `GET`, `HEAD` | loopback, or `Sec-Fetch-Site: same-origin`, or matching `Origin`/`Host` | Read-only snapshot: credentials presence, endpoint health, caps, breaker, telemetry |
| `/api/dsh-web-gateway/health` | `POST` | same as above | Resets telemetry; no secrets returned |
| `/api/dsh-web-gateway/update` | `GET`, `HEAD` | same as above | Version check only |
| `/api/dsh-web-gateway/update` | `POST` | same as above plus `x-dsh-plugin-update: 1` | Exact-version `dsh plugin add`; no `--force`, no worktree source |

Method checks return `405` with `Allow` for unsupported methods. Cross-site requests and remote requests without same-origin evidence are rejected with `403`.

## What Is Published

| Channel | Included | Excluded |
|---|---|---|
| npm (`package.json.files`) | `lib/`, `cordis.patch.yml`, README trio, `LICENSE`, `media/` | `docs/**`, `openwiki/**`, `AGENTS.md`, `index.md`, tests, plans, `scripts/`, `.commandcode/`, credentials, logs |
| GitHub | Product source, README trio, `CHANGELOG.md`, `LICENSE`, `cordis.patch.yml`, `lib/`, `media/` | `docs/**`, `openwiki/**`, `AGENTS.md`, `index.md`, tests, plans, `scripts/`, audits, credentials |
| Gitea | Full source and internal documentation | — |

Publication composition checked 2026-10-21: `npm pack --dry-run` — 24 files, 112,452 B packed, no file over 262,144 B; GitHub tree contains product files only.

## Visual Direction
- Native DSH settings card tokens (`--dsw-alias-*`), 12px radius, chevron from primitives when available.
- Do not invent a separate navigation section.

## Components And States
- Loading / unavailable / ready settings snapshot.
- Save success / field-level save errors.
- Updater: check, up-to-date, available, failure, post-update restart hint.
- Dangerous toggle: `allowInternalUrls` with warning styling when enabled.

## User Flows
1. Install plugin → open Settings → Plugins → Web Gateway → set SearXNG/Crawl4AI URLs and credential names → Save.
2. Agent calls `web_gateway_search` / `web_gateway_extract` when built-in web tools are insufficient.
3. Optional one-click update from the card.

## Do / Don't
- Do keep tool names distinct from `web_search` / `web_fetch`.
- Do block private extract targets by default.
- Don't store API key values in settings.
- Don't register a top-level settings.section.

## Locked Design Decisions
- 2026-09-20 — Public package `@goodandready/dsh-web-gateway`; reason: public plugin policy; revisit only for identity migration task.
- 2026-09-20 — SSRF-safe extract by default; reason: Gitea #1; revisit only with explicit allowInternalUrls.

## Roadmap (approved 2026-09-21)
- Phase A (#7–#9): skip reporting, provider order, health card — shipped in 0.1.3.
- Phase B (#10–#12): domain filters/freshness, disk cache, daily caps — shipped in 0.1.3.
- Phase C (#13–#14): `web_gateway_research`, keyless extract fallback — shipped in 0.1.3.
- Phase D (#23–#27): Brave Search, keyless DuckDuckGo, circuit breaker, compact pruning, category search, document extraction — shipped in 0.1.5.
- Phase E (#28–#32): parallel search strategies (race/aggregate), semantic query caching, vision screenshot support, cost & latency dashboard, egress proxy.
- Phase F: free-tier-first attempt model, keyless Firecrawl v2 search/extract, Keenable, multi-key rotation, per-mode caps, run-wide deadlines — shipped in 0.2.2.
- Packaging: staged release blocks.

## Locked Design Decisions
- 2026-09-21 — Tool responses expose `skipped` + `cached`; reason: operator/agent transparency; revisit only if output size becomes a problem.
- 2026-09-21 — Provider order via comma-separated settings strings; reason: simple native card fields; revisit if DSH gains ordered-list settings widgets.
- 2026-09-21 — Health shows credential presence only (never values); reason: secret hygiene; revisit never for raw keys.

- 2026-09-24 — Circuit breaker trips on consecutive 4xx/5xx errors with 5-minute cooldown; reason: eliminate long agent timeouts on broken endpoints.
- 2026-09-24 — Compact extract enabled by default with code preservation; reason: agent context optimization.
- 2026-10-21 — A provider expands into `provider:mode` attempts, and every free attempt runs before any keyed attempt; reason: spend free capacity first without mixing caps; revisit only with an explicit configuration change.
- 2026-10-21 — Provider timeouts count as circuit-breaker failures; only race-loser/parent `AbortError` is ignored; reason: a permanently hung provider must eventually pause.
- 2026-10-21 — All provider JSON responses use the bounded 2 MB reader; reason: the existing limit must apply to every provider, not only text paths.
- 2026-10-21 — Local `readability` rejects PDF/DOCX with an explicit reason; reason: binary documents are delegated to Jina/Firecrawl instead of returning stripped binary garbage.
- 2026-10-21 — Health/update routes accept loopback or same-origin requests; reason: the settings card is used from a remote DSH UI, while cross-site requests stay blocked.
- 2026-10-21 — `lib/index.js`, `lib/client.js`, and `lib/providers.js` stay cohesive above 600 lines; splitting them now would couple tool/config closures and increase regression risk, so the split is deferred until a product-driven boundary appears. The dead `normalizeError` re-export from `lib/index.js` was removed.

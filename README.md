# HUGO AI

Japanese-first AI chat on Cloudflare Workers and Workers AI. Production and preview are isolated at the Worker, D1, and secret levels.

## Environments

| Environment | Worker | D1 | Wrangler config |
|---|---|---|---|
| Preview | `hugo-ai-preview` | `hugo-ai-preview-db` | `wrangler.jsonc` |
| Production | `hugo-ai-production` | `hugo-ai-production-db` | `wrangler.production.jsonc` |
| Legacy protected preview | `hugo-ai-api` | `hugo-ai-db` | Not managed by this repository |

The legacy Worker and database are intentionally not referenced by either new deployment configuration. Do not rename, delete, or deploy to them.

## Architecture and privacy

- Cloudflare Workers serves the static UI and the chat API.
- Workers AI processes prompts to generate responses.
- D1 stores only HMAC-derived client identifiers and rate-limit counters.
- Conversation content is held in browser memory and is not persisted by this application.
- HTTPS/TLS protects traffic in transit. This is not end-to-end encryption because Workers AI must process plaintext prompts.
- Turnstile is verified server-side, including hostname and action.
- Requests are same-origin, size-limited, schema-validated, and rate-limited.
- Logs include request IDs and bounded error metadata only; never log prompt text, IP addresses, or Turnstile tokens.

## Required Worker variables and secrets

Set these independently on each new Worker in the Cloudflare dashboard:

Variables:
- `PUBLIC_HOST`: the matching `*.workers.dev` hostname (already in the corresponding Wrangler config)
- `APP_ENV`: `preview` or `production`
- `TURNSTILE_SITE_KEY`: the public site key for that environment
- Optional `MODEL_ID`: defaults to `@cf/meta/llama-3.2-1b-instruct`

Secrets (never commit or paste into chat):
- `TURNSTILE_SECRET`: secret for the matching environment's Turnstile widget
- `RATE_LIMIT_PEPPER`: unique random secret for this environment; do not reuse between environments

Create separate Turnstile widgets for preview and production, each allowing only its own hostname.

## Database

Both databases have the same schema from `migrations/0001_initial.sql`. Apply future migrations separately to each environment. Never point either config at the legacy `hugo-ai-db` or a SecureChat database.

## Local development and verification

- `npm ci`
- `npm run check` (TypeScript and preview dry-run)
- `npm run check:production` (production dry-run)
- `npm run dev` (preview config)

Deployment commands are deliberately separate:
- `npm run deploy:preview`
- `npm run deploy:production`

Do not deploy production until preview verification, secret setup, Turnstile hostname checks, and explicit release approval are complete. CI only validates builds; it does not deploy.

## Infrastructure safety

- No VPC is required for Workers + D1 + Workers AI at this stage.
- No custom domain or DNS change is required.
- No automatic merge or deployment.
- No paid plan or billing change is performed by this repository.

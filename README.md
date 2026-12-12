# HUGO AI

HUGO AI is a Japanese-first AI chat preview built on Cloudflare Workers, Workers AI and D1.

## Architecture

- Worker: hugo-ai-api
- Workers AI binding: AI
- D1 binding: DB -> hugo-ai-db
- Static frontend: public/
- API: GET /api/health, GET /api/config, POST /api/chat
- Default model: @cf/meta/llama-3.2-1b-instruct

The chat endpoint preserves the existing preview contract: the browser sends a Turnstile token and up to ten user/assistant messages; the API returns JSON. Conversation text is not persisted in D1. D1 stores only HMAC-derived client identifiers and rate-limit counters.

## Security

- Turnstile is verified server-side, including hostname and action.
- Requests are restricted to the configured public host and same-origin requests.
- Request size, message count and message length are bounded.
- Per-client limits are 5 requests per minute and 30 per day.
- Client identifiers are HMAC-SHA256 values using the RATE_LIMIT_PEPPER secret.
- Chat text, IP addresses and Turnstile tokens are not written to application logs.
- Inference failures return a request ID; logs include the stage and bounded provider error details, but never the prompt.
- HTTPS protects data in transit. This is not end-to-end encryption: Workers AI must process the prompt to generate a response.

## Required Cloudflare bindings and secrets

The Wrangler configuration declares the existing AI and DB bindings and the public Turnstile site key. Configure these Worker secrets in the Cloudflare dashboard; never commit them or paste them into chat:

- TURNSTILE_SECRET
- RATE_LIMIT_PEPPER

The D1 database must already contain the client_limits table with the schema used by the current preview. This branch does not run database migrations or modify Cloudflare resources.

## Local checks

Install dependencies with npm install, then run npm run check. Use npm run dev for local development after configuring local secret values in an ignored .dev.vars file.

Do not deploy this branch until review and validation are complete. Deployment is intentionally not part of this change.

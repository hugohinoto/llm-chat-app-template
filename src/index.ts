import type { Env, ChatMessage } from "./types";

const DEFAULT_MODEL_ID: keyof AiModels = "@cf/meta/llama-3.2-1b-instruct";
const SYSTEM_PROMPT =
  "You are HUGO AI, a helpful general-purpose assistant. Answer in the user's language. Be clear and honest; if unsure, say so. Do not claim to have accessed private data or performed actions you did not perform.";

const MAX_BODY_BYTES = 16_000;
const MAX_MESSAGES = 10;
const MAX_MESSAGE_CHARS = 2_000;
const SECURITY_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy":
    "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

interface TurnstileResult {
  success?: boolean;
  hostname?: string;
  action?: string;
}
interface RateLimitRow {
  minute_count: number;
  day_count: number;
}

function json(data: unknown, status = 200, requestId?: string): Response {
  const headers = new Headers(SECURITY_HEADERS);
  headers.set("content-type", "application/json; charset=utf-8");
  if (requestId) headers.set("x-request-id", requestId);
  return new Response(JSON.stringify(data), { status, headers });
}

function logFailure(stage: string, requestId: string, error: unknown): void {
  const errorName = error instanceof Error ? error.name : "UnknownError";
  // Provider messages can contain request data; log only a safe error class and stage.
  console.error("HUGO_AI_FAILURE", JSON.stringify({ requestId, stage, errorName }));
}

function isLocalHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

function hasValidOrigin(request: Request, env: Env): boolean {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const hostAllowed = url.hostname === env.PUBLIC_HOST || isLocalHost(url.hostname);
  const protocolAllowed = url.protocol === "https:" ||
    (isLocalHost(url.hostname) && url.protocol === "http:");
  return hostAllowed && protocolAllowed && origin === url.origin;
}

async function verifyTurnstile(token: string, request: Request, env: Env): Promise<boolean> {
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) form.append("remoteip", ip);

  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) return false;
  const result = await response.json() as TurnstileResult;
  return result.success === true &&
    result.hostname === new URL(request.url).hostname &&
    result.action === "chat";
}

async function getClientHash(ip: string, pepper: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pepper),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function enforceRateLimit(request: Request, env: Env): Promise<"allowed" | "limited" | "unavailable"> {
  try {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const clientHash = await getClientHash(ip, env.RATE_LIMIT_PEPPER);
    const minuteWindow = Math.floor(Date.now() / 60_000);
    const dayWindow = Math.floor(Date.now() / 86_400_000);
    const row = await env.DB.prepare(
      "INSERT INTO client_limits (client_hash, minute_window, minute_count, day_window, day_count) VALUES (?, ?, 1, ?, 1) " +
      "ON CONFLICT(client_hash) DO UPDATE SET " +
      "minute_count = CASE WHEN client_limits.minute_window = excluded.minute_window THEN client_limits.minute_count + 1 ELSE 1 END, " +
      "minute_window = excluded.minute_window, " +
      "day_count = CASE WHEN client_limits.day_window = excluded.day_window THEN client_limits.day_count + 1 ELSE 1 END, " +
      "day_window = excluded.day_window " +
      "RETURNING minute_count, day_count",
    ).bind(clientHash, minuteWindow, dayWindow).first<RateLimitRow>();

    if (!row) return "unavailable";
    if (minuteWindow % 60 === 0) {
      try {
        await env.DB.prepare("DELETE FROM client_limits WHERE day_window < ?")
          .bind(dayWindow - 2).run();
      } catch (error) {
        console.warn("HUGO_AI_LIMIT_CLEANUP_FAILED", error instanceof Error ? error.name : "UnknownError");
      }
    }
    return row.minute_count > 5 || row.day_count > 30 ? "limited" : "allowed";
  } catch {
    return "unavailable";
  }
}

function parseMessages(value: unknown): ChatMessage[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_MESSAGES) return null;
  const messages: ChatMessage[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || !("role" in item) || !("content" in item)) return null;
    const role = item.role;
    const content = item.content;
    if ((role !== "user" && role !== "assistant") ||
        typeof content !== "string" || content.trim().length === 0 ||
        content.length > MAX_MESSAGE_CHARS) return null;
    messages.push({ role, content });
  }
  return messages[messages.length - 1]?.role === "user" ? messages : null;
}

async function handleChat(request: Request, env: Env, requestId: string): Promise<Response> {
  if (!env.AI || !env.DB || !env.TURNSTILE_SECRET ||
      !env.RATE_LIMIT_PEPPER || !env.TURNSTILE_SITE_KEY || !env.PUBLIC_HOST) {
    return json({ error: "チャットサービスは現在準備中です。", code: "SERVICE_NOT_CONFIGURED" }, 503, requestId);
  }
  if (!hasValidOrigin(request, env)) {
    return json({ error: "リクエスト元を確認できません。", code: "INVALID_ORIGIN" }, 403, requestId);
  }
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
    return json({ error: "JSON形式で送信してください。", code: "JSON_REQUIRED" }, 415, requestId);
  }
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_BODY_BYTES) {
    return json({ error: "送信内容が大きすぎます。", code: "REQUEST_TOO_LARGE" }, 413, requestId);
  }

  let body: { messages?: unknown; token?: unknown };
  try {
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
      return json({ error: "送信内容が大きすぎます。", code: "REQUEST_TOO_LARGE" }, 413, requestId);
    }
    const parsed: unknown = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({ error: "リクエスト形式が正しくありません。", code: "INVALID_JSON" }, 400, requestId);
    }
    body = parsed as { messages?: unknown; token?: unknown };
  } catch {
    return json({ error: "リクエストを読み取れませんでした。", code: "INVALID_JSON" }, 400, requestId);
  }

  if (typeof body.token !== "string" || body.token.length < 10 || body.token.length > 4096) {
    return json({ error: "Cloudflareの認証を完了してください。", code: "TURNSTILE_REQUIRED" }, 400, requestId);
  }
  const messages = parseMessages(body.messages);
  if (!messages) {
    return json({ error: "メッセージ形式が正しくありません。", code: "INVALID_MESSAGES" }, 400, requestId);
  }

  try {
    if (!await verifyTurnstile(body.token, request, env)) {
      return json({ error: "セキュリティ認証に失敗しました。もう一度お試しください。", code: "TURNSTILE_FAILED" }, 403, requestId);
    }
  } catch (error) {
    logFailure("turnstile", requestId, error);
    return json({ error: "認証サービスに接続できません。時間をおいて再度お試しください。", code: "TURNSTILE_UNAVAILABLE" }, 502, requestId);
  }

  const limit = await enforceRateLimit(request, env);
  if (limit === "limited") {
    return json({ error: "利用上限に達しました。時間をおいて再度お試しください。", code: "RATE_LIMITED" }, 429, requestId);
  }
  if (limit === "unavailable") {
    return json({ error: "利用状況を確認できません。時間をおいて再度お試しください。", code: "RATE_LIMIT_UNAVAILABLE" }, 503, requestId);
  }

  try {
    const result = await env.AI.run(env.MODEL_ID || DEFAULT_MODEL_ID, {
      messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
      max_tokens: 256,
      temperature: 0.6,
    }) as { response?: unknown };

    if (typeof result.response !== "string" || result.response.length === 0) {
      throw new Error("Workers AI returned an empty or unexpected response");
    }
    return json({ ok: true, response: result.response }, 200, requestId);
  } catch (error) {
    logFailure("workers_ai_inference", requestId, error);
    return json({
      error: "AIサービスで一時的な問題が発生しました。しばらくしてからお試しください。",
      code: "AI_INFERENCE_FAILED",
      requestId,
    }, 502, requestId);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const requestId = crypto.randomUUID();

    if (url.pathname === "/api/health" && request.method === "GET") {
      const configured = Boolean(env.AI && env.DB && env.TURNSTILE_SECRET &&
        env.RATE_LIMIT_PEPPER && env.TURNSTILE_SITE_KEY && env.PUBLIC_HOST);
      return json({
        ok: true,
        service: "HUGO AI",
        status: configured ? (env.APP_ENV === "production" ? "production-ready" : "protected-preview") : "not-configured",
        chatEnabled: configured,
        environment: env.APP_ENV || "preview",
      }, 200, requestId);
    }

    if (url.pathname === "/api/config" && request.method === "GET") {
      if (!env.TURNSTILE_SITE_KEY) return json({ error: "チャットサービスは現在準備中です。" }, 503, requestId);
      return json({ turnstileSiteKey: env.TURNSTILE_SITE_KEY, environment: env.APP_ENV || "preview" }, 200, requestId);
    }

    if (url.pathname === "/api/chat") {
      if (request.method !== "POST") {
        return json({ error: "このメソッドは利用できません。", code: "METHOD_NOT_ALLOWED" }, 405, requestId);
      }
      return handleChat(request, env, requestId);
    }

    if (request.method === "GET" || request.method === "HEAD") {
      const asset = await env.ASSETS.fetch(request);
      const headers = new Headers(asset.headers);
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
      headers.set("x-request-id", requestId);
      return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
    }

    return json({ error: "ページが見つかりません。", code: "NOT_FOUND" }, 404, requestId);
  },
} satisfies ExportedHandler<Env>;

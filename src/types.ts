/**
 * HUGO AI Cloudflare Worker bindings.
 * Secret values are configured in Cloudflare and are never committed.
 */
export interface Env {
  AI: Ai;
  DB: D1Database;
  ASSETS: Fetcher;
  TURNSTILE_SECRET: string;
  TURNSTILE_SITE_KEY: string;
  RATE_LIMIT_PEPPER: string;
  PUBLIC_HOST: string;
  APP_ENV: "preview" | "production";
  MODEL_ID?: keyof AiModels;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

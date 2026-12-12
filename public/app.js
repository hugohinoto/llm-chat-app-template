const messageList = document.getElementById("messages");
const promptInput = document.getElementById("prompt");
const sendButton = document.getElementById("send");
const statusText = document.getElementById("status");
const environmentLabel = document.getElementById("environment-label");

const conversation = [];
let turnstileWidgetId = null;
let turnstileToken = null;
let isSending = false;

function addMessage(role, content) {
  const bubble = document.createElement("div");
  bubble.className = "bubble " + role;
  bubble.textContent = content;
  messageList.appendChild(bubble);
  messageList.scrollTop = messageList.scrollHeight;
}

function setStatus(message) {
  statusText.textContent = message;
}

async function initialize() {
  try {
    const response = await fetch("/api/config", {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) throw new Error("CONFIG_UNAVAILABLE");
    const config = await response.json();
    const isProduction = config.environment === "production";
    if (environmentLabel) environmentLabel.textContent = isProduction ? "Production" : "Preview";
    if (!window.turnstile) throw new Error("TURNSTILE_SCRIPT_UNAVAILABLE");

    turnstileWidgetId = window.turnstile.render("#turnstile", {
      sitekey: config.turnstileSiteKey,
      action: "chat",
      callback: (token) => {
        turnstileToken = token;
        sendButton.disabled = false;
        setStatus("");
      },
      "expired-callback": () => {
        turnstileToken = null;
        sendButton.disabled = true;
        setStatus("認証の有効期限が切れました。もう一度認証してください。");
      },
      "error-callback": () => {
        turnstileToken = null;
        sendButton.disabled = true;
        setStatus("認証を読み込めませんでした。ページを再読み込みしてください。");
      },
    });
  } catch {
    sendButton.disabled = true;
    setStatus("セキュリティ認証を読み込めません。ページを再読み込みしてください。");
  }
}

async function sendMessage() {
  const content = promptInput.value.trim();
  if (!content || isSending) return;
  if (!turnstileToken || turnstileWidgetId === null) {
    setStatus("先にCloudflareのセキュリティ認証を完了してください。");
    return;
  }

  isSending = true;
  sendButton.disabled = true;
  promptInput.disabled = true;
  setStatus("回答を生成しています…");
  conversation.push({ role: "user", content });
  addMessage("user", content);
  promptInput.value = "";

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ messages: conversation.slice(-10), token: turnstileToken }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const requestId = data.requestId || response.headers.get("x-request-id");
      const suffix = requestId ? "（問い合わせID: " + requestId + "）" : "";
      throw new Error((data.error || "リクエストに失敗しました。") + suffix);
    }
    if (typeof data.response !== "string" || !data.response) {
      throw new Error("AIから有効な回答を受け取れませんでした。");
    }
    conversation.push({ role: "assistant", content: data.response });
    addMessage("assistant", data.response);
    setStatus("完了");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "通信に失敗しました。");
  } finally {
    if (window.turnstile && turnstileWidgetId !== null) window.turnstile.reset(turnstileWidgetId);
    turnstileToken = null;
    isSending = false;
    promptInput.disabled = false;
    sendButton.disabled = true;
    promptInput.focus();
  }
}

sendButton.addEventListener("click", sendMessage);
promptInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
});
window.addEventListener("load", initialize);

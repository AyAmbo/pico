import assert from "node:assert/strict";
import test from "node:test";
import { publicFailure } from "../../resources/bridge/model-errors.mjs";

const error = (text) => ({ stopReason: "error", errorMessage: text + " PRIVATE_DETAILS" });

test("the helper uses the SDK's provider-specific detector and returns only a pi-recognizable description", () => {
  const original = { ...error("provider-specific rejection"), provider: "custom" };
  const failure = publicFailure(original, (message) => message === original);
  assert.match(failure, /exceeds the context window/);
  assert.doesNotMatch(failure, /PRIVATE_DETAILS|custom/);
  assert.match(
    publicFailure(original, () => false),
    /Model request failed/,
  );
});

test("rate and account limits take priority over generic token overflow matches", () => {
  for (const msg of [
    "429 too many tokens",
    "OpenAI API error (429): too many tokens",
    "Rate limit reached, too many tokens",
    "rate_limit_exceeded",
    "Throttling error: Too many tokens",
    "Too many tokens per minute",
  ]) {
    const failure = publicFailure(error(msg), () => true);
    assert.match(failure, /rate limit/i);
    assert.doesNotMatch(failure, /context|too many tokens|PRIVATE_DETAILS/i);
  }
  assert.match(
    publicFailure(error("429 insufficient_quota"), () => true),
    /quota exceeded/i,
  );
  assert.match(
    publicFailure(error("401 invalid API key"), () => true),
    /sign-in failed/i,
  );
  assert.match(
    publicFailure(error("prompt is too long: 429 tokens"), () => true),
    /context window/i,
  );
});

test("custom runtime fallback keeps common overflow and HTTP diagnostics private", () => {
  for (const msg of [
    "413 request too large",
    "context_length_exceeded",
    "Input exceeds the context window",
    "prompt too long",
    "greater than the context length",
  ])
    assert.match(publicFailure(error(msg)), /exceeds the context window/);
  assert.match(publicFailure(error("HTTP 503 unavailable")), /HTTP 503/);
  assert.doesNotMatch(publicFailure(error("Provider failed at https://private.invalid/500")), /PRIVATE_DETAILS|private.invalid|500/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { maskSecrets, registerSecret } from "../src/secrets.js";

// Shaped like real ones, but made up.
// Made up: a Discord token's shape (base64 app ID, timestamp, signature), never a real one.
const botToken = ["MTIzNDU2Nzg5MDEyMzQ1Njc4", "AbCdEf", "fakeSignatureForTestsOnly_0123456789ab"].join(".");

test("a bot token in an approval card is masked", () => {
  const command = `curl -i -X PUT -H "Authorization: Bot ${botToken}" https://discord.com/api/v10/channels/1/thread-members/2`;
  const masked = maskSecrets(command);
  assert.equal(masked.includes(botToken), false);
  assert.equal(masked.includes("t4NsVLKX"), false);
  assert.match(masked, /Authorization: Bot \[hidden\]/);
  assert.match(masked, /https:\/\/discord\.com\/api\/v10\/channels\/1\/thread-members\/2/, "the rest stays readable");
});

test("common key shapes, key=value pairs and webhook URLs are masked; env references aren't", () => {
  const text = [
    "token: ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuv",
    "apiKey: process.env.APP_API_KEY || 'dv_FAKEfakeFAKEfake1234'",
    'password = "hunter2hunter2hunter2"',
    "https://discord.com/api/webhooks/123456789012345678/abcdefSECRETpart",
    "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----",
  ].join("\n");
  const masked = maskSecrets(text);
  for (const secret of ["ghp_abcdefghijklmnop", "sk-ant-api03-abcdefghij", "hunter2hunter2", "abcdefSECRETpart", "OPENSSH PRIVATE KEY-----\nabc"])
    assert.equal(masked.includes(secret), false, secret);
  assert.match(masked, /apiKey: process\.env\.APP_API_KEY/, "an env reference isn't a secret");
  assert.match(masked, /webhooks\/123456789012345678\/\[hidden\]/);
});

test("a registered secret is masked wherever it appears, whatever it looks like", () => {
  registerSecret("plain-looking-value-123");
  assert.equal(maskSecrets("found plain-looking-value-123 in .env"), "found plai…[hidden] in .env");
});

test("plain English after a secret-sounding word isn't masked", () => {
  for (const text of ["Idempotent token consumption-guarantees apply", "the password reset-requirements page", "a secret management-strategy"])
    assert.equal(maskSecrets(text), text, text);
  assert.doesNotMatch(maskSecrets("password: hunter2-correct-horse"), /hunter2-correct-horse/, "a value with a digit still is");
});

test("sign-in links are hidden: a Google one whole, others' codes and tokens", () => {
  const google = "Verify your account: https://accounts.google.com/v3/signin/continue?plt=AKgnsbuExample&continue=https://example.com/done";
  assert.equal(maskSecrets(google), "Verify your account: [Google sign-in link [hidden]]");
  assert.equal(maskSecrets("[Sign in](https://accounts.google.com/o/oauth2/auth?x=1)"), "[Sign in]([Google sign-in link [hidden]])");
  assert.equal(maskSecrets("https://example.com/callback?state=1&code=4/0AbCdEf123"), "https://example.com/callback?state=1&code=[hidden]");
  assert.equal(maskSecrets("see https://github.com/org/repo/pull/12?diff=split"), "see https://github.com/org/repo/pull/12?diff=split");
});

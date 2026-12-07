import assert from "node:assert/strict";
import { isTrustedOrigin } from "../lib/auth/trustedOrigin.mjs";

const configuredOrigin = "http://10.100.177.95:3000";
const requestUrl = "http://10.58.128.156:3000/api/auth/otp";

assert.equal(isTrustedOrigin(configuredOrigin, requestUrl, configuredOrigin), true,
  "the configured development origin is accepted");
assert.equal(isTrustedOrigin("https://attacker.example", requestUrl, configuredOrigin), false,
  "an unrelated origin is rejected");
assert.equal(isTrustedOrigin(null, requestUrl, configuredOrigin), false,
  "a missing Origin header is rejected");
assert.equal(isTrustedOrigin("not a valid origin", requestUrl, configuredOrigin), false,
  "a malformed Origin header is rejected");
assert.equal(isTrustedOrigin("null", requestUrl, configuredOrigin), false,
  "an opaque null origin is rejected");

assert.equal(isTrustedOrigin("http://10.58.128.156:3000", requestUrl, undefined), true,
  "without an allowlist, the request URL origin remains accepted");
assert.equal(isTrustedOrigin("http://10.100.177.95:3000", requestUrl, undefined), false,
  "without an allowlist, a different origin remains rejected");
assert.equal(isTrustedOrigin("http://10.58.128.156:3000", requestUrl, ""), true,
  "an empty allowlist uses the existing request URL fallback");

console.log("PASS: configured trusted origin, unrelated/missing/malformed origins, and fallback behavior.");

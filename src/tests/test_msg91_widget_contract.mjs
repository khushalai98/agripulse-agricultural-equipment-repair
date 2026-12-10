import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  createMsg91WidgetRequest,
  createMsg91AccessTokenVerificationRequest,
  MSG91_ACCESS_TOKEN_VERIFY_URL,
  isSuccessfulMsg91WidgetResponse,
  MSG91_WIDGET_API_BASE_URL,
} from "../lib/auth/msg91Widget.mjs";

const authKey = "test-auth-key-not-a-real-credential";

assert.equal(MSG91_WIDGET_API_BASE_URL, "https://api.msg91.com/api/v5/widget");

const send = createMsg91WidgetRequest("sendOtp", authKey, {
  widgetId: "widget-test-id",
  identifier: "farmer@example.invalid",
});
assert.equal(send.url, "https://api.msg91.com/api/v5/widget/sendOtp");
assert.equal(send.init.method, "POST");
assert.equal(send.init.headers.authkey, authKey);
assert.equal(send.init.headers["Content-Type"], "application/json");
assert.deepEqual(JSON.parse(send.init.body), {
  widgetId: "widget-test-id",
  identifier: "farmer@example.invalid",
});

const retry = createMsg91WidgetRequest("retryOtp", authKey, {
  widgetId: "widget-test-id",
  reqId: "test-request-id",
});
assert.equal(retry.url, "https://api.msg91.com/api/v5/widget/retryOtp");
assert.deepEqual(JSON.parse(retry.init.body), {
  widgetId: "widget-test-id",
  reqId: "test-request-id",
});

const verify = createMsg91WidgetRequest("verifyOtp", authKey, {
  widgetId: "widget-test-id",
  reqId: "test-request-id",
  otp: "1234",
});
assert.equal(verify.url, "https://api.msg91.com/api/v5/widget/verifyOtp");
assert.equal(verify.init.headers.authkey, authKey);
assert.deepEqual(JSON.parse(verify.init.body), {
  widgetId: "widget-test-id",
  reqId: "test-request-id",
  otp: "1234",
});

const verifyAccessToken = createMsg91WidgetRequest("verifyAccessToken", authKey, {
  "access-token": "test-access-token",
});
assert.equal(verifyAccessToken.url, "https://api.msg91.com/api/v5/widget/verifyAccessToken");
assert.equal(verifyAccessToken.init.headers.authkey, authKey);
assert.deepEqual(JSON.parse(verifyAccessToken.init.body), {
  "access-token": "test-access-token",
});

assert.equal(MSG91_ACCESS_TOKEN_VERIFY_URL, "https://control.msg91.com/api/v5/widget/verifyAccessToken");
const accessVerification = createMsg91AccessTokenVerificationRequest(authKey, "test-access-token");
assert.equal(accessVerification.url, MSG91_ACCESS_TOKEN_VERIFY_URL);
assert.equal(accessVerification.init.method, "POST");
assert.equal(accessVerification.init.headers["Content-Type"], "application/json");
assert.deepEqual(JSON.parse(accessVerification.init.body), {
  authkey: authKey,
  "access-token": "test-access-token",
});

assert.equal(isSuccessfulMsg91WidgetResponse(true, { type: "success", message: "test" }), true);
assert.equal(isSuccessfulMsg91WidgetResponse(false, { type: "success" }), false);
assert.equal(isSuccessfulMsg91WidgetResponse(true, {
  type: "error",
  code: 418,
  message: "AuthenticationFailure",
}), false, "HTTP 200 provider errors must not be treated as success.");
assert.equal(isSuccessfulMsg91WidgetResponse(true, { type: "success", hasError: true }), false);
assert.equal(isSuccessfulMsg91WidgetResponse(true, null), false);
assert.throws(() => createMsg91WidgetRequest("otherEndpoint", authKey, {}), TypeError);
assert.throws(() => createMsg91WidgetRequest("sendOtp", "", {}), TypeError);

const client = await readFile(new URL("../lib/auth/msg91ClientWidget.ts", import.meta.url), "utf8");
assert.match(client, /activeIdentifier: string \| null/);
assert.match(client, /activeMode: "register" \| "login" \| null/);
assert.match(client, /sendMsg91WidgetOtp\(identifier: string, mode: "register" \| "login"\)/);
assert.match(client, /retryMsg91WidgetOtp\(identifier: string, mode: "register" \| "login"\)/);
assert.match(client, /activeIdentifier !== identifier\.trim\(\)\.toLowerCase\(\) \|\| activeMode !== mode/);
assert.match(client, /export function clearMsg91WidgetOtpRequest\(\): void/);

const authService = await readFile(new URL("../services/authService.ts", import.meta.url), "utf8");
assert.match(authService, /sendMsg91WidgetOtp\(normalizedEmail, mode\)/);
assert.match(authService, /retryMsg91WidgetOtp\(normalizedEmail, mode\)/);
assert.match(authService, /export async function cancelPendingOtp\(\): Promise<boolean> \{\s*clearMsg91WidgetOtpRequest\(\);/);

const route = await readFile(new URL("../app/api/auth/otp/route.ts", import.meta.url), "utf8");
assert.match(route, /createMsg91WidgetRequest\(path, authKey, body\)/);
assert.match(route, /action === "widgetStart"/);
assert.match(route, /action === "widgetVerify"/);
assert.match(route, /verifyMsg91AccessToken\(accessToken, config\.authKey\)/);
assert.doesNotMatch(route, /authKeyPlacement/);

console.log("PASS: MSG91 Widget URLs, authkey header, send/retry/verify/access-token payloads, HTTP-200 error rejection, and resend identity/cancellation state.");

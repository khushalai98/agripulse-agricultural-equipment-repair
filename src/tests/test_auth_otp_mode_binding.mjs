import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { otpModeMatches } from "../lib/auth/otpMode.ts";
import { cancelPendingOtp, requestOtp, resendOtp, verifyOtp } from "../services/authService.ts";

assert.equal(otpModeMatches("register", "register"), true);
assert.equal(otpModeMatches("login", "login"), true);
assert.equal(otpModeMatches("register", "login"), false);
assert.equal(otpModeMatches("login", "register"), false);
assert.equal(otpModeMatches("register", "technician"), false);

const routeSource = await readFile(new URL("../app/api/auth/otp/route.ts", import.meta.url), "utf8");
const mismatchGuard = routeSource.indexOf("if (!otpModeMatches(state.mode, mode))");
const providerVerify = routeSource.indexOf('msg91Post("verifyOtp"');
assert.ok(mismatchGuard >= 0, "The API route must enforce the signed-state mode.");
assert.ok(providerVerify > mismatchGuard, "Mode mismatch must be rejected before contacting MSG91.");
assert.match(routeSource, /const state: OtpState = \{ email, mode, reqId,/);
assert.match(routeSource, /const response = await msg91Post\("sendOtp"[\s\S]*?const reqId = typeof response\.message === "string"[\s\S]*?expiresAt: Date\.now\(\) \+ OTP_TTL_SECONDS \* 1000[\s\S]*?setStateCookie\(result, signState\(state, config\.authKey\), OTP_TTL_SECONDS\)/);
assert.match(routeSource, /if \(action === "resend"\)[\s\S]*?if \(!state\)[\s\S]*?error: "otp_expired"/);
assert.match(routeSource, /state\.email !== email \|\| !otpModeMatches\(state\.mode, mode\)/);
assert.match(routeSource, /msg91Post\("retryOtp", config\.authKey, \{ widgetId: config\.widgetId, reqId: state\.reqId \}\)/);
assert.match(routeSource, /const updated = \{ \.\.\.state, lastSentAt: Date\.now\(\) \}/);
assert.match(routeSource, /Number\.isFinite\(parsed\.expiresAt\)[\s\S]*?parsed\.expiresAt <= Date\.now\(\)/);
assert.match(routeSource, /data\.type !== "success"/);
assert.match(routeSource, /if \(body\?\.action === "cancel"\)[\s\S]*?clearStateCookie\(result\)/);

const loginSource = await readFile(new URL("../app/LoginScreen.tsx", import.meta.url), "utf8");
assert.match(loginSource, /verifyInFlightRef\.current \|\| isSubmitting/);
assert.equal((loginSource.match(/verifyOtp\(email\.trim\(\)/g) || []).length, 1, "LoginScreen must have one verifyOtp call site.");
assert.match(loginSource, /handleAuthModeChange[\s\S]*?cancelPendingOtp\(\)/);
assert.match(loginSource, /resendInFlightRef\.current \|\| isSubmitting/);
assert.match(loginSource, /resendOtp\(email\.trim\(\), authMode, registrationDetails\)/);
assert.match(loginSource, /setOtpExpiryCountdown\(res\.expiresInSeconds \?\? 15 \* 60\)/);

const originalFetch = globalThis.fetch;
try {
  const sentModes = [];
  const sentRegistrationDetails = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/auth/otp");
    const body = JSON.parse(init.body);
    sentModes.push(body.mode);
    sentRegistrationDetails.push(body.registrationDetails);
    return new Response(JSON.stringify({ success: true, expiresInSeconds: 900, resendAfterSeconds: 10 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const registration = await requestOtp("farmer@example.invalid", "register", {
    name: "Farmer",
    phone: "9876543210",
    address: { villageOrCity: "Pune", district: "Pune", state: "Maharashtra", pinCode: "411001" },
  });
  const login = await requestOtp("farmer@example.invalid", "login");
  assert.equal(registration.success, true);
  assert.equal(login.success, true);
  assert.deepEqual(sentModes, ["register", "login"]);
  assert.deepEqual(sentRegistrationDetails[0], {
    name: "Farmer",
    phone: "9876543210",
    address: { villageOrCity: "Pune", district: "Pune", state: "Maharashtra", pinCode: "411001" },
  });
  assert.equal(sentRegistrationDetails[1], undefined, "Login OTP requests must not submit registration data.");

  const directRetryBodies = [];
  globalThis.fetch = async (_url, init) => {
    directRetryBodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ success: true, expiresInSeconds: 420, resendAfterSeconds: 10 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const retried = await resendOtp("Farmer@Example.Invalid", "login");
  assert.equal(retried.success, true);
  assert.equal(retried.expiresInSeconds, 420, "Unexpired retry must use the server's remaining original expiry.");
  assert.equal(retried.resendAfterSeconds, 10, "Unexpired retry must use the server cooldown.");
  assert.deepEqual(directRetryBodies, [{ action: "resend", email: "farmer@example.invalid", mode: "login" }]);

  const expiredResendBodies = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    expiredResendBodies.push(body);
    if (expiredResendBodies.length === 1) {
      return new Response(JSON.stringify({ success: false, error: "otp_expired" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ success: true, expiresInSeconds: 900, resendAfterSeconds: 10 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const renewed = await resendOtp("farmer@example.invalid", "login");
  assert.equal(renewed.success, true);
  assert.equal(renewed.expiresInSeconds, 900, "Expired retry must be replaced with a fresh 15-minute send.");
  assert.deepEqual(expiredResendBodies.map(({ action }) => action), ["resend", "send"], "Expired reqId must never be retried; fresh send must replace it.");
  assert.equal(expiredResendBodies[1].mode, "login", "Fresh login OTP must stay bound to login mode.");
  assert.equal(expiredResendBodies[1].registrationDetails, undefined, "Fresh login send must not include registration fields.");

  const registrationDetails = {
    name: "Farmer",
    phone: "9876543210",
    address: { villageOrCity: "Pune", district: "Pune", state: "Maharashtra", pinCode: "411001" },
  };
  const expiredRegistrationBodies = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    expiredRegistrationBodies.push(body);
    if (expiredRegistrationBodies.length === 1) {
      return new Response(JSON.stringify({ success: false, error: "otp_expired" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ success: true, expiresInSeconds: 900, resendAfterSeconds: 10 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const renewedRegistration = await resendOtp("farmer@example.invalid", "register", registrationDetails);
  assert.equal(renewedRegistration.success, true);
  assert.deepEqual(expiredRegistrationBodies.map(({ action }) => action), ["resend", "send"]);
  assert.deepEqual(expiredRegistrationBodies[1].registrationDetails, registrationDetails, "Fresh registration resend must preserve validated profile fields.");

  let mismatchResendCalls = 0;
  globalThis.fetch = async () => {
    mismatchResendCalls++;
    return new Response(JSON.stringify({ success: false, error: "otp_mode_mismatch" }), {
      status: 409,
      headers: { "content-type": "application/json" },
    });
  };
  const mismatchResend = await resendOtp("farmer@example.invalid", "login");
  assert.equal(mismatchResend.success, false);
  assert.equal(mismatchResendCalls, 1, "Mode mismatch must not start a new send or reuse another flow's state.");

  const failedProviderBodies = [];
  globalThis.fetch = async (_url, init) => {
    failedProviderBodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({
      success: false,
      error: "msg91_request_failed",
      diagnostics: { msg91: { stage: "msg91.retryOtp", httpStatus: 200, type: "error", code: "418", message: "AuthenticationFailure" } },
    }), {
      status: 502,
      headers: { "content-type": "application/json" },
    });
  };
  const rejectedRetry = await resendOtp("farmer@example.invalid", "login");
  assert.equal(rejectedRetry.success, false, "Provider rejection must never be reported as a sent OTP.");
  assert.equal(rejectedRetry.diagnostics?.msg91?.code, "418", "Sanitized provider diagnostics must reach the caller.");
  assert.deepEqual(failedProviderBodies.map(({ action }) => action), ["resend"], "Provider failure must not trigger a duplicate fresh send.");

  const sendRejected = await (async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({ success: false, error: "msg91_request_failed" }), {
      status: 502,
      headers: { "content-type": "application/json" },
    });
    return requestOtp("farmer@example.invalid", "login");
  })();
  assert.equal(sendRejected.success, false, "A rejected fresh provider send must not be shown as successful.");

  let verificationBody;
  globalThis.fetch = async (_url, init) => {
    verificationBody = JSON.parse(init.body);
    return new Response(JSON.stringify({
      success: true,
      session: { user: { id: "user-1", name: "Farmer", role: "farmer" }, createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2026-01-01T01:00:00.000Z" },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const verifiedLogin = await verifyOtp("farmer@example.invalid", "farmer", "1234", undefined, "login");
  assert.equal(verifiedLogin.success, true);
  assert.equal(verificationBody.action, "verify");
  assert.equal(verificationBody.mode, "login", "Verification must remain bound to login mode.");

  globalThis.fetch = async () => new Response(JSON.stringify({ success: false, error: "otp_expired" }), {
    status: 400,
    headers: { "content-type": "application/json" },
  });
  const failedVerification = await verifyOtp("farmer@example.invalid", "farmer", "1234", undefined, "login");
  assert.equal(failedVerification.success, false);
  assert.equal(failedVerification.session, undefined, "Expired verification must never create a client session.");

  let cancelAction;
  globalThis.fetch = async (_url, init) => {
    cancelAction = JSON.parse(init.body).action;
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  assert.equal(await cancelPendingOtp(), true);
  assert.equal(cancelAction, "cancel");
} finally {
  globalThis.fetch = originalFetch;
}

console.log("PASS: OTP fresh sends, unexpired retry, expired-state request replacement, expiry/cooldown synchronization, mode binding, provider rejection, verification, and cancellation.");

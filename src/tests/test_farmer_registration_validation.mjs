import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { INDIA_DISTRICTS_BY_STATE, INDIA_STATE_OPTIONS } from "../lib/auth/indiaAdministrativeDivisions.mjs";
import { firstFarmerRegistrationError, validateFarmerRegistration } from "../lib/auth/farmerRegistrationValidation.mjs";
import { requestOtp, verifyOtp } from "../services/authService.ts";

const validRegistration = {
  name: "  किसान साथी  ",
  phone: "9876543210",
  address: { villageOrCity: "  पुणे ", district: "Pune", state: "Maharashtra", pinCode: "411001" },
};

const accepted = validateFarmerRegistration(validRegistration);
assert.deepEqual(accepted.errors, {});
assert.equal(accepted.value.name, "किसान साथी");
assert.equal(accepted.value.address.villageOrCity, "पुणे");

assert.equal(INDIA_STATE_OPTIONS.length, 36, "All 28 states and 8 union territories must be present.");
assert.equal(new Set(INDIA_STATE_OPTIONS).size, 36, "State/UT options must be unique.");
assert.equal(Object.values(INDIA_DISTRICTS_BY_STATE).reduce((sum, districts) => sum + districts.length, 0), 785);
for (const [state, districts] of Object.entries(INDIA_DISTRICTS_BY_STATE)) {
  assert.ok(districts.length > 0, `${state} must have district options.`);
  assert.equal(new Set(districts).size, districts.length, `${state} must not contain duplicate districts.`);
}

for (const [field, change] of [
  ["name", (v) => { v.name = "   "; }],
  ["phone", (v) => { v.phone = "987654321"; }],
  ["villageOrCity", (v) => { v.address.villageOrCity = "  "; }],
  ["state", (v) => { v.address.state = "Not a state"; }],
  ["district", (v) => { v.address.district = ""; }],
  ["pinCode", (v) => { v.address.pinCode = ""; }],
]) {
  const input = structuredClone(validRegistration);
  change(input);
  assert.ok(validateFarmerRegistration(input).errors[field], `${field} must be required and validated.`);
}

assert.equal(validateFarmerRegistration({ ...validRegistration, name: "अ".repeat(120) }).value.name.length, 120);
assert.equal(validateFarmerRegistration({ ...validRegistration, name: "अ".repeat(121) }).errors.name, "name_too_long");
for (const firstDigit of ["6", "7", "8", "9"]) {
  assert.equal(validateFarmerRegistration({ ...validRegistration, phone: `${firstDigit}876543210` }).errors.phone, undefined);
}
assert.equal(validateFarmerRegistration({ ...validRegistration, phone: "5876543210" }).errors.phone, "mobile_invalid");
assert.equal(validateFarmerRegistration({ ...validRegistration, phone: "+91 9876543210" }).errors.phone, "mobile_invalid");
assert.equal(validateFarmerRegistration({ ...validRegistration, address: { ...validRegistration.address, villageOrCity: "x".repeat(121) } }).errors.villageOrCity, "village_too_long");
for (const pinCode of ["12345", "1234567", "12a456", "123 456", " 123456", "123456 "]) {
  assert.equal(validateFarmerRegistration({ ...validRegistration, address: { ...validRegistration.address, pinCode } }).errors.pinCode, "pin_invalid", `${pinCode} must be rejected unchanged.`);
}
assert.equal(validateFarmerRegistration({ ...validRegistration, address: { ...validRegistration.address, state: "Maharashtra", district: "Jaipur" } }).errors.district, "district_invalid");
assert.equal(validateFarmerRegistration({ ...validRegistration, address: { ...validRegistration.address, state: "", district: "Pune" } }).errors.state, "state_required");
assert.equal(firstFarmerRegistrationError(validateFarmerRegistration({ ...validRegistration, phone: "123" }).errors), "mobile_invalid");

const loginScreen = await readFile(new URL("../app/LoginScreen.tsx", import.meta.url), "utf8");
const route = await readFile(new URL("../app/api/auth/otp/route.ts", import.meta.url), "utf8");
const loginPage = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
assert.match(loginScreen, /onChange=\{\(e\) => \{\s*setStateName\(e\.target\.value\);\s*setDistrict\(""\);/);
assert.match(loginScreen, /INDIA_STATE_OPTIONS\.map/);
assert.match(loginScreen, /INDIA_DISTRICTS_BY_STATE\[stateName/);
assert.match(loginScreen, /validateFarmerRegistration\(registrationDetails\)[\s\S]*?requestOtp\(email\.trim\(\), authMode, registrationDetails\)/);
assert.match(loginScreen, /else if \(res\.success && res\.session\)\s*\{\s*onLoginSuccess\(res\.session\)/);
assert.match(route, /mode === "register" && !validateFarmerRegistration\(body\?\.registrationDetails\)\.value[\s\S]*?msg91Post\("sendOtp"/);
assert.match(route, /const registration = state\.mode === "register"[\s\S]*?if \(registration && !registration\.value\)[\s\S]*?msg91Post\("verifyOtp"/);
assert.match(loginPage, /onLoginSuccess=\{\(session\) => \{[\s\S]*?setAuthSession\(session\)/);

const originalFetch = globalThis.fetch;
let fetchCount = 0;
let failLoginOtp = false;
try {
  globalThis.fetch = async (_url, init) => {
    fetchCount += 1;
    const body = JSON.parse(init.body);
    if (body.action === "verify" && body.mode === "register") {
      return new Response(JSON.stringify({ success: true, registrationComplete: true }), { status: 200 });
    }
    if (body.action === "verify" && body.mode === "login") {
      if (failLoginOtp) return new Response(JSON.stringify({ success: false, error: "invalid_otp" }), { status: 401 });
      return new Response(JSON.stringify({ success: true, session: { user: { id: "test-user", role: "farmer", name: "Farmer" } } }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, expiresInSeconds: 900 }), { status: 200 });
  };

  const invalidRegistrationOtpRequest = await requestOtp("farmer@example.invalid", "register", { ...validRegistration, address: { ...validRegistration.address, pinCode: "12345" } });
  assert.equal(invalidRegistrationOtpRequest.success, false);
  assert.equal(fetchCount, 0, "Invalid registration must be rejected before any OTP API request.");
  assert.equal((await requestOtp("not-an-email", "register", validRegistration)).success, false);
  assert.equal(fetchCount, 0, "Invalid email must be rejected before any OTP API request.");

  const invalidVerification = await verifyOtp("farmer@example.invalid", "farmer", "1234", { ...validRegistration, address: { ...validRegistration.address, district: "Jaipur" } }, "register");
  assert.equal(invalidVerification.success, false);
  assert.equal(fetchCount, 0, "Invalid registration must not reach the verification API.");

  const registration = await verifyOtp("farmer@example.invalid", "farmer", "1234", validRegistration, "register");
  assert.equal(registration.success, true);
  assert.equal(registration.registrationComplete, true);
  assert.equal(registration.session, undefined, "Registration completion must not create a login session.");

  const login = await verifyOtp("farmer@example.invalid", "farmer", "1234", undefined, "login");
  assert.equal(login.success, true);
  assert.equal(login.session.user.id, "test-user");
  assert.equal(login.registrationComplete, undefined);

  failLoginOtp = true;
  const failedLogin = await verifyOtp("farmer@example.invalid", "farmer", "0000", undefined, "login");
  assert.equal(failedLogin.success, false);
  assert.equal(failedLogin.session, undefined, "A failed OTP must not return a dashboard session.");
} finally {
  globalThis.fetch = originalFetch;
}

console.log("PASS: farmer fields, 36-state/UT 785-district data, state/district matching, OTP prevalidation, and registration/login response behavior.");

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const [route, service, screen, page] = await Promise.all([
  read("../app/api/auth/otp/route.ts"),
  read("../services/authService.ts"),
  read("../app/LoginScreen.tsx"),
  read("../app/page.tsx"),
]);

assert.match(route, /if \(state\.mode === "register"\)[\s\S]*?createFarmerAccount\([\s\S]*?registrationComplete: true/);
assert.match(route, /getFarmerProfileFields[\s\S]*?full_name: validation\.value\.name[\s\S]*?phone: validation\.value\.phone[\s\S]*?village_city: validation\.value\.address\.villageOrCity[\s\S]*?district: validation\.value\.address\.district[\s\S]*?state: validation\.value\.address\.state[\s\S]*?pin_code: validation\.value\.address\.pinCode/);
assert.match(route, /createFarmerAccount[\s\S]*?email_confirm: true[\s\S]*?user_metadata: \{ full_name: profileFields\.full_name, phone: profileFields\.phone \}[\s\S]*?from\("profiles"\)\.upsert\([\s\S]*?role: "farmer", \.\.\.profileFields/);
assert.match(route, /mode === "register" && !validateFarmerRegistration\(body\?\.registrationDetails\)[\s\S]*?msg91Post\("sendOtp"/);
assert.match(route, /if \(registration && !registration\.value\)[\s\S]*?msg91Post\("verifyOtp"/);
assert.match(route, /createAuthenticatedLoginSession[\s\S]*?generateLink\(\{ type: "magiclink", email \}\)[\s\S]*?auth\.verifyOtp\([\s\S]*?token_hash: tokenHash/);
assert.match(route, /const result = NextResponse\.json\(\{ success: true, session \}\)[\s\S]*?result\.cookies\.set\(cookie\.name/);
assert.match(service, /data\.registrationComplete === true[\s\S]*?registrationComplete: true/);
assert.match(screen, /res\.success && res\.registrationComplete[\s\S]*?setAuthMode\("login"\)/);
assert.match(screen, /res\.success && res\.session[\s\S]*?onLoginSuccess\(res\.session\)/);
assert.match(screen, /validateFarmerRegistration\(registrationDetails\)[\s\S]*?requestOtp\(email\.trim\(\), authMode, registrationDetails\)/);
assert.match(page, /fetchCurrentAuthProfile\(\)\.then/);
assert.match(page, /onLoginSuccess=\{\(session\) => \{[\s\S]*?setAuthSession\(session\)/);

console.log("PASS: registration creates farmer account/profile without a session; login alone establishes the cookie session and dashboard state.");

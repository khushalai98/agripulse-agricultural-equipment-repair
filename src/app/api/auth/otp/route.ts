import { createHmac, timingSafeEqual } from "node:crypto";
import { createClient, type User } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import { isOtpAuthMode, otpModeMatches, type OtpAuthMode } from "@/lib/auth/otpMode";
import { validateFarmerRegistration } from "@/lib/auth/farmerRegistrationValidation.mjs";
import { createMsg91AccessTokenVerificationRequest, createMsg91WidgetRequest, isSuccessfulMsg91WidgetResponse } from "@/lib/auth/msg91Widget.mjs";
import { isTrustedOrigin } from "@/lib/auth/trustedOrigin.mjs";

export const runtime = "nodejs";

const STATE_COOKIE = "yantriq_msg91_email_otp";
const OTP_TTL_SECONDS = 15 * 60;
const RESEND_SECONDS = 15;
interface Msg91Diagnostic {
  stage: string;
  httpStatus: number;
  type: string;
  code: string;
  message: string;
  body: string;
}

class Msg91RequestError extends Error {
  constructor(readonly diagnostic: Msg91Diagnostic) {
    super("MSG91 rejected the request.");
  }
}

class LocalAuthError extends Error {
  constructor(readonly code: string, message: string, readonly stage: string = "authentication", readonly provider?: Msg91Diagnostic) {
    super(message);
  }
}

interface OtpState {
  email: string;
  mode: OtpAuthMode;
  reqId?: string;
  expiresAt: number;
  lastSentAt: number;
}

interface ProfileInput {
  name?: unknown;
  phone?: unknown;
  address?: {
    villageOrCity?: unknown;
    district?: unknown;
    state?: unknown;
    pinCode?: unknown;
  };
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function requiredConfig() {
  const authKey = process.env.MSG91_AUTH_KEY;
  const widgetId = process.env.MSG91_WIDGET_ID;
  if (!authKey || !widgetId) {
    throw new Error("MSG91 authentication configuration is missing.");
  }
  return { authKey, widgetId };
}

function requiredSupabaseConfig(config: ReturnType<typeof requiredConfig>) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !publishableKey || !serviceRoleKey) {
    throw new LocalAuthError("supabase_config_missing", "Supabase authentication configuration is missing.", "supabase.configuration");
  }
  return { ...config, url, publishableKey, serviceRoleKey };
}

function sanitizeDiagnosticText(value: unknown, authKey: string): string {
  if (typeof value !== "string") return "";
  return value
    .replaceAll(authKey, "[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]{10,})?\b/g, "[redacted-token]")
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+\b/g, "[redacted-key]")
    .replace(/["']?(access[-_ ]?token|token[-_ ]?auth|auth[-_ ]?token|token|authkey|authorization|cookie|otp|reqid|req_id|api[-_ ]?key|secret)["']?\s*[:=]\s*["']?[^,"'\s}]+["']?/gi, "$1=[redacted]")
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/\b[a-f0-9]{24,}\b/gi, "[redacted-id]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/\b\d{4,8}\b/g, "[redacted-number]")
    .slice(0, 500);
}

function makeMsg91Diagnostic(
  httpStatus: number,
  data: Record<string, unknown> | null,
  rawBody: string,
  authKey: string,
  redactPossibleReqId = false,
  stage = "msg91.unknown"
): Msg91Diagnostic {
  const type = typeof data?.type === "string" ? data.type.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) : "unknown";
  const code = typeof data?.code === "string" || typeof data?.code === "number"
    ? String(data.code).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)
    : "unknown";
  const rawMessage = data?.error ?? data?.description ?? data?.message;
  const message = redactPossibleReqId && typeof rawMessage === "string"
    ? "Successful Widget message omitted because it may contain reqId."
    : sanitizeDiagnosticText(rawMessage, authKey) || "No provider message returned.";
  // Include only non-secret diagnostic fields; do not echo reqId, OTP, tokens, or arbitrary fields.
  const body = data
    ? JSON.stringify({
        ...(type !== "unknown" ? { type } : {}),
        ...(code !== "unknown" ? { code } : {}),
        ...(typeof data.hasError === "boolean" ? { hasError: data.hasError } : {}),
        ...(rawMessage !== undefined ? { message } : {}),
      })
    : JSON.stringify({ response: sanitizeDiagnosticText(rawBody, authKey) || "Unreadable or empty response body." });
  return { stage, httpStatus, type, code, message, body: body.slice(0, 1200) };
}

function signState(state: OtpState, authKey: string): string {
  const payload = Buffer.from(JSON.stringify(state)).toString("base64url");
  const signature = createHmac("sha256", authKey).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function readState(req: NextRequest, authKey: string): OtpState | null {
  const value = req.cookies.get(STATE_COOKIE)?.value;
  if (!value) return null;
  const separator = value.lastIndexOf(".");
  if (separator < 1) return null;
  const payload = value.slice(0, separator);
  const suppliedSignature = Buffer.from(value.slice(separator + 1));
  const expectedSignature = Buffer.from(createHmac("sha256", authKey).update(payload).digest("base64url"));
  if (suppliedSignature.length !== expectedSignature.length || !timingSafeEqual(suppliedSignature, expectedSignature)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as OtpState;
    if (
      !normalizeEmail(parsed.email) ||
      !isOtpAuthMode(parsed.mode) ||
      (parsed.reqId !== undefined && (typeof parsed.reqId !== "string" || parsed.reqId.length < 1 || parsed.reqId.length > 2048)) ||
      !Number.isFinite(parsed.expiresAt) ||
      !Number.isFinite(parsed.lastSentAt) ||
      parsed.expiresAt <= Date.now()
    ) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function msg91Post(
  path: string,
  authKey: string,
  body: Record<string, string>
): Promise<Record<string, unknown> & { _httpStatus: number }> {
  const request = createMsg91WidgetRequest(path, authKey, body);
  const response = await fetch(request.url, { ...request.init, signal: AbortSignal.timeout(12000) });
  const rawBody = await response.text();
  let result: unknown;
  try { result = JSON.parse(rawBody); } catch {
    throw new Msg91RequestError(makeMsg91Diagnostic(response.status, null, rawBody, authKey, false, `msg91.${path}`));
  }
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new Msg91RequestError(makeMsg91Diagnostic(response.status, null, rawBody, authKey, false, `msg91.${path}`));
  }
  const data = result as Record<string, unknown>;
  if (!isSuccessfulMsg91WidgetResponse(response.ok, data)) {
    throw new Msg91RequestError(makeMsg91Diagnostic(response.status, data, rawBody, authKey, false, `msg91.${path}`));
  }
  return { ...data, _httpStatus: response.status };
}

async function verifyMsg91AccessToken(accessToken: string, authKey: string): Promise<Record<string, unknown>> {
  const request = createMsg91AccessTokenVerificationRequest(authKey, accessToken);
  const response = await fetch(request.url, {
    ...request.init,
    signal: AbortSignal.timeout(12000),
  });
  const rawBody = await response.text();
  let data: unknown;
  try { data = JSON.parse(rawBody); } catch {
    throw new Msg91RequestError(makeMsg91Diagnostic(response.status, null, rawBody, authKey, false, "msg91.verifyAccessToken"));
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Msg91RequestError(makeMsg91Diagnostic(response.status, null, rawBody, authKey, false, "msg91.verifyAccessToken"));
  }
  const result = data as Record<string, unknown>;
  if (!isSuccessfulMsg91WidgetResponse(response.ok, result)) {
    throw new Msg91RequestError(makeMsg91Diagnostic(response.status, result, rawBody, authKey, false, "msg91.verifyAccessToken"));
  }
  return result;
}

function setStateCookie(response: NextResponse, value: string, maxAge: number) {
  response.cookies.set(STATE_COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge,
  });
}

function clearStateCookie(response: NextResponse) {
  response.cookies.set(STATE_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

function localDiagnostic(code: string, stage: string, message: string) {
  return process.env.NODE_ENV !== "production"
    ? { diagnostics: { local: { code, stage, message } } }
    : {};
}

function createAdminClient(url: string, serviceRoleKey: string) {
  return createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
}

async function findUserByEmail(admin: ReturnType<typeof createAdminClient>, email: string): Promise<User | null> {
  for (let page = 1; page <= 50; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new LocalAuthError("supabase_user_lookup_failed", "Supabase user lookup failed.", "supabase.user_lookup");
    const match = data.users.find((candidate) => candidate.email?.toLowerCase() === email);
    if (match) return match;
    if (data.users.length < 1000) return null;
  }
  throw new LocalAuthError("supabase_user_lookup_limit", "Supabase user lookup exceeded its safety bound.", "supabase.user_lookup");
}

function getFarmerProfileFields(registration: ProfileInput | undefined) {
  const validation = validateFarmerRegistration(registration);
  if (!validation.value) {
    throw new LocalAuthError("registration_details_invalid", "Complete farmer registration details with valid values.", "profile.validation");
  }
  return {
    full_name: validation.value.name,
    phone: validation.value.phone,
    village_city: validation.value.address.villageOrCity,
    district: validation.value.address.district,
    state: validation.value.address.state,
    pin_code: validation.value.address.pinCode,
  };
}

async function createFarmerAccount(
  config: ReturnType<typeof requiredSupabaseConfig>,
  email: string,
  registration: ProfileInput | undefined
) {
  const admin = createAdminClient(config.url, config.serviceRoleKey);
  if (await findUserByEmail(admin, email)) {
    throw new LocalAuthError("account_exists", "An account already exists for this email. Sign in instead.", "supabase.user_lookup");
  }

  const profileFields = getFarmerProfileFields(registration);
  const { data, error } = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { full_name: profileFields.full_name, phone: profileFields.phone },
  });
  if (error || !data.user) {
    // A concurrent signup may have created the address after the first lookup.
    if (await findUserByEmail(admin, email)) {
      throw new LocalAuthError("account_exists", "An account already exists for this email. Sign in instead.", "supabase.user_lookup");
    }
    throw new LocalAuthError("supabase_user_create_failed", "Supabase user creation failed.", "supabase.user_create");
  }

  const { error: profileError } = await admin.from("profiles").upsert(
    { id: data.user.id, role: "farmer", ...profileFields },
    { onConflict: "id" }
  );
  if (profileError) {
    // Do not leave a half-registered account that cannot complete signup.
    const { error: cleanupError } = await admin.auth.admin.deleteUser(data.user.id);
    if (cleanupError) {
      throw new LocalAuthError("supabase_profile_rollback_failed", "Profile creation failed and account cleanup needs administrator attention.", "supabase.profile_rollback");
    }
    throw new LocalAuthError("supabase_profile_create_failed", "Supabase profile creation failed.", "supabase.profile_create");
  }
}

async function createAuthenticatedLoginSession(
  req: NextRequest,
  config: ReturnType<typeof requiredSupabaseConfig>,
  email: string,
  cookieChanges: Array<{ name: string; value: string; options?: any }>
) {
  const admin = createAdminClient(config.url, config.serviceRoleKey);
  let user = await findUserByEmail(admin, email);
  if (!user) throw new LocalAuthError("account_not_found", "No registered account was found. Register first.", "supabase.user_lookup");
  if (!user.email_confirmed_at) {
    const { data, error } = await admin.auth.admin.updateUserById(user.id, { email_confirm: true });
    if (error || !data.user) throw new LocalAuthError("supabase_email_confirm_failed", "Supabase email confirmation failed.", "supabase.user_confirm");
    user = data.user;
  }

  const { data: existingProfile, error: profileReadError } = await admin
    .from("profiles")
    .select("id")
    .eq("id", user.id)
    .maybeSingle();
  if (profileReadError) throw new LocalAuthError("supabase_profile_read_failed", "Supabase profile lookup failed.", "supabase.profile_lookup");
  if (!existingProfile) throw new LocalAuthError("supabase_profile_missing", "Supabase profile was not found for this account.", "supabase.profile_lookup");

  const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const tokenHash = linkData?.properties?.hashed_token;
  if (linkError || !tokenHash) throw new LocalAuthError("supabase_link_create_failed", "Supabase sign-in token generation failed.", "supabase.magic_link");

  const sessionClient = createServerClient(config.url, config.publishableKey, {
    cookies: {
      getAll() { return req.cookies.getAll(); },
      setAll(cookiesToSet) { cookieChanges.push(...cookiesToSet); },
    },
  });
  const { data: authData, error: sessionError } = await sessionClient.auth.verifyOtp({
    token_hash: tokenHash,
    type: "magiclink",
  });
  if (sessionError || !authData.session || !authData.user || authData.user.id !== user.id) {
    throw new LocalAuthError("supabase_session_exchange_failed", "Supabase session exchange failed.", "supabase.session_exchange");
  }

  const { data: profile, error: sessionProfileError } = await sessionClient
    .from("profiles")
    .select("id, role, full_name, phone, village_city, district, state, pin_code")
    .eq("id", authData.user.id)
    .single();
  if (sessionProfileError || !profile) throw new LocalAuthError("authenticated_profile_lookup_failed", "Authenticated profile lookup failed.", "supabase.authenticated_profile");

  const role = profile.role === "technician" ? "technician" : "farmer";
  const name = profile.full_name || email;
  const userProfile = {
    id: profile.id,
    email: authData.user.email || email,
    phone: profile.phone || "",
    role,
    name,
    nameHi: name,
    isNewUser: false,
    address: {
      villageOrCity: profile.village_city || "",
      district: profile.district || "",
      state: profile.state || "",
      pinCode: profile.pin_code || undefined,
    },
    villageOrArea: [profile.village_city, profile.district].filter(Boolean).join(", "),
  };
  return {
    token: "",
    user: userProfile,
    createdAt: new Date().toISOString(),
    expiresAt: new Date((authData.session.expires_at || Math.floor(Date.now() / 1000 + 3600)) * 1000).toISOString(),
    isNewUser: false,
  };
}

export async function POST(req: NextRequest) {
  if (!isTrustedOrigin(req.headers.get("origin"), req.url, process.env.YANTRIQ_TRUSTED_ORIGINS)) {
    return NextResponse.json({ success: false, error: "forbidden" }, { status: 403 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "invalid_request" }, { status: 400 });
  }
  if (body?.action === "cancel") {
    const result = NextResponse.json({ success: true });
    clearStateCookie(result);
    return result;
  }

  let config: ReturnType<typeof requiredConfig>;
  try {
    config = requiredConfig();
  } catch {
    return NextResponse.json({ success: false, error: "auth_not_configured" }, { status: 503 });
  }

  let otpProviderVerified = false;
  try {
    const action = body?.action;

    if (action === "widgetStart") {
      const email = normalizeEmail(body?.email);
      const mode = body?.mode;
      if (!email) return NextResponse.json({ success: false, error: "invalid_email" }, { status: 400 });
      if (!isOtpAuthMode(mode)) return NextResponse.json({ success: false, error: "invalid_mode" }, { status: 400 });
      if (mode === "register" && !validateFarmerRegistration(body?.registrationDetails).value) {
        return NextResponse.json({ success: false, error: "registration_details_invalid" }, { status: 400 });
      }
      const state: OtpState = { email, mode, expiresAt: Date.now() + OTP_TTL_SECONDS * 1000, lastSentAt: Date.now() };
      const result = NextResponse.json({ success: true, expiresInSeconds: OTP_TTL_SECONDS, resendAfterSeconds: RESEND_SECONDS });
      setStateCookie(result, signState(state, config.authKey), OTP_TTL_SECONDS);
      return result;
    }

    if (action === "widgetVerify") {
      const state = readState(req, config.authKey);
      if (!state) return NextResponse.json({ success: false, error: "otp_expired" }, { status: 400 });
      const mode = body?.mode;
      if (!isOtpAuthMode(mode) || !otpModeMatches(state.mode, mode)) {
        return NextResponse.json({ success: false, error: "otp_mode_mismatch" }, { status: 409 });
      }
      const accessToken = typeof body?.accessToken === "string" ? body.accessToken : "";
      if (!accessToken || accessToken.length > 20000) {
        return NextResponse.json({ success: false, error: "msg91_access_token_missing" }, { status: 400 });
      }
      const verified = await verifyMsg91AccessToken(accessToken, config.authKey);
      const verifiedEmail = normalizeEmail(verified.message);
      if (!verifiedEmail || verifiedEmail !== state.email) {
        throw new LocalAuthError("verified_email_mismatch", "MSG91 token verification did not confirm the requested email.", "msg91.verifyAccessToken");
      }
      const supabaseConfig = requiredSupabaseConfig(config);
      if (state.mode === "register") {
        const registration = validateFarmerRegistration(body?.registrationDetails);
        if (!registration.value) {
          return NextResponse.json({ success: false, error: "registration_details_invalid" }, { status: 400 });
        }
        await createFarmerAccount(supabaseConfig, verifiedEmail, registration.value);
        const result = NextResponse.json({ success: true, registrationComplete: true });
        clearStateCookie(result);
        return result;
      }
      const cookieChanges: Array<{ name: string; value: string; options?: any }> = [];
      const session = await createAuthenticatedLoginSession(req, supabaseConfig, verifiedEmail, cookieChanges);
      const result = NextResponse.json({ success: true, session });
      for (const cookie of cookieChanges) result.cookies.set(cookie.name, cookie.value, cookie.options);
      clearStateCookie(result);
      return result;
    }

    if (action === "send") {
      const email = normalizeEmail(body?.email);
      if (!email) return NextResponse.json({ success: false, error: "invalid_email" }, { status: 400 });
      const mode = body?.mode;
      if (!isOtpAuthMode(mode)) {
        return NextResponse.json({ success: false, error: "invalid_mode", ...localDiagnostic("invalid_auth_mode", "local.otp_request", "Choose signup or login before requesting an OTP.") }, { status: 400 });
      }
      if (mode === "register" && !validateFarmerRegistration(body?.registrationDetails).value) {
        return NextResponse.json({ success: false, error: "registration_details_invalid", ...localDiagnostic("registration_details_invalid", "local.profile_validation", "Complete every farmer registration field with valid values.") }, { status: 400 });
      }
      const response = await msg91Post("sendOtp", config.authKey, { widgetId: config.widgetId, identifier: email });
      const reqId = typeof response.message === "string" ? response.message : typeof response.reqId === "string" ? response.reqId : "";
      if (!reqId || reqId.length > 2048) {
        const diagnostic = makeMsg91Diagnostic(
          Number(response._httpStatus) || 0,
          response,
          JSON.stringify(response),
          config.authKey,
          true,
          "msg91.sendOtp"
        );
        throw new LocalAuthError("reqid_missing", "The successful MSG91 response did not include a usable reqId.", "msg91.sendOtp", diagnostic);
      }
      const state: OtpState = { email, mode, reqId, expiresAt: Date.now() + OTP_TTL_SECONDS * 1000, lastSentAt: Date.now() };
      const result = NextResponse.json({
        success: true,
        expiresInSeconds: OTP_TTL_SECONDS,
        resendAfterSeconds: RESEND_SECONDS,
        provider: { httpStatus: response._httpStatus, type: response.type },
      });
      setStateCookie(result, signState(state, config.authKey), OTP_TTL_SECONDS);
      return result;
    }

    if (action === "resend") {
      const email = normalizeEmail(body?.email);
      if (!email) return NextResponse.json({ success: false, error: "invalid_email" }, { status: 400 });
      const mode = body?.mode;
      if (!isOtpAuthMode(mode)) {
        return NextResponse.json({ success: false, error: "invalid_mode", ...localDiagnostic("invalid_auth_mode", "local.otp_resend", "Choose signup or login before resending an OTP.") }, { status: 400 });
      }
      if (mode === "register" && !validateFarmerRegistration(body?.registrationDetails).value) {
        return NextResponse.json({ success: false, error: "registration_details_invalid", ...localDiagnostic("registration_details_invalid", "local.profile_validation", "Complete every farmer registration field with valid values.") }, { status: 400 });
      }
      const state = readState(req, config.authKey);
      if (!state) return NextResponse.json({ success: false, error: "otp_expired", ...localDiagnostic("otp_state_invalid", "local.otp_state", "OTP request state is missing, invalid, expired, or no longer matches the active server configuration.") }, { status: 400 });
      if (state.email !== email || !otpModeMatches(state.mode, mode)) {
        return NextResponse.json({ success: false, error: "otp_mode_mismatch", ...localDiagnostic("otp_mode_mismatch", "local.otp_resend", "The pending OTP belongs to a different email or authentication flow. Request a new code in the intended flow.") }, { status: 409 });
      }
      const waitSeconds = Math.max(0, Math.ceil((state.lastSentAt + RESEND_SECONDS * 1000 - Date.now()) / 1000));
      if (waitSeconds > 0) return NextResponse.json({ success: false, error: "resend_too_soon", retryAfterSeconds: waitSeconds, ...localDiagnostic("resend_too_soon", "local.resend_limit", "The configured resend interval has not elapsed yet.") }, { status: 429 });
      if (!state.reqId) {
        return NextResponse.json({ success: false, error: "otp_request_not_resendable", ...localDiagnostic("otp_request_not_resendable", "local.otp_resend", "This OTP was issued by the browser widget and must be resent through the widget.") }, { status: 400 });
      }
      await msg91Post("retryOtp", config.authKey, { widgetId: config.widgetId, reqId: state.reqId });
      const updated = { ...state, lastSentAt: Date.now() };
      const result = NextResponse.json({ success: true, mode: state.mode, resendAfterSeconds: RESEND_SECONDS, expiresInSeconds: Math.max(0, Math.floor((state.expiresAt - Date.now()) / 1000)) });
      setStateCookie(result, signState(updated, config.authKey), Math.max(1, Math.floor((state.expiresAt - Date.now()) / 1000)));
      return result;
    }

    if (action === "verify") {
      const state = readState(req, config.authKey);
      if (!state) return NextResponse.json({ success: false, error: "otp_expired", ...localDiagnostic("otp_state_invalid", "local.otp_state", "OTP request state is missing, invalid, expired, or no longer matches the active server configuration.") }, { status: 400 });
      const mode = body?.mode;
      if (!isOtpAuthMode(mode)) {
        return NextResponse.json({ success: false, error: "invalid_mode", ...localDiagnostic("invalid_auth_mode", "local.otp_verify", "The request must include the selected signup or login mode.") }, { status: 400 });
      }
      if (!otpModeMatches(state.mode, mode)) {
        return NextResponse.json({ success: false, error: "otp_mode_mismatch", ...localDiagnostic("otp_mode_mismatch", "local.otp_mode", "The OTP was requested for a different authentication mode. Request a new code in the intended mode.") }, { status: 409 });
      }
      const otp = typeof body?.otp === "string" ? body.otp : "";
      if (!/^\d{4}$/.test(otp)) return NextResponse.json({ success: false, error: "invalid_otp", ...localDiagnostic("invalid_otp_format", "local.otp_input", "A four-digit code is required.") }, { status: 400 });
      const registration = state.mode === "register"
        ? validateFarmerRegistration(body?.registrationDetails)
        : undefined;
      if (registration && !registration.value) {
        return NextResponse.json({ success: false, error: "registration_details_invalid", ...localDiagnostic("registration_details_invalid", "local.profile_validation", "Complete every farmer registration field with valid values.") }, { status: 400 });
      }

      if (!state.reqId) {
        return NextResponse.json({ success: false, error: "otp_request_not_verifiable", ...localDiagnostic("otp_request_not_verifiable", "local.otp_verify", "This OTP was issued by the browser widget and must be verified through the widget access-token flow.") }, { status: 400 });
      }
      const verification = await msg91Post("verifyOtp", config.authKey, { widgetId: config.widgetId, reqId: state.reqId, otp });
      // MSG91 consumes this request ID once it accepts the OTP. Never leave a
      // retryable cookie behind if a later verification/session step fails.
      otpProviderVerified = true;
      const accessToken = typeof verification.message === "string" ? verification.message : "";
      if (!accessToken || accessToken.length > 20000) {
        throw new LocalAuthError("msg91_access_token_missing", "MSG91 verification did not return a usable access token.", "msg91.verifyOtp");
      }
      const verified = await msg91Post("verifyAccessToken", config.authKey, { "access-token": accessToken });
      const verifiedEmail = normalizeEmail(verified.message);
      if (!verifiedEmail || verifiedEmail !== state.email) {
        throw new LocalAuthError("verified_email_mismatch", "MSG91 token verification did not confirm the requested email.", "msg91.verifyAccessToken");
      }

      const supabaseConfig = requiredSupabaseConfig(config);
      if (state.mode === "register") {
        await createFarmerAccount(supabaseConfig, verifiedEmail, registration?.value);
        const result = NextResponse.json({ success: true, registrationComplete: true });
        clearStateCookie(result);
        return result;
      }

      const cookieChanges: Array<{ name: string; value: string; options?: any }> = [];
      const session = await createAuthenticatedLoginSession(req, supabaseConfig, verifiedEmail, cookieChanges);
      const result = NextResponse.json({ success: true, session });
      for (const cookie of cookieChanges) result.cookies.set(cookie.name, cookie.value, cookie.options);
      clearStateCookie(result);
      return result;
    }

    return NextResponse.json({ success: false, error: "invalid_action" }, { status: 400 });
  } catch (error) {
    const diagnosticsEnabled = process.env.NODE_ENV !== "production";
    if (error instanceof Msg91RequestError) {
      // Log only sanitized provider diagnostics. Never log auth keys, email, OTP, reqId, or tokens.
      console.error("[yantriq-auth] MSG91 request failed", {
        stage: error.diagnostic.stage,
        httpStatus: error.diagnostic.httpStatus,
        type: error.diagnostic.type,
        code: error.diagnostic.code,
        message: error.diagnostic.message,
        body: error.diagnostic.body,
      });
      const result = NextResponse.json({
        success: false,
        error: "msg91_request_failed",
        ...(diagnosticsEnabled ? {
          diagnostics: {
            local: { code: "msg91_rejected", stage: error.diagnostic.stage, message: "MSG91 rejected the request; see sanitized provider details." },
            msg91: error.diagnostic,
          },
        } : {}),
      }, { status: 502 });
      const alreadyVerified = error.diagnostic.stage === "msg91.verifyOtp"
        && (error.diagnostic.code === "703" || /already verified/i.test(error.diagnostic.message));
      if (otpProviderVerified || alreadyVerified) clearStateCookie(result);
      return result;
    }
    const localCode = error instanceof LocalAuthError ? error.code : "authentication_failed";
    const localMessage = error instanceof Error ? sanitizeDiagnosticText(error.message, config.authKey) : "Unexpected authentication error.";
    console.error("[yantriq-auth] OTP handler failed", {
      code: localCode,
      stage: error instanceof LocalAuthError ? error.stage : "authentication.unknown",
      message: localMessage || "No local error message.",
    });
    const msg91Summary = error instanceof LocalAuthError ? error.provider : undefined;
    const result = NextResponse.json({
      success: false,
      error: localCode === "authentication_failed" ? "authentication_failed" : localCode,
      ...(diagnosticsEnabled ? {
        diagnostics: {
          local: {
            code: localCode,
            stage: error instanceof LocalAuthError ? error.stage : "authentication.unknown",
            message: localMessage || "No local error message.",
          },
          ...(msg91Summary ? { msg91: msg91Summary } : {}),
        },
      } : {}),
    }, { status: 502 });
    if (otpProviderVerified) clearStateCookie(result);
    return result;
  }
}

/** Supabase-backed authentication helpers for the YANTRIQ client. */

import type { OtpAuthMode } from "../lib/auth/otpMode";
import { validateFarmerRegistration } from "../lib/auth/farmerRegistrationValidation.mjs";
import { sendMsg91WidgetOtp, retryMsg91WidgetOtp, verifyMsg91WidgetOtp } from "../lib/auth/msg91ClientWidget";

export type UserRole = "farmer" | "technician" | "FARMER" | "TECHNICIAN";

export function isTechnicianRole(role?: string): boolean {
  return role?.trim().toLowerCase() === "technician" || role?.trim().toLowerCase() === "tech";
}

export function isFarmerRole(role?: string): boolean {
  return role?.trim().toLowerCase() === "farmer";
}

export function normalizeRole(role?: string): "farmer" | "technician" {
  return isTechnicianRole(role) ? "technician" : "farmer";
}

export interface UserAddress {
  villageOrCity: string;
  district: string;
  state: string;
  pinCode?: string;
}

export interface RegistrationInput {
  name: string;
  phone?: string;
  address?: UserAddress;
}

export interface AuthUser {
  id: string;
  email?: string;
  phone: string;
  role: UserRole;
  name: string;
  nameHi: string;
  villageOrArea?: string;
  address?: UserAddress;
  isNewUser: boolean;
  avatarIcon?: string;
  rating?: number;
  skills?: string[];
  serviceArea?: string;
  available?: boolean;
  machinesLinked?: string[];
  location?: { latitude: number; longitude: number; village?: string; district?: string; state?: string };
  createdAt?: string;
  updatedAt?: string;
}

/** UI profile snapshot only; Supabase session credentials are kept in HttpOnly cookies. */
export interface AuthSession {
  user: AuthUser;
  createdAt: string;
  expiresAt: string;
}

export interface OtpRequestResult {
  success: boolean;
  messageHi: string;
  messageEn: string;
  phone: string;
  role: UserRole;
  expiresInSeconds?: number;
  resendAfterSeconds?: number;
  isExistingUser: boolean;
  error?: string;
  retryAfterSeconds?: number;
  diagnostics?: OtpRequestDiagnostics;
}

export interface OtpRequestDiagnostics {
  local?: { code?: string; stage?: string; message?: string };
  msg91?: { stage?: string; httpStatus?: number; type?: string; code?: string; message?: string };
}

export interface OtpVerifyResult {
  success: boolean;
  session?: AuthSession;
  registrationComplete?: boolean;
  messageHi: string;
  messageEn: string;
  isNewUser?: boolean;
  error?: string;
  diagnostics?: OtpRequestDiagnostics;
}

export function isValidIndianMobileNumber(phone: string): boolean {
  const cleaned = phone.replace(/\D/g, "");
  return /^[6-9]\d{9}$/.test(cleaned);
}

export function cleanPhoneNumber(phone: string): string {
  const cleaned = phone.replace(/\D/g, "");
  return cleaned.length === 12 && cleaned.startsWith("91") ? cleaned.slice(2) : cleaned;
}

function isValidEmail(email: string): boolean {
  return email.trim().length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function localizedError(error: string | undefined, fallbackHi: string, fallbackEn: string) {
  if (error === "account_exists") return { hi: "इस ईमेल से खाता पहले से मौजूद है। कृपया लॉगिन करें और नया OTP मंगाएं।", en: "An account already exists for this email. Sign in with a fresh code." };
  if (error === "account_not_found") return { hi: "इस ईमेल से खाता नहीं मिला। पहले किसान रजिस्ट्रेशन करें।", en: "No account was found for this email. Register first." };
  if (error === "registration_details_invalid") return { hi: "कृपया रजिस्ट्रेशन के सभी विवरण सही ढंग से भरें।", en: "Complete all farmer registration fields with valid values." };
  if (error === "otp_mode_mismatch") return { hi: "यह OTP दूसरे फ़्लो के लिए था। कृपया सही फ़्लो चुनकर नया OTP मंगाएं।", en: "This code belongs to a different flow. Choose the correct flow and request a new code." };
  if (error === "resend_too_soon") return { hi: "कृपया OTP दोबारा भेजने से पहले कुछ सेकंड प्रतीक्षा करें।", en: "Please wait before requesting another code." };
  if (error === "otp_expired") return { hi: "OTP की समय सीमा समाप्त हो गई है। कृपया नया OTP मंगाएं।", en: "The code expired. Please request a new one." };
  if (error === "invalid_email") return { hi: "कृपया मान्य ईमेल पता दर्ज करें।", en: "Enter a valid email address." };
  return { hi: fallbackHi, en: fallbackEn };
}

function sanitizeDiagnosticMessage(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const sanitized = value
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]{10,})?\b/g, "[redacted-token]")
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+\b/gi, "[redacted-key]")
    .replace(/(["']?(?:authkey|access[-_ ]?token|tokenauth|token|authorization|cookie|set-cookie|otp|reqid|req_id|email|secret)["']?\s*[:=]\s*["']?)[^,"'\s}]+/gi, "$1[redacted]")
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/\b\+?\d[\d .()-]{7,}\d\b/g, "[redacted-number]")
    .replace(/\b[a-f0-9]{24,}\b/gi, "[redacted-id]")
    .replace(/\b\d{4,8}\b/g, "[redacted-number]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 300)
    .trim();
  return sanitized || undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOtpDiagnostics(value: unknown): OtpRequestDiagnostics | undefined {
  if (!isRecord(value)) return undefined;

  const diagnostics: OtpRequestDiagnostics = {};
  if (isRecord(value.local)) {
    const code = typeof value.local.code === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value.local.code)
      ? value.local.code
      : undefined;
    const message = sanitizeDiagnosticMessage(value.local.message);
    const stage = typeof value.local.stage === "string" && /^[a-zA-Z][a-zA-Z0-9_.-]{1,64}$/.test(value.local.stage)
      ? value.local.stage
      : undefined;
    if (code || stage || message) diagnostics.local = { code, stage, message };
  }
  if (isRecord(value.msg91)) {
    const stage = typeof value.msg91.stage === "string" && /^msg91\.[a-zA-Z][a-zA-Z0-9_-]{1,32}$/.test(value.msg91.stage)
      ? value.msg91.stage
      : undefined;
    const status = typeof value.msg91.httpStatus === "number" && Number.isInteger(value.msg91.httpStatus)
      && value.msg91.httpStatus >= 100 && value.msg91.httpStatus <= 599
      ? value.msg91.httpStatus
      : undefined;
    const type = typeof value.msg91.type === "string" && /^[a-zA-Z0-9_-]{1,32}$/.test(value.msg91.type)
      ? value.msg91.type
      : undefined;
    const code = (typeof value.msg91.code === "string" || typeof value.msg91.code === "number")
      && /^[a-zA-Z0-9_-]{1,32}$/.test(String(value.msg91.code))
      ? String(value.msg91.code)
      : undefined;
    const message = sanitizeDiagnosticMessage(value.msg91.message);
    if (stage || status || type || code || message) diagnostics.msg91 = { stage, httpStatus: status, type, code, message };
  }

  return diagnostics.local || diagnostics.msg91 ? diagnostics : undefined;
}

export async function requestOtp(email: string, mode: OtpAuthMode, registrationDetails?: RegistrationInput): Promise<OtpRequestResult> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!isValidEmail(normalizedEmail)) {
    return { success: false, phone: normalizedEmail, role: "farmer", isExistingUser: false, error: "invalid_email", messageHi: "कृपया मान्य ईमेल पता दर्ज करें।", messageEn: "Enter a valid email address." };
  }
  const validatedRegistration = mode === "register" ? validateFarmerRegistration(registrationDetails) : undefined;
  if (validatedRegistration && !validatedRegistration.value) {
    return { success: false, phone: normalizedEmail, role: "farmer", isExistingUser: false, error: "registration_details_invalid", messageHi: "कृपया रजिस्ट्रेशन के सभी विवरण सही ढंग से भरें।", messageEn: "Complete all farmer registration fields with valid values." };
  }
  try {
    const response = await fetch("/api/auth/otp", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "widgetStart", email: normalizedEmail, mode, ...(validatedRegistration?.value ? { registrationDetails: validatedRegistration.value } : {}) }),
    });
    const data = await response.json();
    if (!response.ok || !data.success) {
      const copy = localizedError(data.error, "ईमेल OTP शुरू नहीं हो सका।", "Could not start email verification.");
      return { success: false, phone: normalizedEmail, role: "farmer", isExistingUser: false, error: data.error || "otp_start_failed", diagnostics: readOtpDiagnostics(data.diagnostics), messageHi: copy.hi, messageEn: copy.en };
    }
    await sendMsg91WidgetOtp(normalizedEmail);
    return { success: true, phone: normalizedEmail, role: "farmer", isExistingUser: false, expiresInSeconds: data.expiresInSeconds, resendAfterSeconds: data.resendAfterSeconds, messageHi: `OTP ${normalizedEmail} पर भेजा गया है।`, messageEn: `A verification code was sent to ${normalizedEmail}.` };
    if (!response.ok || !data.success) {
      const copy = localizedError(data.error, "ईमेल पर OTP भेजा नहीं जा सका। कृपया पुनः प्रयास करें।", "Could not send the email code. Please try again.");
      return { success: false, phone: normalizedEmail, role: "farmer", isExistingUser: false, error: data.error || "otp_send_failed", retryAfterSeconds: data.retryAfterSeconds, diagnostics: readOtpDiagnostics(data.diagnostics), messageHi: copy.hi, messageEn: copy.en };
    }
    return { success: true, phone: normalizedEmail, role: "farmer", isExistingUser: false, expiresInSeconds: data.expiresInSeconds, resendAfterSeconds: data.resendAfterSeconds, messageHi: `OTP ${normalizedEmail} पर भेजा गया है।`, messageEn: `A verification code was sent to ${normalizedEmail}.` };
  } catch {
    return { success: false, phone: normalizedEmail, role: "farmer", isExistingUser: false, error: "network_error", messageHi: "नेटवर्क त्रुटि: कृपया इंटरनेट कनेक्शन जांचें।", messageEn: "Network error. Please check your connection." };
  }
}

export async function resendOtp(email: string, mode: OtpAuthMode, registrationDetails?: RegistrationInput): Promise<OtpRequestResult> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!isValidEmail(normalizedEmail)) {
    return { success: false, phone: normalizedEmail, role: "farmer", isExistingUser: false, error: "invalid_email", messageHi: "कृपया मान्य ईमेल पता दर्ज करें।", messageEn: "Enter a valid email address." };
  }
  const validatedRegistration = mode === "register" ? validateFarmerRegistration(registrationDetails) : undefined;
  if (validatedRegistration && !validatedRegistration.value) {
    return { success: false, phone: normalizedEmail, role: "farmer", isExistingUser: false, error: "registration_details_invalid", messageHi: "कृपया रजिस्ट्रेशन के सभी विवरण सही ढंग से भरें।", messageEn: "Complete all farmer registration fields with valid values." };
  }

  try {
    await retryMsg91WidgetOtp();
    return { success: true, phone: normalizedEmail, role: "farmer", isExistingUser: false, expiresInSeconds: 15 * 60, resendAfterSeconds: 15, messageHi: "OTP दोबारा भेजने का अनुरोध स्वीकार हुआ है। ईमेल जांचें।", messageEn: "The resend request was accepted. Check your email." };
    if (!response.ok || !data.success) {
      // An expired/missing signed OTP state cannot be retried: MSG91 retry
      // requires the original reqId. Start a fresh send to obtain a new reqId
      // and a new server-side expiry window instead.
      if (data.error === "otp_expired") {
        return requestOtp(normalizedEmail, mode, validatedRegistration?.value);
      }
      const copy = localizedError(data.error, "OTP दोबारा भेजा नहीं जा सका।", "Could not resend the verification code.");
      return { success: false, phone: normalizedEmail, role: "farmer", isExistingUser: false, error: data.error || "otp_resend_failed", retryAfterSeconds: data.retryAfterSeconds, diagnostics: readOtpDiagnostics(data.diagnostics), messageHi: copy.hi, messageEn: copy.en };
    }
    return { success: true, phone: normalizedEmail, role: "farmer", isExistingUser: false, expiresInSeconds: data.expiresInSeconds, resendAfterSeconds: data.resendAfterSeconds, messageHi: "OTP दोबारा भेजने का अनुरोध स्वीकार हुआ है। ईमेल जांचें।", messageEn: "The resend request was accepted. Check your email." };
  } catch {
    return { success: false, phone: normalizedEmail, role: "farmer", isExistingUser: false, error: "network_error", messageHi: "नेटवर्क त्रुटि: कृपया इंटरनेट कनेक्शन जांचें।", messageEn: "Network error. Please try again." };
  }
}

/** Abandon the browser's pending OTP request without verifying or resending it. */
export async function cancelPendingOtp(): Promise<boolean> {
  try {
    const response = await fetch("/api/auth/otp", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "cancel" }),
    });
    const data = await response.json();
    return response.ok && data.success === true;
  } catch {
    return false;
  }
}

export async function verifyOtp(
  _email: string,
  _role: UserRole,
  enteredOtp: string,
  registrationDetails?: RegistrationInput,
  mode: "register" | "login" = "register"
): Promise<OtpVerifyResult> {
  const otp = enteredOtp.replace(/\D/g, "");
  if (!/^\d{4}$/.test(otp)) {
    return { success: false, error: "invalid_format", messageHi: "कृपया 4 अंकों का OTP दर्ज करें।", messageEn: "Enter the 4-digit verification code." };
  }
  const validatedRegistration = mode === "register" ? validateFarmerRegistration(registrationDetails) : undefined;
  if (validatedRegistration && !validatedRegistration.value) {
    return { success: false, error: "registration_details_invalid", messageHi: "कृपया रजिस्ट्रेशन के सभी विवरण सही ढंग से भरें।", messageEn: "Complete all farmer registration fields with valid values." };
  }
  try {
    const accessToken = await verifyMsg91WidgetOtp(otp);
    const response = await fetch("/api/auth/otp", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "widgetVerify", accessToken, mode, ...(validatedRegistration?.value ? { registrationDetails: validatedRegistration.value } : {}) }),
    });
    const data = await response.json();
    if (response.ok && data.success === true && data.registrationComplete === true) {
      return {
        success: true,
        registrationComplete: true,
        messageHi: "रजिस्ट्रेशन पूरा हुआ। अब लॉगिन में नया OTP मंगाकर प्रवेश करें।",
        messageEn: "Registration is complete. Sign in with a fresh verification code.",
      };
    }
    if (!response.ok || !data.success || !data.session?.user) {
      const copy = localizedError(data.error, "OTP सत्यापन विफल हुआ। कृपया कोड जांचें और पुनः प्रयास करें।", "Verification failed. Check the code and try again.");
      return { success: false, error: data.error || "verification_failed", diagnostics: readOtpDiagnostics(data.diagnostics), messageHi: copy.hi, messageEn: copy.en };
    }
    return { success: true, session: data.session, isNewUser: data.isNewUser === true, messageHi: `नमस्ते, ${data.session.user.name} 👋`, messageEn: "Login successful." };
  } catch {
    return { success: false, error: "network_error", messageHi: "नेटवर्क त्रुटि: कृपया इंटरनेट कनेक्शन जांचें।", messageEn: "Network error. Please try again." };
  }
}

export async function fetchCurrentAuthProfile(): Promise<{ success: boolean; user?: AuthUser; role?: string; error?: string }> {
  try {
    const response = await fetch("/api/auth/me", { credentials: "same-origin", cache: "no-store" });
    const data = await response.json();
    return response.ok && data.success
      ? { success: true, user: data.user, role: data.role || data.user?.role }
      : { success: false, error: response.status === 401 ? "http_401" : `http_${response.status}` };
  } catch {
    return { success: false, error: "network_error" };
  }
}

/** There is no local-storage session fallback; the authenticated session is HttpOnly-cookie based. */
export function getStoredSession(): AuthSession | null {
  return null;
}

export async function clearStoredSession(): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
  } catch {
    // The UI still leaves the authenticated area; the server cookie expires independently.
  }
  try {
    localStorage.removeItem("agripulse_auth_session_v1");
    localStorage.removeItem("agripulse_active_otp_v1");
    localStorage.removeItem("agripulse_registered_users_v1");
  } catch {
    // Storage may be unavailable.
  }
}

export async function registerNewTechnician(): Promise<OtpVerifyResult> {
  return { success: false, error: "technician_role_not_self_assignable", messageHi: "टेक्नीशियन खाते केवल अधिकृत प्रक्रिया से बनाए जाते हैं।", messageEn: "Technician accounts require an authorized role assignment." };
}

export async function verifyBackendAuthorization(_token: string, expectedRole: UserRole): Promise<{ authorized: boolean; message?: string }> {
  const result = await fetchCurrentAuthProfile();
  return { authorized: result.success && !!result.role && normalizeRole(result.role) === normalizeRole(expectedRole), message: result.success ? undefined : result.error };
}

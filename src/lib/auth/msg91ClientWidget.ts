type Msg91WidgetResult = unknown;

type Msg91Callback = (data: Msg91WidgetResult) => void;
type Msg91FailureCallback = (error: unknown) => void;

interface Msg91WidgetConfiguration {
  widgetId: string;
  tokenAuth: string;
  exposeMethods: true;
  success: Msg91Callback;
  failure: Msg91FailureCallback;
}

declare global {
  interface Window {
    initSendOTP?: (configuration: Msg91WidgetConfiguration) => void;
    sendOtp?: (identifier: string, success?: Msg91Callback, failure?: Msg91FailureCallback) => void;
    retryOtp?: (channel: string | null, success?: Msg91Callback, failure?: Msg91FailureCallback, reqId?: string) => void;
    verifyOtp?: (otp: string | number, success?: Msg91Callback, failure?: Msg91FailureCallback, reqId?: string) => void;
  }
}

const SCRIPT_ID = "msg91-otp-provider";
let widgetReady: Promise<void> | null = null;
let activeRequestId: string | null = null;
let activeIdentifier: string | null = null;
let activeMode: "register" | "login" | null = null;

function getWidgetConfiguration(): Pick<Msg91WidgetConfiguration, "widgetId" | "tokenAuth"> {
  const widgetId = process.env.NEXT_PUBLIC_MSG91_WIDGET_ID?.trim();
  const tokenAuth = process.env.NEXT_PUBLIC_MSG91_WIDGET_TOKEN?.trim();
  if (!widgetId || !tokenAuth) {
    throw new Error("MSG91 Web Widget configuration is missing.");
  }
  return { widgetId, tokenAuth };
}

function waitForExposedMethods(): Promise<void> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const check = () => {
      if (window.sendOtp && window.retryOtp && window.verifyOtp) {
        resolve();
        return;
      }
      if (Date.now() - startedAt > 8000) {
        reject(new Error("MSG91 Web Widget methods did not initialize."));
        return;
      }
      window.setTimeout(check, 50);
    };
    check();
  });
}

export function ensureMsg91WidgetReady(): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("MSG91 Web Widget is available only in the browser."));
  }
  if (window.sendOtp && window.retryOtp && window.verifyOtp) return Promise.resolve();
  if (widgetReady) return widgetReady;

  widgetReady = new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      widgetReady = null;
      reject(error);
    };
    const initialize = async () => {
      try {
        if (typeof window.initSendOTP !== "function") {
          throw new Error("MSG91 Web Widget initializer is unavailable.");
        }
        const { widgetId, tokenAuth } = getWidgetConfiguration();
        window.initSendOTP({
          widgetId,
          tokenAuth,
          exposeMethods: true,
          success: () => undefined,
          failure: () => undefined,
        });
        await waitForExposedMethods();
        if (settled) return;
        settled = true;
        resolve();
      } catch (error) {
        fail(error instanceof Error ? error : new Error("MSG91 Web Widget initialization failed."));
      }
    };

    const existing = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null;
    if (existing?.dataset.loaded === "true") {
      void initialize();
      return;
    }
    if (existing) {
      existing.addEventListener("load", () => {
        existing.dataset.loaded = "true";
        void initialize();
      }, { once: true });
      existing.addEventListener("error", () => fail(new Error("MSG91 Web Widget script failed to load.")), { once: true });
      return;
    }

    const script = document.createElement("script");
    script.id = SCRIPT_ID;
    script.src = "https://verify.msg91.com/otp-provider.js";
    script.async = true;
    script.onload = () => {
      script.dataset.loaded = "true";
      void initialize();
    };
    script.onerror = () => fail(new Error("MSG91 Web Widget script failed to load."));
    document.head.appendChild(script);
  });

  return widgetReady;
}

function callbackPromise(invoke: (success: Msg91Callback, failure: Msg91FailureCallback) => void): Promise<Msg91WidgetResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const success: Msg91Callback = (data) => {
      if (settled) return;
      settled = true;
      if (data && typeof data === "object" && "type" in data && (data as { type?: unknown }).type === "error") {
        reject(new Error("MSG91 rejected the OTP request."));
        return;
      }
      resolve(data);
    };
    const failure: Msg91FailureCallback = (error) => {
      if (settled) return;
      settled = true;
      const message = error && typeof error === "object" && "message" in error && typeof (error as { message?: unknown }).message === "string"
        ? (error as { message: string }).message
        : "MSG91 OTP operation failed.";
      reject(new Error(message.slice(0, 180)));
    };
    try {
      invoke(success, failure);
    } catch (error) {
      failure(error);
    }
  });
}

export async function sendMsg91WidgetOtp(identifier: string, mode: "register" | "login"): Promise<void> {
  await ensureMsg91WidgetReady();
  const result = await callbackPromise((success, failure) => window.sendOtp!(identifier, success, failure));
  const requestId = findRequestId(result);
  if (!requestId) throw new Error("MSG91 did not return a request ID after sending the OTP.");
  activeRequestId = requestId;
  activeIdentifier = identifier.trim().toLowerCase();
  activeMode = mode;
}

export async function retryMsg91WidgetOtp(identifier: string, mode: "register" | "login"): Promise<void> {
  await ensureMsg91WidgetReady();
  // The widget is configured for Email only; MSG91's custom Web SDK channel code is "3".
  if (!activeRequestId) throw new Error("There is no active MSG91 OTP request to resend.");
  if (activeIdentifier !== identifier.trim().toLowerCase() || activeMode !== mode) {
    throw new Error("The active MSG91 OTP request does not match this email and authentication flow.");
  }
  await callbackPromise((success, failure) => window.retryOtp!("3", success, failure, activeRequestId!));
}

export async function verifyMsg91WidgetOtp(otp: string): Promise<string> {
  await ensureMsg91WidgetReady();
  if (!activeRequestId) throw new Error("There is no active MSG91 OTP request to verify.");
  const result = await callbackPromise((success, failure) => window.verifyOtp!(otp, success, failure, activeRequestId!));
  const token = findAccessToken(result);
  if (!token) throw new Error("MSG91 did not return an access token after OTP verification.");
  clearMsg91WidgetOtpRequest();
  return token;
}

export function clearMsg91WidgetOtpRequest(): void {
  activeRequestId = null;
  activeIdentifier = null;
  activeMode = null;
}

function findRequestId(value: unknown, depth = 0): string | null {
  if (depth > 4 || value === null || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) { const found = findRequestId(item, depth + 1); if (found) return found; }
    return null;
  }
  const record = value as Record<string, unknown>;
  for (const key of ["message", "reqId", "requestId", "data", "response", "result"]) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.length > 8 && candidate.length < 2048) return candidate;
    const found = findRequestId(candidate, depth + 1);
    if (found) return found;
  }
  return null;
}

function findAccessToken(value: unknown, depth = 0): string | null {
  if (depth > 4 || value === null || value === undefined) return null;
  if (typeof value === "string") {
    return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value) ? value : null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const token = findAccessToken(item, depth + 1);
      if (token) return token;
    }
    return null;
  }
  if (typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  for (const key of ["message", "accessToken", "access_token", "token", "data", "response", "result"]) {
    const token = findAccessToken(record[key], depth + 1);
    if (token) return token;
  }
  return null;
}

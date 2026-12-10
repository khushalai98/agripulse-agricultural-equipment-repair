export const MSG91_WIDGET_API_BASE_URL = "https://api.msg91.com/api/v5/widget";
export const MSG91_ACCESS_TOKEN_VERIFY_URL = "https://control.msg91.com/api/v5/widget/verifyAccessToken";

const WIDGET_ENDPOINTS = new Set(["sendOtp", "retryOtp", "verifyOtp", "verifyAccessToken"]);

export function createMsg91WidgetRequest(endpoint, authKey, body) {
  if (!WIDGET_ENDPOINTS.has(endpoint)) throw new TypeError("Unsupported MSG91 Widget endpoint.");
  if (typeof authKey !== "string" || authKey.length === 0) throw new TypeError("MSG91 Auth Key is required.");
  /** @type {RequestInit} */
  const init = {
    method: "POST",
    headers: { "Content-Type": "application/json", authkey: authKey },
    body: JSON.stringify(body),
    cache: "no-store",
  };
  return { url: `${MSG91_WIDGET_API_BASE_URL}/${endpoint}`, init };
}

/**
 * Dashboard-generated Server Side Integration: authkey and access-token in JSON body.
 */
export function createMsg91AccessTokenVerificationRequest(authKey, accessToken) {
  if (typeof authKey !== "string" || authKey.length === 0) throw new TypeError("MSG91 Auth Key is required.");
  if (typeof accessToken !== "string" || accessToken.length < 1 || accessToken.length > 20000) {
    throw new TypeError("MSG91 access token is required.");
  }
  /** @type {RequestInit} */
  const init = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ authkey: authKey, "access-token": accessToken }),
    cache: "no-store",
  };
  return { url: MSG91_ACCESS_TOKEN_VERIFY_URL, init };
}

export function isSuccessfulMsg91WidgetResponse(httpOk, data) {
  return Boolean(httpOk && data && typeof data === "object" && !Array.isArray(data)
    && data.type === "success" && data.hasError !== true && data.code !== 201 && data.code !== "201");
}

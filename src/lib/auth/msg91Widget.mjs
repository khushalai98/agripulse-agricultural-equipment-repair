export const MSG91_WIDGET_API_BASE_URL = "https://api.msg91.com/api/v5/widget";

const WIDGET_ENDPOINTS = new Set(["sendOtp", "retryOtp", "verifyOtp", "verifyAccessToken"]);

export function createMsg91WidgetRequest(endpoint, authKey, body) {
  if (!WIDGET_ENDPOINTS.has(endpoint)) {
    throw new TypeError("Unsupported MSG91 Widget endpoint.");
  }
  if (typeof authKey !== "string" || authKey.length === 0) {
    throw new TypeError("MSG91 Auth Key is required.");
  }

  /** @type {RequestInit} */
  const init = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      authkey: authKey,
    },
    body: JSON.stringify(body),
    cache: "no-store",
  };

  return {
    url: `${MSG91_WIDGET_API_BASE_URL}/${endpoint}`,
    init,
  };
}

export function isSuccessfulMsg91WidgetResponse(httpOk, data) {
  return Boolean(
    httpOk &&
    data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    data.type === "success" &&
    data.hasError !== true &&
    data.code !== 201 &&
    data.code !== "201"
  );
}

export const MSG91_ACCESS_TOKEN_VERIFY_URL = "https://control.msg91.com/api/v5/widget/verifyAccessToken";

/**
 * MSG91's dashboard-generated Server Side Integration contract:
 * authkey and access-token are both sent in the JSON body.
 */
export function createMsg91AccessTokenVerificationRequest(authKey, accessToken) {
  if (typeof authKey !== "string" || authKey.length === 0) {
    throw new TypeError("MSG91 Auth Key is required.");
  }
  if (typeof accessToken !== "string" || accessToken.length < 1 || accessToken.length > 20000) {
    throw new TypeError("MSG91 access token is required.");
  }
  return {
    url: MSG91_ACCESS_TOKEN_VERIFY_URL,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ authkey: authKey, "access-token": accessToken }),
      cache: "no-store",
    },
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

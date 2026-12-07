/**
 * Validate browser Origin against an explicit allowlist, or the request URL
 * origin when no allowlist is configured. Missing and malformed origins fail closed.
 * @param {string | null} requestOrigin
 * @param {string} requestUrl
 * @param {string | undefined} configuredOrigins
 */
export function isTrustedOrigin(requestOrigin, requestUrl, configuredOrigins) {
  if (typeof requestOrigin !== "string" || !requestOrigin || requestOrigin.trim() !== requestOrigin) return false;

  let parsedRequestOrigin;
  try {
    parsedRequestOrigin = new URL(requestOrigin);
  } catch {
    return false;
  }
  if (
    (parsedRequestOrigin.protocol !== "http:" && parsedRequestOrigin.protocol !== "https:")
    || parsedRequestOrigin.origin !== requestOrigin
  ) return false;

  if (configuredOrigins === undefined || configuredOrigins.trim() === "") {
    try {
      return parsedRequestOrigin.origin === new URL(requestUrl).origin;
    } catch {
      return false;
    }
  }

  const trustedOrigins = configuredOrigins.split(",").map((value) => value.trim()).filter((value) => {
    try {
      const parsed = new URL(value);
      return (parsed.protocol === "http:" || parsed.protocol === "https:")
        && parsed.origin === value
        && !parsed.username
        && !parsed.password;
    } catch {
      return false;
    }
  });
  return trustedOrigins.includes(parsedRequestOrigin.origin);
}

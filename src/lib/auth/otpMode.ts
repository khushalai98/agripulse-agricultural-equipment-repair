export type OtpAuthMode = "register" | "login";

export function isOtpAuthMode(value: unknown): value is OtpAuthMode {
  return value === "register" || value === "login";
}

export function otpModeMatches(storedMode: unknown, submittedMode: unknown): boolean {
  return isOtpAuthMode(storedMode) && isOtpAuthMode(submittedMode) && storedMode === submittedMode;
}

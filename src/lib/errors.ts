const TECHNICAL_ERROR_PATTERNS = [
  /supabase/i,
  /postgres/i,
  /\brpc\b/i,
  /\bsql\b/i,
  /pgrst/i,
  /next_public_/i,
  /bachs_secret/i,
  /paystack_secret/i,
  /virtualsms/i,
  /virtualsms\.de/i,
  /upstream/i,
  /supplier/i,
  /adapter/i,
  /localhost/i,
  /sandbox key/i,
  /\bhttp\s*[45]\d{2}\b/i,
  /fetch failed/i,
  /econn/i,
  /etimedout/i,
  /syntaxerror/i,
  /typeerror/i,
  /constraint/i,
  /violates/i,
  /\bschema\b/i,
  /database/i,
  /storage\.from/i,
  /available:\s*\d+,\s*requested:\s*\d+/i,
  /environment variable/i,
  /is not configured/i,
];

/**
 * Converts internal/technical error messages into clean, non-developer user messages.
 */
export function sanitizeUserErrorMessage(
  raw: unknown,
  fallback = "Unable to complete your request right now. Please try again shortly."
): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  if (/insufficient wallet balance/i.test(trimmed)) {
    return "Insufficient wallet balance. Choose Direct Pay or fund your wallet.";
  }

  if (TECHNICAL_ERROR_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return fallback;
  }

  return trimmed;
}

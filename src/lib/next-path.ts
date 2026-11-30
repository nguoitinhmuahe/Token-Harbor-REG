const ORIGIN = "https://gateway.invalid";

/**
 * Restrict a `?next=` value to a same-origin path.
 *
 * A prefix check on "/" is not enough: the URL parser treats a leading "\" as
 * a slash and collapses a leading "//", so `/\evil.com` and `//evil.com` both
 * resolve to another origin. Resolving against a placeholder origin and
 * comparing origins catches every form, and also rejects `javascript:`. An
 * absolute http(s) URL is accepted by its path — `https://other.tld/x` becomes
 * `/x`, which is still a local route — because sign-in links are commonly
 * built with a full origin.
 */
export function safeNext(
  raw: string | string[] | null | undefined,
): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return "/dashboard";

  let url: URL;
  try {
    url = new URL(value, ORIGIN);
  } catch {
    return "/dashboard";
  }
  const absolute = /^https?:\/\//i.test(value.trim());
  if (!absolute && url.origin !== ORIGIN) return "/dashboard";

  // The parser keeps a leading "//" in pathname even when the origin matched
  // (e.g. `https://gateway.invalid//evil.com`), and a bare "//" is not a valid
  // relative URL for callers that re-parse it. Collapse to a single slash so
  // the result is always a same-origin path and safeNext is idempotent.
  const pathname = url.pathname.replace(/^\/{2,}/, "/") || "/";
  return `${pathname}${url.search}${url.hash}`;
}

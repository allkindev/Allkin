/**
 * The system and the browser a User-Agent names, as their makers write them
 * ("Linux", "Firefox"), or undefined when it names none. Names, not texts:
 * they are never translated, so the event log can keep them as they are.
 */
export function describeUserAgent(userAgent: string): { os?: string; browser?: string } {
  const os = /iPhone|iPad/i.test(userAgent) ? "iOS" : /Android/i.test(userAgent) ? "Android"
    : /Mac OS X/i.test(userAgent) ? "macOS" : /Windows/i.test(userAgent) ? "Windows"
    : /Linux/i.test(userAgent) ? "Linux" : undefined;
  const browser = /Firefox/i.test(userAgent) ? "Firefox" : /Edg\//i.test(userAgent) ? "Edge"
    : /Chrome/i.test(userAgent) ? "Chrome" : /Safari/i.test(userAgent) ? "Safari" : undefined;
  return { os, browser };
}

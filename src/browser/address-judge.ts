/**
 * What Allkin may reach on behalf of an agent, judged in one place: the
 * addresses of its browser (engine.ts, and the proxy of net-filter.ts) and
 * the files it downloads by their address (downloads.ts). The machine's own
 * network stays out of reach unless the settings open it, the sites the user
 * forbids always do.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { preferences } from "../preferences.js";
import type { BrowserFailureCode } from "../browser-protocol.js";
import { isPrivateAddress, type Verdict } from "./net-filter.js";

const resolved = new Map<string, { at: number; ips: string[] }>();

/** The addresses a host name points to, cached a minute. */
async function hostAddresses(host: string): Promise<string[]> {
  const hit = resolved.get(host);
  if (hit && Date.now() - hit.at < 60_000) return hit.ips;
  let ips: string[] = [];
  try {
    ips = (await lookup(host, { all: true })).map((a) => a.address);
  } catch {
    ips = [];
  }
  resolved.set(host, { at: Date.now(), ips });
  return ips;
}

function forbiddenSite(host: string): boolean {
  const h = host.toLowerCase();
  return preferences().browser.forbiddenSites.some((site) => {
    const s = site.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^\*\./, "");
    return s && (h === s || h.endsWith("." + s));
  });
}

/** A host name as it is compared: no brackets, small letters, no final dot
 *  (`localhost.` is localhost). */
function plainHost(host: string): string {
  return host.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
}

/** The names that are this machine or its networks, whatever they resolve to. */
function localName(h: string): boolean {
  return h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".ts.net") || h.endsWith(".home.arpa");
}

/** null when the address may be fetched; the code why not otherwise.
 *  `remote`: the browser is on a PC, whose network is not this machine's —
 *  the address is judged as written (a literal address, a local suffix),
 *  never resolved from here. */
export async function checkAddress(url: URL, remote = false): Promise<BrowserFailureCode | null> {
  if (!["http:", "https:", "data:", "blob:", "about:"].includes(url.protocol)) return "blocked-network";
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const h = plainHost(url.hostname);
  if (forbiddenSite(h)) return "forbidden-site";
  if (preferences().browser.localNetwork) return null;
  if (localName(h)) return "blocked-network";
  if (isIP(h)) return isPrivateAddress(h) ? "blocked-network" : null;
  if (remote) return null;
  const ips = await hostAddresses(h);
  // A name that resolves to nothing is left to fail by itself in the browser.
  return ips.some(isPrivateAddress) ? "blocked-network" : null;
}

/**
 * The judge of the proxy (net-filter.ts): the same rules, asked for each
 * connection the server's Chrome opens, and the address it must connect to —
 * the one judged here, so that the name is resolved once. Every address of a
 * name must be allowed: a name with one foot inside is refused whole.
 */
export async function judgeConnection(host: string): Promise<Verdict> {
  const h = plainHost(host);
  if (forbiddenSite(h)) return { ok: false, reason: "forbidden-site" };
  const open = preferences().browser.localNetwork;
  if (!open && localName(h)) return { ok: false, reason: "blocked-network" };
  if (isIP(h)) return open || !isPrivateAddress(h) ? { ok: true, address: h } : { ok: false, reason: "blocked-network" };
  const ips = await hostAddresses(h);
  if (ips.length === 0) return { ok: false, reason: "unresolved" };
  if (!open && ips.some(isPrivateAddress)) return { ok: false, reason: "blocked-network" };
  return { ok: true, address: ips[0]! };
}

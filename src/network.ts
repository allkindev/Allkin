/**
 * The network of this machine, as the Network window shows it (2026-10-17):
 * its name, its local addresses, its public address, and whether Allkin
 * answers from the Internet. Tailscale has its own module (tailscale.ts).
 *
 * Two answers come from outside, and only when the window asks for them:
 *   - the public address, given by a "what is my address" service
 *     (ipify, icanhazip as a fallback);
 *   - the check from outside: two services try to open Allkin's port on the
 *     public IPv4 address — check-host.net from three of its nodes, spread
 *     over the world, and portchecker.io — and the majority of their answers
 *     decides. One node alone is not trusted: on 2026-10-17 one of them "got
 *     in" in 1.5 ms from Kyiv to a closed port in France, the answer of a box
 *     on its own side. A connection that fast is not counted. IPv6 is not
 *     checked: Allkin listens on IPv4 only (0.0.0.0 or 127.0.0.1, see
 *     webHost), and neither service checks IPv6.
 * Both are kept a few minutes, so a window opened again does not ask again;
 * "Check again" asks anyway. Nothing else leaves the machine.
 */
import { createSocket } from "node:dgram";
import { isIPv4, isIPv6 } from "node:net";
import { hostname, networkInterfaces } from "node:os";

/** What an address is for: reaching the machine on its network (lan), a
 *  container bridge (virtual), the Tailscale network, another VPN. */
export type AddressKind = "lan" | "virtual" | "tailscale" | "vpn";

export interface MachineAddress {
  /** The interface (enp9s0, wlp7s0, docker0…). */
  name: string;
  address: string;
  kind: AddressKind;
}

const VIRTUAL_INTERFACE = /^(docker|br-|veth|lxdbr|lxcbr|virbr|cni|flannel|vmnet|vboxnet|podman|kube|cali|weave|vxlan|tap)/;
const VPN_INTERFACE = /^(wg|tun|zt|utun|ppp|nordlynx)/;

export function interfaceKind(name: string): AddressKind {
  if (name.startsWith("tailscale")) return "tailscale";
  if (VIRTUAL_INTERFACE.test(name)) return "virtual";
  if (VPN_INTERFACE.test(name)) return "vpn";
  return "lan";
}

export function machineName(): string {
  return hostname();
}

/** The IPv4 addresses of the machine, loopback left out. IPv6 ones are not
 *  listed: a machine has several per interface (temporary ones among them),
 *  and Allkin does not listen on IPv6. */
export function machineAddresses(): MachineAddress[] {
  return Object.entries(networkInterfaces()).flatMap(([name, list]) =>
    (list ?? [])
      .filter((entry) => !entry.internal && entry.family === "IPv4")
      .map((entry) => ({ name, address: entry.address, kind: interfaceKind(name) })),
  );
}

/** The address the machine goes out with: the kernel picks it for a UDP
 *  socket "connected" to a public address — connecting sends no packet.
 *  Null without a route to the Internet. */
export function primaryAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    const done = (address: string | null) => {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
      resolve(address);
    };
    socket.once("error", () => done(null));
    try {
      socket.connect(53, "1.1.1.1", () => {
        try {
          done(socket.address().address);
        } catch {
          done(null);
        }
      });
    } catch {
      done(null);
    }
  });
}

/** The local addresses to show: those of the network the machine is on, the
 *  one it goes out with first. */
export async function localAddresses(): Promise<MachineAddress[]> {
  const lan = machineAddresses().filter((entry) => entry.kind === "lan");
  const primary = await primaryAddress();
  return lan.sort((a, b) => Number(b.address === primary) - Number(a.address === primary));
}

// ---- From outside ----

const PUBLIC_IPV4_SOURCES = ["https://api.ipify.org", "https://ipv4.icanhazip.com"];
const PUBLIC_IPV6_SOURCES = ["https://api6.ipify.org", "https://ipv6.icanhazip.com"];
const CHECK_HOST = "https://check-host.net";
const PORT_CHECKER = "https://portchecker.io/api/v1/query";
const ANSWER_TIMEOUT_MS = 5000;
/** How long a check-host.net check is followed: a node trying a closed port
 *  gives up after about ten seconds. */
const PROBE_FOLLOW_MS = 20_000;
const PROBE_POLL_MS = 1500;
/** Below this, a connection did not cross the Internet (seconds). */
const PLAUSIBLE_CONNECT_S = 0.003;
const PUBLIC_TTL_MS = 5 * 60_000;
const PROBE_TTL_MS = 10 * 60_000;

export type OutsideReason =
  /** Allkin listens on this machine only: nothing reaches it from outside. */
  | "local-only"
  /** A node of check-host.net opened the port. */
  | "open"
  /** None could. */
  | "closed"
  /** No public IPv4 address was found (no Internet, or an IPv6-only line). */
  | "no-ipv4"
  /** The checking service did not answer. */
  | "probe-failed";

export interface OutsideAccess {
  ipv4: string | null;
  ipv6: string | null;
  port: number;
  reachable: "yes" | "no" | "unknown";
  reason: OutsideReason;
  checkedAt: string;
}

async function fetchText(url: string, headers: Record<string, string> = {}): Promise<string | null> {
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS) });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

async function fetchJson(url: string, body?: unknown): Promise<Record<string, unknown> | null> {
  let text: string | null;
  if (body === undefined) text = await fetchText(url, { Accept: "application/json" });
  else {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS * 2),
      });
      text = response.ok ? await response.text() : null;
    } catch {
      text = null;
    }
  }
  if (!text) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function firstAddress(sources: string[], valid: (text: string) => boolean): Promise<string | null> {
  for (const source of sources) {
    const text = (await fetchText(source))?.trim();
    if (text && valid(text)) return text;
  }
  return null;
}

let publicCache: { ipv4: string | null; ipv6: string | null; at: number } | null = null;
let publicPending: Promise<{ ipv4: string | null; ipv6: string | null }> | null = null;

export function publicAddresses(refresh = false): Promise<{ ipv4: string | null; ipv6: string | null }> {
  if (!refresh && publicCache && Date.now() - publicCache.at < PUBLIC_TTL_MS) {
    return Promise.resolve({ ipv4: publicCache.ipv4, ipv6: publicCache.ipv6 });
  }
  publicPending ??= Promise.all([firstAddress(PUBLIC_IPV4_SOURCES, isIPv4), firstAddress(PUBLIC_IPV6_SOURCES, isIPv6)])
    .then(([ipv4, ipv6]) => {
      // A failure is not kept: the next opening asks again.
      if (ipv4 || ipv6) publicCache = { ipv4, ipv6, at: Date.now() };
      return { ipv4, ipv6 };
    })
    .finally(() => {
      publicPending = null;
    });
  return publicPending;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Vote = "open" | "closed" | null;

/** portchecker.io: one attempt, from its own place. */
async function portCheckerVote(ip: string, port: number): Promise<Vote> {
  const answer = await fetchJson(PORT_CHECKER, { host: ip, ports: [port] });
  const check = Array.isArray(answer?.check) ? (answer.check as Array<{ port?: unknown; status?: unknown }>) : [];
  const status = check.find((entry) => entry?.port === port)?.status;
  return answer?.error === false && typeof status === "boolean" ? (status ? "open" : "closed") : null;
}

/** check-host.net: three nodes, one vote each, followed until they all
 *  answered (or `enough` says the outcome is settled). */
async function checkHostVotes(ip: string, port: number, enough: (votes: Vote[]) => boolean): Promise<Vote[]> {
  const start = await fetchJson(`${CHECK_HOST}/check-tcp?host=${encodeURIComponent(`${ip}:${port}`)}&max_nodes=3`);
  const requestId = start?.request_id;
  const nodes = start?.nodes && typeof start.nodes === "object" ? Object.keys(start.nodes) : [];
  if (start?.ok !== 1 || typeof requestId !== "string" || nodes.length === 0) return [];
  const deadline = Date.now() + PROBE_FOLLOW_MS;
  let votes: Vote[] = [];
  while (Date.now() < deadline) {
    await sleep(PROBE_POLL_MS);
    const result = await fetchJson(`${CHECK_HOST}/check-result/${encodeURIComponent(requestId)}`);
    if (!result) continue;
    // null: this node has not answered yet; [{ time, address }]: it got in;
    // [{ error }]: refused or timed out.
    votes = nodes.map((node): Vote => {
      const entry = result[node];
      if (!Array.isArray(entry)) return null;
      const times = entry.map((attempt) => (attempt && typeof attempt === "object" ? (attempt as { time?: unknown }).time : undefined));
      if (times.some((time) => typeof time === "number" && time >= PLAUSIBLE_CONNECT_S)) return "open";
      // Too fast to be true: neither way.
      if (times.some((time) => typeof time === "number")) return null;
      return "closed";
    });
    if (nodes.every((node) => Array.isArray(result[node])) || enough(votes)) break;
  }
  return votes;
}

/** Has `ip:port` opened from the Internet? The majority of the answers of the
 *  two services; null when they do not tell (no answer, or as many each way). */
async function probePort(ip: string, port: number): Promise<"open" | "closed" | null> {
  const count = (votes: Vote[], kind: Vote) => votes.filter((vote) => vote === kind).length;
  const checker = portCheckerVote(ip, port);
  // Four voters: three agreeing settle it.
  const [single, nodes] = await Promise.all([checker, checkHostVotes(ip, port, (votes) => count(votes, "open") >= 3 || count(votes, "closed") >= 3)]);
  const votes = [single, ...nodes];
  const open = count(votes, "open");
  const closed = count(votes, "closed");
  if (open > closed) return "open";
  if (closed > open) return "closed";
  return null;
}

let probeCache: { key: string; result: "open" | "closed"; at: number } | null = null;
const probesPending = new Map<string, Promise<"open" | "closed" | null>>();

function probe(ip: string, port: number, refresh: boolean): Promise<"open" | "closed" | null> {
  const key = `${ip}:${port}`;
  if (!refresh && probeCache?.key === key && Date.now() - probeCache.at < PROBE_TTL_MS) return Promise.resolve(probeCache.result);
  let pending = probesPending.get(key);
  if (!pending) {
    pending = probePort(ip, port)
      .then((result) => {
        if (result) probeCache = { key, result, at: Date.now() };
        return result;
      })
      .finally(() => probesPending.delete(key));
    probesPending.set(key, pending);
  }
  return pending;
}

/** Whether Allkin answers from the Internet on `port`, given the address it
 *  listens on. */
export async function outsideAccess(listen: { host: string; port: number }, refresh = false): Promise<OutsideAccess> {
  const { ipv4, ipv6 } = await publicAddresses(refresh);
  const base = { ipv4, ipv6, port: listen.port, checkedAt: new Date().toISOString() };
  if (listen.host === "127.0.0.1") return { ...base, reachable: "no", reason: "local-only" };
  if (!ipv4) return { ...base, reachable: "unknown", reason: "no-ipv4" };
  const result = await probe(ipv4, listen.port, refresh);
  if (result === "open") return { ...base, reachable: "yes", reason: "open" };
  if (result === "closed") return { ...base, reachable: "no", reason: "closed" };
  return { ...base, reachable: "unknown", reason: "probe-failed" };
}

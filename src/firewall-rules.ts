/**
 * The rules of Allkin's firewall (2026-10-21, the owner's request: Allkin
 * stayed reachable from the Internet with Tailscale on). Pure: the text of
 * the rules and the reading of an address, nothing run, nothing read — the
 * server (firewall.ts) and root's helper (allkin-system-helper.ts) both build
 * on it, so the rules the helper loads are the ones the server described.
 *
 * Two choices, besides none:
 *   - "allkin": Allkin's port closed to the Internet;
 *   - "machine": the whole machine closed to the Internet — every port, and
 *     the ports it forwards to its containers and virtual machines.
 * Always open, in both: the machine itself, the Tailscale network, the
 * answers to what the machine asked for, its own containers and virtual
 * machines, and the control messages (ping, IPv6 neighbours, path MTU). The
 * local network — the private addresses — stays open unless the user closes
 * it too (`lan`).
 *
 * The rules are one nftables table of their own, `inet allkin` (IPv4 and
 * IPv6 together), replaced whole in one transaction: they only ever close.
 * Another firewall of the machine (ufw, firewalld, Docker's own rules) keeps
 * its rules — a packet must pass every table, and Allkin's opens nothing
 * another one closes.
 */
import { BlockList, isIP } from "node:net";

export type FirewallMode = "off" | "allkin" | "machine";

/** Rules to load: a mode that closes something, the port Allkin listens on,
 *  and whether the local network stays open. */
export interface FirewallPlan {
  mode: "allkin" | "machine";
  port: number;
  lan: boolean;
}

export const FIREWALL_MODES: readonly FirewallMode[] = ["off", "allkin", "machine"];
/** The nftables table, family inet: IPv4 and IPv6 in one. */
export const FIREWALL_TABLE = "allkin";
/** Where the rules are kept for the machine's next start, and the unit that
 *  loads them then (allkin-system-helper.ts). */
export const FIREWALL_FILE = "/etc/allkin/firewall.nft";
export const FIREWALL_UNIT = "allkin-firewall.service";
/** Tailscale's port for direct connections between devices: a closed one
 *  only makes them go through a relay, slower. */
export const TAILSCALE_PORT = 41641;

/** The private ranges of a local network. 100.64.0.0/10 is not one: it is
 *  Tailscale's, which arrives on its own interface. */
const LAN4 = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16"];
const LAN6 = ["fc00::/7", "fe80::/10"];
/** The bridges of the machine's own containers and virtual machines (Docker,
 *  libvirt, LXD, LXC, Podman). Not "br*": a bridge like br0 may carry the
 *  machine's own link to the Internet. */
const LOCAL_BRIDGES = ["docker0", "br-*", "virbr*", "lxdbr*", "lxcbr*", "podman*"];
/** Tailscale's interface (tailscale0), whatever its number. */
const TAILSCALE_INTERFACE = "tailscale*";

/** The first line of the file of rules that says what they are: read back
 *  to know what the machine will load at its next start. */
const HEADER = "# allkin-firewall";

export function isFirewallMode(value: unknown): value is FirewallMode {
  return typeof value === "string" && (FIREWALL_MODES as readonly string[]).includes(value);
}

export function isPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

/** The plan, checked: what reaches root's helper is never taken on trust. */
export function checkPlan(value: unknown): FirewallPlan {
  const plan = value as Partial<FirewallPlan> | null;
  if (!plan || (plan.mode !== "allkin" && plan.mode !== "machine") || !isPort(plan.port) || typeof plan.lan !== "boolean") {
    throw new Error("invalid firewall plan");
  }
  return { mode: plan.mode, port: plan.port, lan: plan.lan };
}

/** The rules, as `nft -f` reads them: the table is added, deleted and written
 *  again in one transaction, so it is replaced whole whether it was there or
 *  not, and never missing in between. */
export function renderFirewall(plan: FirewallPlan): string {
  const { mode, port, lan } = checkPlan(plan);
  const machine = mode === "machine";
  const bridges = LOCAL_BRIDGES.map((name) => `\t\tiifname "${name}" accept`);
  const lanRules = lan ? ["\t\t# The local network: its private addresses.", "\t\tip saddr @lan4 accept", "\t\tip6 saddr @lan6 accept"] : [];
  const input = [
    "\tchain input {",
    "\t\ttype filter hook input priority filter; policy accept;",
    "\t\t# Always open: this machine itself, the Tailscale network, the answers",
    "\t\t# to what the machine asked for, its own containers and virtual machines.",
    '\t\tiif "lo" accept',
    `\t\tiifname "${TAILSCALE_INTERFACE}" accept`,
    "\t\tct state established,related accept",
    ...bridges,
    ...lanRules,
    "\t\t# Control messages: ping, IPv6 neighbours, path MTU.",
    "\t\tmeta l4proto { icmp, ipv6-icmp } accept",
    ...(machine
      ? [
          "\t\t# Tailscale's direct connections, and the IPv6 address given by the router.",
          `\t\tudp dport ${TAILSCALE_PORT} accept`,
          "\t\tip6 saddr fe80::/10 udp dport 546 accept",
          "\t\t# Everything else, from the Internet: refused.",
          "\t\tcounter drop",
        ]
      : ["\t\t# Allkin's web interface, from the Internet: refused.", `\t\ttcp dport ${port} counter drop`]),
    "\t}",
  ];
  const forward = machine
    ? [
        "",
        "\t# The ports the machine forwards to its containers and virtual machines.",
        "\tchain forward {",
        "\t\ttype filter hook forward priority filter; policy accept;",
        "\t\tct state established,related accept",
        `\t\tiifname "${TAILSCALE_INTERFACE}" accept`,
        ...bridges,
        ...(lan ? ["\t\tip saddr @lan4 accept", "\t\tip6 saddr @lan6 accept"] : []),
        "\t\tct status dnat counter drop",
        "\t}",
      ]
    : [];
  return [
    `${HEADER} mode=${mode} port=${port} lan=${lan ? "yes" : "no"}`,
    "# Allkin's firewall: what comes from the Internet. Written by Allkin",
    "# (Settings › Network and SSH › Firewall), which writes it again at each change:",
    "# change the rules from Allkin, not here.",
    "",
    `table inet ${FIREWALL_TABLE}`,
    `delete table inet ${FIREWALL_TABLE}`,
    "",
    `table inet ${FIREWALL_TABLE} {`,
    "\tset lan4 {",
    "\t\ttype ipv4_addr",
    "\t\tflags interval",
    `\t\telements = { ${LAN4.join(", ")} }`,
    "\t}",
    "",
    "\tset lan6 {",
    "\t\ttype ipv6_addr",
    "\t\tflags interval",
    `\t\telements = { ${LAN6.join(", ")} }`,
    "\t}",
    "",
    ...input,
    ...forward,
    "}",
    "",
  ].join("\n");
}

/** What a file of rules says it is, from its first line; null when it is not
 *  one of Allkin's. */
export function readFirewallHeader(text: string): FirewallPlan | null {
  const line = text.split("\n", 1)[0] ?? "";
  if (!line.startsWith(`${HEADER} `)) return null;
  const fields = Object.fromEntries(
    line
      .slice(HEADER.length)
      .trim()
      .split(/\s+/)
      .map((pair) => pair.split("=", 2)),
  );
  try {
    return checkPlan({ mode: fields.mode, port: Number(fields.port), lan: fields.lan === "yes" });
  } catch {
    return null;
  }
}

// ---- Where a request comes from ----

const lanList = new BlockList();
for (const range of LAN4) lanList.addSubnet(range.split("/")[0], Number(range.split("/")[1]), "ipv4");
for (const range of LAN6) lanList.addSubnet(range.split("/")[0], Number(range.split("/")[1]), "ipv6");

/** An address as the rules see it: this machine, the local network, or the
 *  Internet. An IPv4 address written as IPv6 (::ffff:a.b.c.d) is read as
 *  IPv4. */
export function addressZone(address: string): "loopback" | "lan" | "internet" {
  const ip = address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
  const family = isIP(ip);
  if (family === 4 && ip.startsWith("127.")) return "loopback";
  if (family === 6 && ip === "::1") return "loopback";
  if (family === 0) return "internet";
  return lanList.check(ip, family === 4 ? "ipv4" : "ipv6") ? "lan" : "internet";
}

/** The way a page reaches Allkin, for the rules: from the machine itself, by
 *  Tailscale, by one of the machine's own bridges, from the local network or
 *  from the Internet — `proxied` when a proxy of the machine passed it on
 *  (the browser then reaches the proxy, not Allkin's port). */
export interface RequestPath {
  via: "local" | "tailscale" | "bridge" | "lan" | "internet";
  proxied: boolean;
}

/** Would `plan` cut this page off? Closing Allkin's port leaves a proxy of
 *  the machine open; closing the machine closes it too. */
export function cutsPath(plan: FirewallPlan, path: RequestPath): boolean {
  if (path.proxied && plan.mode === "allkin") return false;
  if (path.via === "local" || path.via === "tailscale" || path.via === "bridge") return false;
  if (path.via === "lan") return !plan.lan;
  return true;
}

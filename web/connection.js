/* ---- The connection watch (2026-12-07) --------------------------------------
   A socket that closes is the only thing a browser reports on its own; a
   wire that degrades — a change of network, a relay that lags, a machine back
   from sleep — leaves the socket "open" for minutes while nothing arrives.
   This file measures the wire instead of trusting the socket.

   · A heartbeat on the activity socket: `net_ping` with a number, the server
     answers `net_pong` with the same. The round trip is timed; one that does
     not come back in time is a miss. A browser cannot send nor see the
     protocol's own ping frames, hence a message of the application.
   · The sockets lost: several in a short while is an unstable connection,
     even though each reconnection succeeds.
   · What the browser says of itself (`online` / `offline`, a change of
     network) and a request that fails on the network: neither is a verdict,
     both ask for a heartbeat at once.

   Three states come out of it: "good", "unstable" and "lost" — null while
   nothing is watched (before sign-in, after the session ends). The state is
   written on <html data-connection>, told to the listeners (netWatch.on) and
   sent as the event "allkin:connection" on the document, its detail the
   snapshot. Nothing is drawn here: this file detects, what shows it reads it.

   A hidden page is never judged: the browser slows its timers down and, on a
   phone, closes its sockets. The watch stops when the page hides and starts
   again, from a clean slate, when it is seen. */

const netWatch = (() => {
  /** Between two heartbeats while all is well, and while something is off. */
  const PING_EVERY_MS = 10_000;
  const PING_EVERY_UNSURE_MS = 4_000;
  /** Past this, a heartbeat is a miss (a late answer still counts as slow). */
  const PING_TIMEOUT_MS = 4_000;
  /** How many heartbeats are judged together: a minute of them. */
  const WINDOW = 6;
  /** Consecutive misses that make the connection lost. */
  const LOST_AFTER_MISSES = 2;
  /** Slow: the median round trip of the window, or the last one alone. */
  const SLOW_MEDIAN_MS = 600;
  const SLOW_LAST_MS = 1_500;
  /** Irregular: the mean gap between one round trip and the next. */
  const JITTER_MS = 400;
  /** Sockets lost in this while that make the connection unstable. */
  const DROPS_WINDOW_MS = 120_000;
  const DROPS_UNSTABLE = 3;
  /** A socket that reopens within this was never "lost" on screen. */
  const SOCKET_GRACE_MS = 1_500;
  /** A timer this late means the page froze: nothing is concluded from it. */
  const STALL_MS = 1_000;
  /** Hidden longer than this, what was measured before says nothing of now. */
  const STALE_AFTER_HIDDEN_MS = 30_000;

  let socket = null; // the activity socket, while there is one
  let watching = false;
  let samples = []; // { rtt } or { missed: true }, the newest last
  let misses = 0; // consecutive
  let drops = []; // when a socket was lost
  let downSince = 0; // since when there is no open socket, 0 while there is one
  let hiddenSince = 0;
  let nextId = 1;
  let lastSeq = 0; // the newest heartbeat an answer was seen for
  let answered = false; // the server answered a heartbeat at least once
  const sent = new Map(); // id → { at, seq, timer, sample }
  let nextPing = null;
  let graceTimer = null;

  let current = null; // "good" | "unstable" | "lost" | null
  let reasons = [];
  let since = 0;
  const listeners = new Set();

  const visible = () => document.visibilityState === "visible";
  const open = () => Boolean(socket) && socket.readyState === WebSocket.OPEN;

  function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function recentDrops() {
    const from = Date.now() - DROPS_WINDOW_MS;
    drops = drops.filter((at) => at >= from);
    return drops.length;
  }

  /** What the measures of now say: { state, reasons }. */
  function judge() {
    if (!watching) return { state: null, reasons: [] };
    if (navigator.onLine === false) return { state: "lost", reasons: ["offline"] };
    if (!open()) {
      // A socket just lost, or just asked for: the state of before stands
      // for the time a reconnection takes.
      if (downSince && Date.now() - downSince < SOCKET_GRACE_MS && current) return { state: current, reasons };
      return { state: "lost", reasons: ["socket"] };
    }
    if (misses >= LOST_AFTER_MISSES) return { state: "lost", reasons: ["silent"] };
    const found = [];
    const recent = samples.slice(-WINDOW);
    if (recent.some((sample) => sample.missed)) found.push("lossy");
    const trips = recent.filter((sample) => !sample.missed).map((sample) => sample.rtt);
    if (trips.length && (median(trips) > SLOW_MEDIAN_MS || trips[trips.length - 1] > SLOW_LAST_MS)) found.push("slow");
    if (trips.length >= 3) {
      let gaps = 0;
      for (let i = 1; i < trips.length; i += 1) gaps += Math.abs(trips[i] - trips[i - 1]);
      if (gaps / (trips.length - 1) > JITTER_MS) found.push("irregular");
    }
    if (recentDrops() >= DROPS_UNSTABLE) found.push("flapping");
    return { state: found.length ? "unstable" : "good", reasons: found };
  }

  function snapshot() {
    const recent = samples.slice(-WINDOW);
    const trips = recent.filter((sample) => !sample.missed).map((sample) => sample.rtt);
    return {
      state: current,
      reasons: [...reasons],
      since,
      /** The last round trip and the median of the window, in ms; null without a measure. */
      rtt: trips.length ? Math.round(trips[trips.length - 1]) : null,
      median: trips.length ? Math.round(median(trips)) : null,
      missed: recent.filter((sample) => sample.missed).length,
      measured: recent.length,
      drops: recentDrops(),
    };
  }

  function update() {
    const verdict = judge();
    const sameReasons = verdict.reasons.length === reasons.length && verdict.reasons.every((reason, i) => reason === reasons[i]);
    if (verdict.state === current && sameReasons) return;
    const before = current;
    if (verdict.state !== current) since = Date.now();
    current = verdict.state;
    reasons = verdict.reasons;
    if (current) document.documentElement.dataset.connection = current;
    else delete document.documentElement.dataset.connection;
    const now = snapshot();
    if (before !== current) {
      console.info(`[connection] ${before ?? "off"} → ${current ?? "off"}${reasons.length ? ` (${reasons.join(", ")})` : ""}${now.rtt !== null ? `, ${now.rtt} ms` : ""}`);
    }
    for (const listener of listeners) {
      try {
        listener(now);
      } catch (err) {
        console.error("[connection] a listener failed:", err);
      }
    }
    document.dispatchEvent(new CustomEvent("allkin:connection", { detail: now }));
  }

  function forgetPending() {
    for (const entry of sent.values()) clearTimeout(entry.timer);
    sent.clear();
    clearTimeout(nextPing);
    nextPing = null;
  }

  function schedule(delay) {
    clearTimeout(nextPing);
    nextPing = setTimeout(ping, delay);
  }

  function ping() {
    clearTimeout(nextPing);
    nextPing = null;
    if (!watching || !visible() || !open()) return; // an opening or a return to the page starts it again
    const id = nextId;
    nextId += 1;
    const entry = { at: performance.now(), seq: id, sample: null, timer: null };
    entry.timer = setTimeout(() => {
      // The timer itself is late: the page was frozen (a heavy render, a
      // debugger), and a page that froze cannot judge the wire.
      if (performance.now() - entry.at > PING_TIMEOUT_MS + STALL_MS) {
        sent.delete(id);
        return;
      }
      // A server that never answered one is a server of before the
      // heartbeat (the interface is served as it is, the server runs on its
      // last build): its silence says nothing, the socket alone is judged.
      if (!answered) {
        sent.delete(id);
        return;
      }
      // No answer in time: a miss — unless a newer heartbeat already came
      // back, which proves the wire alive.
      entry.sample = { missed: true };
      samples.push(entry.sample);
      if (samples.length > WINDOW * 2) samples.splice(0, samples.length - WINDOW * 2);
      if (entry.seq > lastSeq) misses += 1;
      update();
      // The next one leaves at once: a second miss is what tells a wire
      // that hiccuped from one that is gone.
      ping();
    }, PING_TIMEOUT_MS);
    sent.set(id, entry);
    // Entries nothing ever answered do not pile up.
    for (const [key, old] of sent) {
      if (performance.now() - old.at > 60_000) sent.delete(key);
    }
    try {
      socket.send(JSON.stringify({ type: "net_ping", id }));
    } catch {
      // Closing: its close event says the rest.
    }
    schedule(current === "good" ? PING_EVERY_MS : PING_EVERY_UNSURE_MS);
  }

  /** The server's answer to a heartbeat. */
  function pong(msg) {
    const entry = sent.get(msg && msg.id);
    if (!entry) return;
    sent.delete(msg.id);
    clearTimeout(entry.timer);
    answered = true;
    const rtt = performance.now() - entry.at;
    if (entry.sample) {
      // Counted as a miss, and it came back after all: slow, not lost.
      delete entry.sample.missed;
      entry.sample.rtt = rtt;
    } else {
      samples.push({ rtt });
      if (samples.length > WINDOW * 2) samples.splice(0, samples.length - WINDOW * 2);
    }
    if (entry.seq > lastSeq) {
      lastSeq = entry.seq;
      misses = 0;
    }
    update();
  }

  /** A heartbeat now, when something hints that the wire changed. */
  function probe() {
    if (!watching || !visible()) return;
    if (!open()) {
      update();
      return;
    }
    // One in flight sent a moment ago answers the question already.
    for (const entry of sent.values()) {
      if (!entry.sample && performance.now() - entry.at < 1_000) return;
    }
    ping();
  }

  function armGrace() {
    clearTimeout(graceTimer);
    graceTimer = setTimeout(update, SOCKET_GRACE_MS + 50);
  }

  /** The activity socket is open: it is the one watched from now on. */
  function socketOpened(ws) {
    socket = ws;
    watching = true;
    downSince = 0;
    clearTimeout(graceTimer);
    forgetPending();
    misses = 0;
    // What was measured on the socket of before says nothing of this one: a
    // connection that comes back is not "irregular" for its old round trips.
    // The sockets lost are kept — they are what tells a connection that flaps.
    samples = [];
    if (visible()) ping();
    update();
  }

  /** The activity socket closed. `dropped`: lost, not closed on purpose (a
   *  session that ended, a page that hid). `ended`: the session is over,
   *  nothing is watched until the next sign-in. */
  function socketClosed(ws, { dropped = false, ended = false } = {}) {
    if (!watching || (socket && ws !== socket)) return;
    forgetPending();
    if (ended) {
      watching = false;
      socket = null;
      samples = [];
      misses = 0;
      drops = [];
      downSince = 0;
      update();
      return;
    }
    if (!downSince) downSince = Date.now();
    if (dropped) drops.push(Date.now());
    if (visible()) {
      armGrace();
      update();
    }
  }

  /** Another socket of the page (a conversation's) was lost: it counts among
   *  the drops, and the wire is asked at once. */
  function socketDropped() {
    if (!watching || !visible()) return;
    drops.push(Date.now());
    probe();
    update();
  }

  document.addEventListener("visibilitychange", () => {
    if (!visible()) {
      hiddenSince = Date.now();
      forgetPending();
      clearTimeout(graceTimer);
      return;
    }
    if (hiddenSince && Date.now() - hiddenSince > STALE_AFTER_HIDDEN_MS) {
      samples = [];
      drops = [];
    }
    hiddenSince = 0;
    misses = 0;
    if (!watching) return;
    if (open()) ping();
    else {
      // The page reconnects as it comes back: the time of that is not a loss.
      downSince = Date.now();
      armGrace();
    }
    update();
  });
  window.addEventListener("offline", update);
  window.addEventListener("online", probe);
  // Chromium only: the network under the page changed (Wi-Fi to mobile data…).
  if (navigator.connection && typeof navigator.connection.addEventListener === "function") {
    navigator.connection.addEventListener("change", probe);
  }

  return {
    socketOpened,
    socketClosed,
    socketDropped,
    pong,
    probe,
    /** { state, reasons, since, rtt, median, missed, measured, drops }. */
    snapshot,
    /** Hears every change of state or of reasons; returns the function that stops listening. */
    on: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
})();

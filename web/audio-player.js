/* ============================================================================
   Listening to a sound (2026-12-17).
   ----------------------------------------------------------------------------
   A sound file of an agent's folder, of the shared folder or of the machine is
   played where it is, never downloaded first: the browser reads it from the
   route of the files, piece by piece.

   ONE sound at a time, held by one engine (`soundEngine`), and two places to
   command it:
     · the file's own tab (the text editor integration mounts the player in
       it, core.sound.mount): the wave, the controls, the folder's sounds;
     · the tool of the tab bar, there while a sound is loaded, whose window
       holds the same controls on every page of Allkin.
   Both are drawn by `mountSoundPlayer`; whatever one does shows in the other.

   In the right half of a split screen (a page of its own), the engine is the
   one of the page that holds it: the sound goes on when the half is closed,
   and the tab bar commands it.

   The wave is worked out by the browser, by decoding the file a second time.
   An MP3 is decoded a slice after the other, so that an hour of it costs
   little memory; the other formats only whole, hence only when they are short.
   Where there is no wave — too long, a slow or metered connection, a file read
   as root — a plain rail takes its place, and the sound plays all the same.

   Loaded after app.js and bubbles.js, whose helpers it uses.
   ========================================================================== */

const SOUND_EXTENSIONS = new Set(["mp3", "wav", "ogg", "oga", "opus", "flac", "m4a", "aac", "weba"]);
const soundExtension = (name) => (String(name ?? "").includes(".") ? String(name).split(".").pop().toLowerCase() : "");
const isSoundName = (name) => SOUND_EXTENSIONS.has(soundExtension(name));

const SOUND_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
const SOUND_STEP_S = 10;
const SOUND_VOLUME_KEY = "allkin.sound.volume";

/** "4:07", "38:05", "1:02:09"; a dash while the length is not known. */
function soundClock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "–:––";
  const s = Math.floor(seconds);
  const two = (n) => String(n).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** One file, whatever the window that names it. */
const soundKey = (track) => (track ? `${track.agentId}\n${track.path}` : "");
/** `url`: a sound read elsewhere than in a folder (the preview of a file
 *  attached to a mission, or not sent yet). */
const soundUrl = (track) => track.url ?? dataFileUrl(track.agentId, track.path) + (track.root ? "&root=1" : "");

/* ---- The wave: one value every SOUND_PEAK_S, 0 to 1 ---- */

const SOUND_PEAK_S = 0.05;
const SOUND_DECODE_RATE = 8000;
const SOUND_SLICE = 1024 * 1024;
/** Past this the file is not read a second time for its wave. */
const SOUND_WAVE_MAX_BYTES = 80 * 1024 * 1024;
/** A format that is only decoded whole: ten minutes are some 200 MB in memory. */
const SOUND_WHOLE_MAX_S = 10 * 60;

/** Where a frame of MPEG layer III starts from `from`, or -1: a header whose
 *  length leads to another header. */
function mp3FrameAt(bytes, from) {
  const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
  const V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  const lengthAt = (i) => {
    if (bytes[i] !== 0xff || (bytes[i + 1] & 0xe0) !== 0xe0) return 0;
    const version = (bytes[i + 1] >> 3) & 3;
    if (((bytes[i + 1] >> 1) & 3) !== 1 || !RATES[version]) return 0;
    const kbps = (version === 3 ? V1 : V2)[bytes[i + 2] >> 4];
    const rate = RATES[version][(bytes[i + 2] >> 2) & 3];
    if (!kbps || !rate) return 0;
    return Math.floor(((version === 3 ? 144000 : 72000) * kbps) / rate) + ((bytes[i + 2] >> 1) & 1);
  };
  for (let i = from; i < bytes.length - 4; i++) {
    const length = lengthAt(i);
    if (length && i + length < bytes.length - 4 && lengthAt(i + length)) return i;
  }
  return -1;
}

async function soundDecode(buffer) {
  const context = new OfflineAudioContext(1, 1, SOUND_DECODE_RATE);
  return context.decodeAudioData(buffer);
}

function soundPeaksOf(decoded, into) {
  const step = Math.round(decoded.sampleRate * SOUND_PEAK_S);
  const channel = decoded.getChannelData(0);
  for (let i = 0; i < channel.length; i += step) {
    let peak = 0;
    for (let j = i, end = Math.min(i + step, channel.length); j < end; j++) {
      const v = Math.abs(channel[j]);
      if (v > peak) peak = v;
    }
    into.push(peak);
  }
}

/** Reads the wave of `track` ({ duration } known): calls `onPart(peaks, share)`
 *  as it goes, `share` the part of the file read. Throws when there is none. */
async function readSoundWave(track, duration, signal, onPart) {
  const url = soundUrl(track);
  const slice = async (from, to) => {
    // Past the browser's cache, whose entry the player is busy writing: each
    // piece would be asked for twice.
    const res = await fetch(url, { signal, cache: "no-store", headers: { Range: `bytes=${from}-${to}` } });
    if (res.status !== 206) throw new Error(`no ranges (${res.status})`);
    const size = Number(/\/(\d+)$/.exec(res.headers.get("Content-Range") ?? "")?.[1]);
    if (!size || size > SOUND_WAVE_MAX_BYTES) {
      void res.body?.cancel();
      throw new Error("too large");
    }
    return { buffer: await res.arrayBuffer(), size };
  };
  const peaks = [];
  if (soundExtension(track.name) !== "mp3") {
    if (!(duration <= SOUND_WHOLE_MAX_S)) throw new Error("too long");
    const { buffer, size } = await slice(0, SOUND_WAVE_MAX_BYTES);
    if (buffer.byteLength < size) throw new Error("too large");
    soundPeaksOf(await soundDecode(buffer), peaks);
    onPart(peaks, 1);
    return;
  }
  let { buffer, size } = await slice(0, SOUND_SLICE - 1);
  let at = 0;
  // The tag before the sound (a title, a cover): its length is in its head.
  const head = new Uint8Array(buffer, 0, Math.min(10, buffer.byteLength));
  if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) {
    const tag = 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]);
    if (tag >= buffer.byteLength) ({ buffer } = await slice(tag, tag + SOUND_SLICE - 1));
    else buffer = buffer.slice(tag);
    at = tag;
  }
  for (;;) {
    const start = mp3FrameAt(new Uint8Array(buffer), 0);
    at += buffer.byteLength;
    // The very end may hold a tag and no frame any more.
    if (start >= 0) soundPeaksOf(await soundDecode(buffer.slice(start)), peaks);
    else if (at < size) throw new Error("no frame");
    if (signal.aborted) return;
    onPart(peaks, Math.min(1, at / size));
    if (at >= size) return;
    ({ buffer } = await slice(at, at + SOUND_SLICE - 1));
  }
}

/* ---- The engine ---- */

function createSoundEngine() {
  const audio = new Audio();
  audio.preload = "metadata";
  const listeners = new Set();
  const waves = new Map();
  const folders = new Map();
  let reading = null;
  const state = { track: null, status: "idle", error: "", rate: 1, volume: 1 };
  try {
    const saved = Number(localStorage.getItem(SOUND_VOLUME_KEY) ?? "1");
    if (saved >= 0 && saved <= 1) state.volume = saved;
  } catch {
    // Private window: full volume.
  }
  audio.volume = state.volume;

  const emit = (what, detail = {}) => {
    for (const listener of [...listeners]) {
      try {
        listener(what, detail);
      } catch {
        // The page it belonged to is gone (a closed half of a split screen).
        listeners.delete(listener);
      }
    }
  };
  const setStatus = (status, error = "") => {
    state.status = status;
    state.error = error;
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = status === "playing" ? "playing" : state.track ? "paused" : "none";
    emit("state");
  };

  function wave(track) {
    const known = waves.get(soundKey(track));
    if (known) return;
    const net = navigator.connection;
    // The pages' policy lets nothing read an address of this device but the player.
    if (track.url?.startsWith("blob:")) return;
    if (track.root || net?.saveData || net?.type === "cellular" || typeof OfflineAudioContext !== "function") return;
    reading?.abort();
    reading = new AbortController();
    const { signal } = reading;
    readSoundWave(track, audio.duration, signal, (peaks, share) => {
      if (signal.aborted) return;
      waves.set(soundKey(track), { peaks, share });
      // The last ones heard are enough: an hour is some 72,000 values.
      while (waves.size > 8) waves.delete(waves.keys().next().value);
      emit("wave");
    }).catch(() => {
      // Aborted, or no wave to draw: the rail. Half a wave is none.
      waves.delete(soundKey(track));
      emit("wave");
    });
  }

  function start() {
    audio.play().catch((err) => {
      // A pause or another sound meanwhile; a refusal of the browser before
      // any gesture waits for the button; what cannot be read has its event.
      if (err?.name === "NotAllowedError") setStatus("paused");
    });
  }

  const engine = {
    state,
    get time() {
      return state.track ? audio.currentTime : 0;
    },
    get duration() {
      return state.track ? audio.duration : NaN;
    },
    isCurrent: (track) => Boolean(state.track) && soundKey(track) === soundKey(state.track),
    wave: (track) => waves.get(soundKey(track)) ?? null,
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Plays a file: { agentId, path, name, root? }. The one already loaded goes on. */
    play(track) {
      if (engine.isCurrent(track) && state.status !== "error") {
        start();
        return;
      }
      const from = state.track;
      reading?.abort();
      state.track = { agentId: track.agentId, path: track.path, name: track.name, root: Boolean(track.root), ...(track.url ? { url: track.url } : {}) };
      audio.src = soundUrl(state.track);
      // A new source takes the default rate.
      audio.defaultPlaybackRate = state.rate;
      audio.playbackRate = state.rate;
      if ("mediaSession" in navigator && typeof MediaMetadata === "function") {
        navigator.mediaSession.metadata = new MediaMetadata({ title: track.name, artist: "Allkin" });
      }
      setStatus("loading");
      emit("track", { from });
      start();
    },
    pause: () => audio.pause(),
    toggle() {
      if (!state.track) return;
      if (state.status === "error") engine.play(state.track);
      else if (audio.paused) start();
      else audio.pause();
    },
    /** Unloads the sound: the tool of the tab bar goes with it. */
    stop() {
      const from = state.track;
      if (!from) return;
      reading?.abort();
      state.track = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
      setStatus("idle");
      emit("track", { from, stopped: true });
    },
    seek(seconds) {
      if (!state.track || !Number.isFinite(audio.duration)) return;
      audio.currentTime = Math.min(Math.max(0, seconds), audio.duration);
      emit("time");
    },
    setRate(rate) {
      state.rate = rate;
      audio.defaultPlaybackRate = rate;
      audio.playbackRate = rate;
      emit("state");
    },
    setVolume(volume) {
      state.volume = Math.min(1, Math.max(0, volume));
      audio.volume = state.volume;
      try {
        localStorage.setItem(SOUND_VOLUME_KEY, String(state.volume));
      } catch {
        // Private window: kept for the page.
      }
      emit("state");
    },
    /** The sounds of the file's folder, itself included, by name: each a
     *  track with its size. Read again after half a minute. */
    async siblings(track) {
      if (track.url) return [track];
      // The routes name a file of the machine from "/", its folder without it.
      const machine = track.agentId === ALLKIN_SCOPE;
      const folder = track.path.includes("/") ? track.path.slice(0, track.path.lastIndexOf("/")) : "";
      const key = `${track.agentId}\n${folder}`;
      const known = folders.get(key);
      if (known && Date.now() - known.at < 30_000) return known.list;
      const list = api(`/api/agents/${encodeURIComponent(track.agentId)}/data?path=${encodeURIComponent(machine ? folder.replace(/^\/+/, "") : folder)}`).then(({ entries }) =>
        entries
          .filter((entry) => entry.type !== "dir" && isSoundName(entry.name) && !entry.lock)
          .sort((a, b) => a.name.localeCompare(b.name, I18n.locale, { numeric: true, sensitivity: "base" }))
          .map((entry) => ({ agentId: track.agentId, path: folder || machine ? `${folder}/${entry.name}` : entry.name, name: entry.name, size: entry.size })),
      );
      folders.set(key, { at: Date.now(), list });
      if (folders.size > 20) folders.delete(folders.keys().next().value);
      list.catch(() => folders.delete(key));
      return list;
    },
    /** The sound before (-1) or after (1) `track` in its folder, or null. */
    async neighbour(track, step) {
      const list = await engine.siblings(track).catch(() => []);
      const at = list.findIndex((entry) => soundKey(entry) === soundKey(track));
      return at < 0 ? null : (list[at + step] ?? null);
    },
  };

  audio.addEventListener("playing", () => setStatus("playing"));
  audio.addEventListener("waiting", () => state.track && setStatus("loading"));
  audio.addEventListener("pause", () => state.track && !audio.ended && state.status !== "error" && setStatus("paused"));
  audio.addEventListener("ended", () => setStatus("ended"));
  audio.addEventListener("timeupdate", () => emit("time"));
  audio.addEventListener("seeked", () => emit("time"));
  audio.addEventListener("durationchange", () => emit("time"));
  audio.addEventListener("loadedmetadata", () => state.track && wave(state.track));
  audio.addEventListener("error", async () => {
    const track = state.track;
    if (!track) return;
    reading?.abort();
    // The server's reason when it refuses the file; else the browser does not
    // know the format.
    let reason = t("sound.unsupported");
    try {
      const res = await fetch(soundUrl(track), { headers: { Range: "bytes=0-0" } });
      if (!res.ok) reason = (await res.json().catch(() => ({}))).error || t("common.errorStatus", { status: res.status });
      else void res.body?.cancel();
    } catch {
      reason = t("sound.unreachable");
    }
    if (engine.isCurrent(track)) setStatus("error", reason);
  });

  // The controls of the system: a phone's locked screen, the keys of a keyboard.
  if ("mediaSession" in navigator) {
    const step = async (by) => {
      const next = state.track && (await engine.neighbour(state.track, by));
      if (next) engine.play(next);
    };
    const actions = {
      play: () => start(),
      pause: () => audio.pause(),
      stop: () => engine.stop(),
      seekbackward: () => engine.seek(audio.currentTime - SOUND_STEP_S),
      seekforward: () => engine.seek(audio.currentTime + SOUND_STEP_S),
      seekto: (e) => engine.seek(e.seekTime),
      previoustrack: () => void step(-1),
      nexttrack: () => void step(1),
    };
    for (const [action, handler] of Object.entries(actions)) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // Not an action this browser knows.
      }
    }
  }
  return engine;
}

/** The engine of this page — in the right half of a split screen, the one of
 *  the page that holds it. */
const soundEngine = (() => {
  if (PANE_MODE) {
    try {
      if (window.parent.allkinSound) return window.parent.allkinSound;
    } catch {
      // Not our page around: an engine of its own.
    }
  }
  return createSoundEngine();
})();
window.allkinSound = soundEngine;

/* ---- The player, drawn ---- */

/** Phosphor: light, the transport in fill. */
const SOUND_GLYPHS = {
  headphones: "M200.47,56.07A101.37,101.37,0,0,0,128.77,26H128A102,102,0,0,0,26,128v56a22,22,0,0,0,22,22H64a22,22,0,0,0,22-22V144a22,22,0,0,0-22-22H38.2A90.12,90.12,0,0,1,192,64.52,89.41,89.41,0,0,1,217.81,122H192a22,22,0,0,0-22,22v40a22,22,0,0,0,22,22h16a22,22,0,0,0,22-22V128A101.44,101.44,0,0,0,200.47,56.07ZM64,134a10,10,0,0,1,10,10v40a10,10,0,0,1-10,10H48a10,10,0,0,1-10-10V134Zm154,50a10,10,0,0,1-10,10H192a10,10,0,0,1-10-10V144a10,10,0,0,1,10-10h26Z",
  volume: "M154.64,26.61a6,6,0,0,0-6.32.65L77.94,82H32A14,14,0,0,0,18,96v64a14,14,0,0,0,14,14H77.94l70.38,54.74A6,6,0,0,0,158,224V32A6,6,0,0,0,154.64,26.61ZM30,160V96a2,2,0,0,1,2-2H74v68H32A2,2,0,0,1,30,160Zm116,51.73L86,165.07V90.93l60-46.66Zm50.53-108.85a38,38,0,0,1,0,50.24,6,6,0,1,1-9-7.94,26,26,0,0,0,0-34.37,6,6,0,0,1,9-7.93ZM246,128a77.86,77.86,0,0,1-19.86,52,6,6,0,1,1-8.94-8,66,66,0,0,0,0-88,6,6,0,1,1,8.94-8A77.86,77.86,0,0,1,246,128Z",
  back: "M222,128a94,94,0,0,1-92.74,94H128a93.43,93.43,0,0,1-64.5-25.65,6,6,0,1,1,8.24-8.72A82,82,0,1,0,70,70l-.19.19L39.44,98H72a6,6,0,0,1,0,12H24a6,6,0,0,1-6-6V56a6,6,0,0,1,12,0V90.34L61.63,61.4A94,94,0,0,1,222,128Z",
  forward: "M238,56v48a6,6,0,0,1-6,6H184a6,6,0,0,1,0-12h32.55l-30.38-27.8c-.06-.06-.12-.13-.19-.19a82,82,0,1,0-1.7,117.65,6,6,0,0,1,8.24,8.73A93.46,93.46,0,0,1,128,222h-1.28A94,94,0,1,1,194.37,61.4L226,90.35V56a6,6,0,1,1,12,0Z",
  play: "M240,128a15.74,15.74,0,0,1-7.6,13.51L88.32,229.65a16,16,0,0,1-16.2.3A15.86,15.86,0,0,1,64,216.13V39.87a15.86,15.86,0,0,1,8.12-13.82,16,16,0,0,1,16.2.3L232.4,114.49A15.74,15.74,0,0,1,240,128Z",
  pause: "M216,48V208a16,16,0,0,1-16,16H160a16,16,0,0,1-16-16V48a16,16,0,0,1,16-16h40A16,16,0,0,1,216,48ZM96,32H56A16,16,0,0,0,40,48V208a16,16,0,0,0,16,16H96a16,16,0,0,0,16-16V48A16,16,0,0,0,96,32Z",
  previous: "M208,47.88V208.12a16,16,0,0,1-24.43,13.43L64,146.77V216a8,8,0,0,1-16,0V40a8,8,0,0,1,16,0v69.23L183.57,34.45A15.95,15.95,0,0,1,208,47.88Z",
  next: "M208,40V216a8,8,0,0,1-16,0V146.77L72.43,221.55A15.95,15.95,0,0,1,48,208.12V47.88A15.95,15.95,0,0,1,72.43,34.45L192,109.23V40a8,8,0,0,1,16,0Z",
};
/** `seconds`: written inside the two arrows that go round. */
const soundGlyph = (name, seconds = "") =>
  `<svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="${SOUND_GLYPHS[name]}"/>${seconds ? `<text x="128" y="158" text-anchor="middle" font-size="84" font-weight="700">${seconds}</text>` : ""}</svg>`;

/** The mark of the sound heard — the tab bar's tool, its tab, its row in the
 *  explorer —: three bars, that move while it plays. */
const soundEqualizer = (playing = soundEngine.state.status === "playing") =>
  `<svg class="icon sound-eq${playing ? " is-playing" : ""}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="4.5" y="9" width="3.5" height="11" rx="1"/><rect x="10.25" y="4" width="3.5" height="16" rx="1"/><rect x="16" y="12" width="3.5" height="8" rx="1"/></svg>`;

const soundMusicIcon = () => objectIconMarkup("music", OBJECT_FAMILIES.violet);

/** Where a file is, in words: "Shared folder › Podcast". */
function soundPlace(track) {
  const folder = track.path.split("/").slice(0, -1).filter(Boolean);
  const root = track.agentId === SHARE_SCOPE ? t("share.name") : track.agentId === ALLKIN_SCOPE ? "" : (state.agents.find((a) => a.id === track.agentId)?.name ?? track.agentId);
  return [root, ...folder].filter(Boolean).join(" › ");
}

/** The bars of a wave `width` pixels wide and 100 high, one path. */
function soundWavePath(wave, width) {
  const count = Math.max(8, Math.floor(width / 4));
  const { peaks, share } = wave;
  const known = Math.round(count * share);
  const bars = [];
  for (let i = 0; i < known; i++) {
    const from = Math.floor((i / known) * peaks.length);
    const to = Math.max(from + 1, Math.floor(((i + 1) / known) * peaks.length));
    let sum = 0;
    for (let j = from; j < to; j++) sum += peaks[j] ?? 0;
    bars.push(sum / (to - from));
  }
  // The loudest fill the height, whatever the level of the recording.
  const top = [...bars].sort((a, b) => a - b)[Math.floor(bars.length * 0.97)] || 1;
  let path = "";
  for (let i = 0; i < count; i++) {
    const h = Math.max(4, Math.min(1, (bars[i] ?? 0) / top) * 96);
    path += `M${i * 4 + 1.2} ${((100 - h) / 2).toFixed(1)}v${h.toFixed(1)}`;
  }
  return { path, width: count * 4 };
}

/**
 * Draws the player into `host` and keeps it true.
 *   track     the file shown: at rest until it is the one loaded
 *   compact   the window of the tab bar: the file's name, no list
 *   folder    false: the file alone, without what is beside it (a preview)
 *   onOpen    (compact) a press on the name
 *   onTrack   another file took the place of the one shown: its tab follows
 * Returns { destroy }.
 */
function mountSoundPlayer(host, { track, compact = false, folder = true, onOpen = null, onTrack = null } = {}) {
  const engine = soundEngine;
  const make = (tag, className, parent) => {
    const node = document.createElement(tag);
    node.className = className;
    parent?.appendChild(node);
    return node;
  };
  const button = (className, glyph, label, onClick, parent) => {
    const node = make("button", className, parent);
    node.type = "button";
    node.innerHTML = glyph;
    node.title = label;
    node.setAttribute("aria-label", label);
    node.addEventListener("click", onClick);
    return node;
  };
  const current = () => engine.isCurrent(track);

  const root = make("div", `sound-player${compact ? " is-compact" : ""}`);
  if (compact) {
    const name = make("button", "sound-name", root);
    name.type = "button";
    name.title = t("sound.openTab");
    name.innerHTML = `<span class="sound-name-ico">${soundMusicIcon()}</span><span class="sound-name-text"><b></b><small></small></span>`;
    name.querySelector("b").textContent = track.name;
    name.querySelector("small").textContent = soundPlace(track);
    name.addEventListener("click", () => onOpen?.(track));
  }

  const rail = make("div", "sound-wave", root);
  rail.tabIndex = 0;
  rail.setAttribute("role", "slider");
  rail.setAttribute("aria-label", t("sound.position"));
  rail.setAttribute("aria-valuemin", "0");
  const clocks = make("div", "sound-clocks", root);
  const at = make("span", "", clocks);
  const total = make("span", "", clocks);
  const failed = make("p", "sound-error hidden", root);
  failed.setAttribute("role", "alert");

  const controls = make("div", "sound-controls", root);
  const left = make("div", "sound-side", controls);
  const centre = make("div", "sound-transport", controls);
  const right = make("div", "sound-side is-right", controls);
  const rate = make("button", "secondary sound-rate", left);
  rate.type = "button";
  rate.title = t("sound.speed");
  rate.setAttribute("aria-haspopup", "menu");
  const rateLabel = (value) => `${value.toLocaleString(I18n.locale)}×`;
  rate.addEventListener("click", (e) => {
    // The press that opens a menu would close it, on its way up the page.
    e.stopPropagation();
    openHubMenu(
      rate,
      SOUND_RATES.map((value) => ({ label: rateLabel(value), active: value === engine.state.rate, onClick: () => engine.setRate(value) })),
      { choice: true, label: t("sound.speed") },
    );
  });
  const go = (by) => engine.neighbour(track, by).then((next) => next && engine.play(next));
  const back = button("sound-btn", soundGlyph("back", "10"), t("sound.back"), () => engine.seek(engine.time - SOUND_STEP_S), centre);
  const previous = button("sound-btn", soundGlyph("previous"), t("sound.previous"), () => {
    // As on every player: the beginning first, the sound before then.
    if (current() && engine.time > 3) engine.seek(0);
    else void go(-1);
  }, centre);
  const main = button("sound-play", "", "", () => (current() ? engine.toggle() : engine.play(track)), centre);
  const next = button("sound-btn", soundGlyph("next"), t("sound.next"), () => void go(1), centre);
  const forward = button("sound-btn", soundGlyph("forward", "10"), t("sound.forward"), () => engine.seek(engine.time + SOUND_STEP_S), centre);
  const volumeBox = make("div", "sound-volume", right);
  volumeBox.title = t("sound.volume");
  volumeBox.innerHTML = soundGlyph("volume");
  const volume = make("input", "", volumeBox);
  Object.assign(volume, { type: "range", min: "0", max: "1", step: "0.01" });
  volume.setAttribute("aria-label", t("sound.volume"));
  volume.addEventListener("input", () => engine.setVolume(Number(volume.value)));
  if (compact) {
    const stop = make("button", "secondary sound-stop", right);
    stop.type = "button";
    stop.textContent = t("sound.stop");
    stop.addEventListener("click", () => engine.stop());
  }

  /* The position: a press or a drag on the wave, the arrows. */
  let drag = null;
  const shareAt = (e) => {
    const box = rail.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
  };
  const seekable = () => current() && Number.isFinite(engine.duration);
  rail.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !seekable()) return;
    rail.setPointerCapture(e.pointerId);
    drag = shareAt(e);
    paintTime();
  });
  rail.addEventListener("pointermove", (e) => {
    if (drag === null) return;
    drag = shareAt(e);
    paintTime();
  });
  const drop = (e) => {
    if (drag === null) return;
    const share = drag;
    drag = null;
    if (e.type === "pointerup") engine.seek(share * engine.duration);
    paintTime();
  };
  rail.addEventListener("pointerup", drop);
  rail.addEventListener("pointercancel", drop);
  rail.addEventListener("keydown", (e) => {
    if (!seekable()) return;
    const to = { ArrowLeft: engine.time - 5, ArrowDown: engine.time - 5, ArrowRight: engine.time + 5, ArrowUp: engine.time + 5, PageDown: engine.time - 60, PageUp: engine.time + 60, Home: 0, End: engine.duration }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    engine.seek(to);
  });

  let drawnWidth = 0;
  function paintWave() {
    const wave = engine.wave(track);
    const width = rail.clientWidth;
    drawnWidth = width;
    rail.classList.toggle("is-plain", !wave);
    if (!wave || !width) {
      rail.innerHTML = '<span class="sound-rail"></span><span class="sound-rail is-done"></span><span class="sound-head"></span>';
    } else {
      const { path, width: w } = soundWavePath(wave, width);
      const bars = (cls) => `<svg class="sound-bars${cls}" viewBox="0 0 ${w} 100" preserveAspectRatio="none" aria-hidden="true"><path d="${path}"/></svg>`;
      rail.innerHTML = `${bars("")}${bars(" is-done")}<span class="sound-head"></span>`;
    }
    paintTime();
  }
  function paintTime() {
    const on = current();
    const duration = on ? engine.duration : NaN;
    const time = drag !== null ? drag * duration : on ? engine.time : 0;
    const share = duration > 0 && Number.isFinite(duration) ? Math.min(1, time / duration) : 0;
    rail.style.setProperty("--sound-at", `${(share * 100).toFixed(3)}%`);
    const clock = soundClock(time);
    if (at.textContent !== clock) {
      at.textContent = clock;
      rail.setAttribute("aria-valuenow", String(Math.floor(time)));
      rail.setAttribute("aria-valuetext", clock);
    }
    const end = soundClock(duration);
    if (total.textContent !== end) {
      total.textContent = end;
      rail.setAttribute("aria-valuemax", String(Number.isFinite(duration) ? Math.floor(duration) : 0));
    }
  }
  let frame = 0;
  const follow = () => {
    frame = 0;
    paintTime();
    if (current() && engine.state.status === "playing") frame = requestAnimationFrame(follow);
  };
  function paintState() {
    const on = current();
    const { status, error } = engine.state;
    const running = on && (status === "playing" || status === "loading");
    main.innerHTML = soundGlyph(running ? "pause" : "play");
    main.title = t(running ? "sound.pause" : "sound.play");
    main.setAttribute("aria-label", main.title);
    main.classList.toggle("is-loading", on && status === "loading");
    failed.textContent = on && status === "error" ? error : "";
    failed.classList.toggle("hidden", !failed.textContent);
    back.disabled = forward.disabled = !on || status === "error";
    rail.classList.toggle("is-off", !on || status === "error");
    rate.textContent = rateLabel(engine.state.rate);
    if (document.activeElement !== volume) volume.value = String(engine.state.volume);
    for (const row of root.querySelectorAll(".sound-row")) {
      const here = engine.state.track && row.dataset.key === soundKey(engine.state.track);
      row.classList.toggle("is-current", Boolean(here));
      row.querySelector(".sound-row-ico").innerHTML = here ? soundEqualizer() : soundMusicIcon();
    }
    if (!frame && on && status === "playing") frame = requestAnimationFrame(follow);
    paintTime();
  }

  /* The folder: what comes before and after, and its list in the tab. */
  previous.disabled = next.disabled = true;
  let alive = true;
  if (!folder) previous.hidden = next.hidden = true;
  else void engine.siblings(track).then((list) => {
    if (!alive) return;
    const here = list.findIndex((entry) => soundKey(entry) === soundKey(track));
    previous.disabled = here < 0;
    next.disabled = here < 0 || here === list.length - 1;
    if (compact || list.length < 2) return;
    const card = make("div", "sound-list", root);
    make("h3", "sound-list-title", card).textContent = t("sound.folder");
    for (const entry of list) {
      const row = make("button", "sound-row", card);
      row.type = "button";
      row.dataset.key = soundKey(entry);
      row.innerHTML = '<span class="sound-row-ico"></span><span class="sound-row-name"></span><small></small>';
      row.querySelector(".sound-row-name").textContent = entry.name;
      row.querySelector("small").textContent = formatSize(entry.size);
      row.title = entry.name;
      row.addEventListener("click", () => {
        if (engine.isCurrent(entry)) engine.toggle();
        else if (soundKey(entry) === soundKey(track)) engine.play(track);
        else {
          engine.play(entry);
          // The tab goes to the file chosen, whatever was heard before.
          if (alive) onTrack?.(entry);
        }
      });
    }
    paintState();
  }, () => {});

  const off = engine.on((what, detail) => {
    if (what === "wave") paintWave();
    else if (what === "time") paintTime();
    else if (what === "state") paintState();
    else if (what === "track") {
      if (engine.state.track && soundKey(detail.from) === soundKey(track) && !current()) onTrack?.(engine.state.track);
      else {
        paintWave();
        paintState();
      }
    }
  });
  const onKey = (e) => {
    // Space, while nothing has the focus: as on every player.
    if (e.key !== " " || e.ctrlKey || e.metaKey || e.altKey || (document.activeElement && document.activeElement !== document.body) || !root.offsetParent) return;
    e.preventDefault();
    main.click();
  };
  if (!compact) document.addEventListener("keydown", onKey);
  const sizes = new ResizeObserver(() => {
    if (rail.clientWidth !== drawnWidth) paintWave();
  });
  const destroy = () => {
    alive = false;
    off();
    sizes.disconnect();
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("pagehide", destroy);
    if (frame) cancelAnimationFrame(frame);
    root.remove();
  };
  // The half of a split screen closed: the engine outlives this page.
  window.addEventListener("pagehide", destroy);
  host.appendChild(root);
  sizes.observe(rail);
  paintWave();
  paintState();
  return { destroy };
}

/* ---- The tool of the tab bar and its window ---- */

const SOUND_WINDOW = "sound";
let soundWindowPlayer = null;

function openSoundWindow() {
  const track = soundEngine.state.track;
  if (!track) return;
  const shown = openAnchoredWindow({
    key: SOUND_WINDOW,
    button: el("header-sound-btn"),
    title: t("sound.title"),
    icon: soundGlyph("headphones"),
    meta: null,
    className: "sound-window",
    onClose: () => {
      soundWindowPlayer?.destroy();
      soundWindowPlayer = null;
    },
  });
  if (!shown) return;
  const fill = (file) => {
    soundWindowPlayer?.destroy();
    soundWindowPlayer = mountSoundPlayer(shown.body, {
      track: file,
      compact: true,
      onOpen: (opened) => {
        closeAnchoredWindow();
        openTab(opened.agentId, "file", { path: opened.path, name: opened.name });
      },
      onTrack: fill,
    });
    placeAnchoredWindow();
  };
  fill(track);
}

if (!PANE_MODE) {
  const tool = el("header-sound-btn");
  tool.addEventListener("click", (e) => {
    e.stopPropagation();
    openSoundWindow();
  });
  let shownAs = "";
  const refresh = () => {
    const { track, status } = soundEngine.state;
    const as = `${soundKey(track)}|${status === "playing"}`;
    if (as === shownAs) return;
    shownAs = as;
    if (!track && anchoredWindowOpen(SOUND_WINDOW)) closeAnchoredWindow();
    tool.dataset.unavailable = track ? "" : "1";
    tool.classList.toggle("is-on", Boolean(track));
    tool.querySelector(".sound-eq").classList.toggle("is-playing", status === "playing");
    tool.title = track ? `${t("sound.title")} — ${track.name}` : t("sound.title");
    applyHeaderTools();
    // The tab of the sound heard wears its mark.
    renderTabBar();
  };
  soundEngine.on((what) => {
    if (what === "state" || what === "track") refresh();
  });
}

/** What wears the tab of a sound: the mark of the one heard, else the object. */
function soundTabIcon(tab) {
  return soundEngine.isCurrent(tab) && soundEngine.state.status !== "idle" ? soundEqualizer() : soundMusicIcon();
}

/** For the integrations (core.sound). */
const soundApi = Object.freeze({
  isSound: isSoundName,
  /** Plays a file: { agentId, path, name, root? }. */
  play: (track) => soundEngine.play(track),
  mount: mountSoundPlayer,
  siblings: (track) => soundEngine.siblings(track),
  place: soundPlace,
  /** Is this file the one loaded? */
  isCurrent: (track) => soundEngine.isCurrent(track),
  equalizer: () => soundEqualizer(),
  /** Hears "track" and "state" (and "time", "wave"); returns the way to stop. */
  on: (listener) => soundEngine.on(listener),
});

/* A voice recording from the send box (2026-12-21): the microphone at the
   right of the field. While it records, a bar takes the field's place — throw
   away, how long, the level heard, keep. Kept, it is turned into text by the
   transcription service in force (Settings › AI provider › Transcription) and
   the words join the field, to be read and corrected before they leave; the
   sound itself leaves too only if one asks for it, on its row above the
   field. Without such a service, the sound joins the tray of files.

   The browser's own format changes with the browser, and few services read
   them all: the sound is written as a WAV — one channel, 24 kHz, 16 bits —,
   which everything plays and transcribes. Five minutes at most. */

const VOICE_RATE = 24_000;
const VOICE_MAX_MS = 5 * 60_000;
/** Under that, a press by mistake. */
const VOICE_MIN_MS = 400;

/** The recording under way: { recorder, stream, context, startedAt, … }, or null. */
let voiceTake = null;
/** The recording being turned into text: { abort }, or null. */
let voiceWriting = null;
/** Recordings turned into text whose sound may still be attached: [{ file, ms }]. */
let voiceOffers = [];
/** The browser is asking for the microphone. */
let voiceAsking = false;

function wavOf(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const word = (at, text) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  word(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  word(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // one channel
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([view], { type: "audio/wav" });
}

/** What the browser recorded, as a WAV. */
async function voiceToWav(blob) {
  // Decoding in a context gives the sound at the rate of that context.
  const decoded = await new OfflineAudioContext(1, 1, VOICE_RATE).decodeAudioData(await blob.arrayBuffer());
  const mono = new Float32Array(decoded.length);
  for (let c = 0; c < decoded.numberOfChannels; c++) {
    const channel = decoded.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / decoded.numberOfChannels;
  }
  return wavOf(mono, VOICE_RATE);
}

function voiceFileName(extension) {
  const now = new Date();
  const two = (n) => String(n).padStart(2, "0");
  return `${t("chat.voice.fileName")}-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}h${two(now.getMinutes())}m${two(now.getSeconds())}.${extension}`;
}

function voiceTime(ms) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The bar: "record", "write" (the words on their way), or null for the field. */
function showVoiceBar(what) {
  const on = Boolean(what);
  el("chat-form").classList.toggle("is-recording", on);
  el("chat-form").classList.toggle("is-writing", what === "write");
  el("voice-writing").textContent = what === "write" ? t("chat.voice.writing") : "";
  el("voice-bar").classList.toggle("hidden", !on);
  if (!on) ajusterHauteurSaisie(el("chat-input"));
}

/** The level heard, the latest at the right; the clock; the limits. */
function drawVoiceLevel(take) {
  if (voiceTake !== take) return;
  take.frame = requestAnimationFrame(() => drawVoiceLevel(take));
  take.analyser.getFloatTimeDomainData(take.samples);
  let sum = 0;
  for (const s of take.samples) sum += s * s;
  take.peak = Math.max(take.peak, Math.min(1, Math.sqrt(sum / take.samples.length) * 5));
  const now = performance.now();
  if (now - take.drawnAt < 70) return;
  take.drawnAt = now;
  take.levels.push(take.peak);
  take.peak = 0;
  const canvas = el("voice-level");
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
  if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
  const pen = canvas.getContext("2d");
  pen.setTransform(ratio, 0, 0, ratio, 0, 0);
  pen.clearRect(0, 0, width, height);
  pen.fillStyle = getComputedStyle(canvas).color;
  const count = Math.floor(width / 5);
  take.levels = take.levels.slice(-count);
  take.levels.forEach((level, i) => {
    const tall = Math.max(2, level * height);
    pen.fillRect(width - (take.levels.length - i) * 5, (height - tall) / 2, 2.5, tall);
  });
}

/** Runs beside the drawing, which a hidden page suspends. */
function watchVoice(take) {
  const elapsed = performance.now() - take.startedAt;
  el("voice-time").textContent = voiceTime(elapsed);
  // Five minutes; or the send box gone from the screen (another window of
  // Allkin, the lock): a microphone never stays open unseen.
  if (elapsed >= VOICE_MAX_MS || el("chat-form").getClientRects().length === 0) stopVoice(true);
}

async function startVoice() {
  if (voiceTake || voiceWriting || voiceAsking || !state.currentSessionId) return;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder !== "function") {
    showToast(t("chat.voice.insecure"), "error");
    return;
  }
  voiceAsking = true;
  el("voice-btn").disabled = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    // What plays here would be recorded with the voice.
    if (soundEngine.state.status === "playing") soundEngine.pause();
    const recorder = new MediaRecorder(stream);
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const take = { recorder, stream, context, analyser, samples: new Float32Array(analyser.fftSize), levels: [], peak: 0, drawnAt: 0, chunks: [], keep: true, startedAt: performance.now(), stoppedAt: 0 };
    recorder.addEventListener("dataavailable", (e) => e.data.size > 0 && take.chunks.push(e.data));
    // Also when the microphone is unplugged or taken back.
    recorder.addEventListener("stop", () => void endVoice(take));
    recorder.start(1000);
    voiceTake = take;
    el("voice-time").textContent = voiceTime(0);
    showVoiceBar("record");
    el("voice-keep").focus({ preventScroll: true });
    take.clock = setInterval(() => watchVoice(take), 250);
    drawVoiceLevel(take);
  } catch (err) {
    for (const track of stream?.getTracks() ?? []) track.stop();
    const why = { NotAllowedError: "denied", SecurityError: "denied", NotFoundError: "missing" }[err?.name] ?? "failed";
    showToast(t(`chat.voice.${why}`), "error");
  } finally {
    voiceAsking = false;
    el("voice-btn").disabled = false;
  }
}

/** Ends the recording: kept, it joins the tray. */
function stopVoice(keep) {
  const take = voiceTake;
  if (!take || take.recorder.state === "inactive") return;
  take.keep = keep;
  take.recorder.stop();
}

async function endVoice(take) {
  const lasted = performance.now() - take.startedAt;
  voiceTake = null;
  clearInterval(take.clock);
  cancelAnimationFrame(take.frame);
  for (const track of take.stream.getTracks()) track.stop();
  void take.context.close();
  const heard = new Blob(take.chunks, { type: take.recorder.mimeType });
  if (!take.keep || lasted < VOICE_MIN_MS || heard.size === 0) {
    backToField();
    if (take.keep) showToast(t("chat.voice.empty"), "error");
    return;
  }
  const writing = { abort: new AbortController() };
  voiceWriting = writing;
  showVoiceBar("write");
  el("voice-drop").focus({ preventScroll: true });
  let file;
  try {
    const wav = await voiceToWav(heard);
    file = new File([wav], voiceFileName("wav"), { type: wav.type });
  } catch {
    // Not decoded: the browser's own file rather than nothing.
    const extension = heard.type.includes("mp4") ? "m4a" : heard.type.includes("ogg") ? "ogg" : "webm";
    file = new File([heard], voiceFileName(extension), { type: heard.type });
  }
  let words = null;
  let failure = null;
  try {
    words = await transcribeVoice(file, writing.abort.signal);
  } catch (err) {
    failure = err;
  }
  // Thrown away meanwhile.
  if (voiceWriting !== writing) return;
  voiceWriting = null;
  if (words) {
    const input = el("chat-input");
    input.value += (input.value && !/\s$/.test(input.value) ? " " : "") + words;
    voiceOffers.push({ file, ms: lasted });
    renderVoiceOffers();
    backToField();
    input.setSelectionRange(input.value.length, input.value.length);
    return;
  }
  // No words: the sound is what is left of what was said.
  backToField();
  void attachFiles([file]);
  if (!failure) showToast(t("chat.voice.silent"), "error");
  else if (failure.code === "no-transcription") showToast(t("chat.voice.noService"), "ok");
  else showToast(t("chat.voice.notWritten", { error: failure.message }), "error");
}

function backToField() {
  showVoiceBar(null);
  if (el("chat-form").getClientRects().length > 0) el("chat-input").focus({ preventScroll: true });
}

/** The words of a sound, by the service in force; throws with the server's code. */
async function transcribeVoice(file, signal) {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch("/api/speech/transcribe", { method: "POST", body: form, signal });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || t("common.errorStatus", { status: res.status })), { code: data.code });
  return String(data.text ?? "").trim();
}

/* ---- The sound of what was written: with the message, or not ---- */

function renderVoiceOffers() {
  const box = el("voice-offers");
  box.classList.toggle("hidden", voiceOffers.length === 0);
  box.replaceChildren(
    ...voiceOffers.map((offer) => {
      const row = document.createElement("div");
      row.className = "voice-offer";
      row.innerHTML = fileGlyph("audio");
      const name = document.createElement("button");
      name.type = "button";
      name.className = "ghost voice-offer-name";
      name.title = t("filePreview.open", { path: offer.file.name });
      name.addEventListener("click", () => openFilePreview({ name: offer.file.name, mimeType: offer.file.type, size: offer.file.size, file: offer.file }));
      name.textContent = `${t("chat.voice.fileName")} · ${voiceTime(offer.ms)}`;
      const attach = document.createElement("button");
      attach.type = "button";
      attach.className = "secondary voice-offer-attach";
      attach.textContent = t("chat.voice.attach");
      attach.title = t("chat.voice.attach.tip");
      const leave = () => {
        voiceOffers = voiceOffers.filter((other) => other !== offer);
        renderVoiceOffers();
        el("chat-input").focus({ preventScroll: true });
      };
      attach.addEventListener("click", () => {
        void attachFiles([offer.file]);
        leave();
      });
      const close = rowButton("", t("chat.voice.textOnly"), leave);
      close.innerHTML = ICON_CLOSE;
      row.append(name, attach, close);
      return row;
    })
  );
}

function clearVoiceOffers() {
  if (voiceOffers.length === 0) return;
  voiceOffers = [];
  renderVoiceOffers();
}

/** The bin, Escape: the recording under way, or the one being written. */
function dropVoice() {
  if (voiceTake) stopVoice(false);
  else if (voiceWriting) {
    voiceWriting.abort.abort();
    voiceWriting = null;
    backToField();
  }
}

el("voice-btn").addEventListener("click", () => void startVoice());
el("voice-keep").addEventListener("click", () => stopVoice(true));
el("voice-drop").addEventListener("click", dropVoice);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !(voiceTake || voiceWriting)) return;
  e.preventDefault();
  e.stopPropagation();
  dropVoice();
}, true);

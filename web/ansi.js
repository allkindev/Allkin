/* ===========================================================================
   Terminal output, drawn as a terminal draws it (2026-11-15).

   A script or a command writes for a terminal: colours and weights as escape
   sequences (ESC [ 1 m, ESC [ 32 m…), a carriage return to redraw a line of
   progress, a title sent to the window. Shown as plain text all of that is
   noise — « ␛[1m1. Connexion␛[0m ». This file reads it the way a terminal
   does, into spans:

     · SGR — bold, dim, italic, underline, strike, inverse, the 16 colours
       (tokens --ansi-0 … --ansi-15 of web/style.css, set per theme), the 256
       and the 24-bit ones (literal, as the script asked for them);
     · a lone carriage return redraws the current line, a backspace takes its
       last character back, « erase line » and « clear screen » do so;
     · everything else a terminal obeys without showing (cursor moves, titles,
       modes) is dropped — never printed.

   A sequence cut in two by the network is held until its end arrives.

     ansiConsole(pre, { max })  →  { write(text, className), clear() }
     renderAnsi(pre, text)      — a whole output at once
     stripAnsi(text)            — the text alone

   Loaded before app.js; the integrations reach it through Allkin.core.
   =========================================================================== */

(() => {
  // Sticky patterns, tried at an ESC. The « open » ones say a sequence has
  // started and the text ends before it closes: it waits for the next piece.
  const CSI = /\x1b\[([0-?]*)[ -/]*([@-~])/y;
  const CSI_OPEN = /\x1b\[[0-?]*[ -/]*$/y;
  const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/y;
  const OSC_OPEN = /\x1b\][^\x07\x1b]*\x1b?$/y;
  const STRING = /\x1b[PX^_][^\x1b]*\x1b\\/y;
  const STRING_OPEN = /\x1b[PX^_][^\x1b]*\x1b?$/y;
  const SHORT = /\x1b[ -/]*[0-~]/y;
  const SHORT_OPEN = /\x1b[ -/]*$/y;
  const CONTROL = /[\x00-\x08\x0a-\x1f\x7f]/g;
  /** A sequence that never closes is not waited for beyond this. */
  const MAX_HELD = 1024;
  const CUBE = [0, 95, 135, 175, 215, 255];

  const plain = () => ({ fg: null, bg: null, bold: false, dim: false, italic: false, underline: false, strike: false, inverse: false });

  /** A colour of the 256 table beyond the first 16, as CSS. */
  function indexed(n) {
    if (n >= 232) {
      const grey = 8 + (n - 232) * 10;
      return `rgb(${grey}, ${grey}, ${grey})`;
    }
    const c = n - 16;
    return `rgb(${CUBE[Math.floor(c / 36)]}, ${CUBE[Math.floor(c / 6) % 6]}, ${CUBE[c % 6]})`;
  }

  /** Whether a colour written `rgb(r, g, b)` is a deep one (perceived
   *  brightness under the middle): a light text reads on it, a deep one not. */
  function isDeep(colour) {
    const [r, g, b] = colour.match(/\d+/g).map(Number);
    return 0.299 * r + 0.587 * g + 0.114 * b < 140;
  }

  /** Reads « 38 ; 5 ; n » or « 38 ; 2 ; r ; g ; b » from `codes` at `i` (the
   *  38 or 48 itself): [colour or undefined, the index of its last code]. A
   *  colour is a number (one of the 16) or a CSS value. */
  function extended(codes, i) {
    if (codes[i + 1] === 5 && i + 2 < codes.length) {
      const n = codes[i + 2];
      if (n >= 0 && n < 16) return [n, i + 2];
      if (n >= 16 && n <= 255) return [indexed(n), i + 2];
      return [undefined, i + 2];
    }
    if (codes[i + 1] === 2 && i + 4 < codes.length) {
      const [r, g, b] = [codes[i + 2], codes[i + 3], codes[i + 4]].map((v) => Math.max(0, Math.min(255, v)));
      return [`rgb(${r}, ${g}, ${b})`, i + 4];
    }
    return [undefined, codes.length];
  }

  /** Applies the parameters of an SGR sequence to `style`. */
  function applySgr(style, params) {
    // « 38:2::r:g:b » — the colon form — leaves an empty colour space behind.
    const raw = params.includes(":") ? params.split(/[;:]/).filter((p) => p !== "") : params.split(";");
    const codes = raw.map((p) => (p === "" ? 0 : Number.parseInt(p, 10))).filter((n) => Number.isFinite(n));
    if (!codes.length) codes.push(0);
    for (let i = 0; i < codes.length; i += 1) {
      const code = codes[i];
      if (code === 0) Object.assign(style, plain());
      else if (code === 1) style.bold = true;
      else if (code === 2) style.dim = true;
      else if (code === 3) style.italic = true;
      else if (code === 4 || code === 21) style.underline = true;
      else if (code === 7) style.inverse = true;
      else if (code === 9) style.strike = true;
      else if (code === 22) style.bold = style.dim = false;
      else if (code === 23) style.italic = false;
      else if (code === 24) style.underline = false;
      else if (code === 27) style.inverse = false;
      else if (code === 29) style.strike = false;
      else if (code >= 30 && code <= 37) style.fg = code - 30;
      else if (code === 39) style.fg = null;
      else if (code >= 40 && code <= 47) style.bg = code - 40;
      else if (code === 49) style.bg = null;
      else if (code >= 90 && code <= 97) style.fg = code - 90 + 8;
      else if (code >= 100 && code <= 107) style.bg = code - 100 + 8;
      else if (code === 38 || code === 48) {
        const [colour, last] = extended(codes, i);
        if (colour !== undefined) style[code === 38 ? "fg" : "bg"] = colour;
        i = last;
      }
    }
  }

  /** The span of a run of text in `style`; `className` (the stream's own
   *  look) only where the script chose no colour itself. */
  function spanFor(style, text, className) {
    const span = document.createElement("span");
    let fg = style.fg;
    let bg = style.bg;
    if (style.inverse) {
      // The ground takes the text's colour; a default one is the stylesheet's.
      [fg, bg] = [style.bg, style.fg];
      if (bg === null) span.classList.add("ansi-inv");
    }
    if (typeof fg === "number") span.classList.add("ansi-fg", `ansi-fg-${fg}`);
    else if (fg) {
      span.classList.add("ansi-fg");
      span.style.color = fg;
    }
    if (typeof bg === "number") span.classList.add("ansi-bg", `ansi-bg-${bg}`);
    else if (bg) {
      span.classList.add("ansi-bg");
      span.style.backgroundColor = bg;
      // No colour of text chosen: the ink that reads on that ground.
      if (fg === null) span.classList.add(isDeep(bg) ? "ansi-on-deep" : "ansi-on-light");
    }
    if (style.bold) span.classList.add("ansi-bold");
    if (style.dim) span.classList.add("ansi-dim");
    if (style.italic) span.classList.add("ansi-italic");
    if (style.underline) span.classList.add("ansi-underline");
    if (style.strike) span.classList.add("ansi-strike");
    if (className && fg === null && !style.inverse) span.classList.add(className);
    span.textContent = text;
    return span;
  }

  /**
   * A console written piece by piece into `target` (a <pre>).
   *
   * `write(text, className)` adds what a process wrote; `className` marks
   * the stream (the error output's red) and is kept apart: a sequence cut in
   * two waits for its end on its own stream. The console keeps `max` nodes at
   * most — the end of a long output, which is what one looks at.
   */
  function ansiConsole(target, { max = 4000 } = {}) {
    const style = plain();
    /** The start of a sequence still open, per stream. */
    const held = new Map();
    /** The nodes of the line being written: { node, from } — `from` where the
     *  line starts in the node's text (a node may end several lines). */
    let line = [];
    /** A carriage return seen: the next thing printed redraws the line. */
    let returned = false;
    /** The text of the run being gathered, in the current style, and where
     *  its last line starts. */
    let run = "";
    let runLine = 0;
    let runClass = "";

    const flush = () => {
      if (!run) return;
      const node = spanFor(style, run, runClass);
      target.appendChild(node);
      if (runLine > 0) line = [];
      if (run.length > runLine) line.push({ node, from: runLine });
      run = "";
      runLine = 0;
    };
    const eraseLine = () => {
      run = run.slice(0, runLine);
      // A run that started on this line owns the line's earlier nodes too.
      if (runLine > 0) return;
      for (const { node, from } of line) {
        if (from === 0) node.remove();
        else node.firstChild?.deleteData(from, node.firstChild.length - from);
      }
      line = [];
    };
    const backspace = () => {
      if (run.length > runLine) {
        run = run.slice(0, -1);
        return;
      }
      if (runLine > 0) return;
      const last = line.at(-1);
      const text = last?.node.firstChild;
      if (!text || text.length <= last.from) return;
      text.deleteData(text.length - 1, 1);
      if (text.length === 0 && last.from === 0) {
        last.node.remove();
        line.pop();
      }
    };
    const print = (text) => {
      if (returned) {
        eraseLine();
        returned = false;
      }
      run += text;
    };
    const newline = () => {
      returned = false;
      run += "\n";
      runLine = run.length;
    };
    const clear = () => {
      target.replaceChildren();
      line = [];
      run = "";
      runLine = 0;
      returned = false;
    };

    /** A CSI sequence: `params` its parameters, `final` its last character. */
    const control = (params, final) => {
      if (final === "m") {
        // The style changes: what was gathered is drawn in the one before.
        flush();
        applySgr(style, params);
      } else if (final === "K") {
        // Erase in line. The cursor is at the end of the line unless a
        // carriage return brought it back: « to the end » then erases it all.
        if (params === "1" || params === "2" || returned) eraseLine();
      } else if (final === "J") {
        if (params === "2" || params === "3") clear();
      } else if (final === "G") {
        if (params === "" || params === "1") returned = true;
      }
    };

    const write = (piece, className = "") => {
      if (!piece) return;
      const key = className || "";
      let text = (held.get(key) ?? "") + piece;
      held.delete(key);
      if (className !== runClass) {
        flush();
        runClass = className;
      }
      let i = 0;
      while (i < text.length) {
        CONTROL.lastIndex = i;
        const hit = CONTROL.exec(text);
        const at = hit ? hit.index : text.length;
        if (at > i) print(text.slice(i, at));
        if (!hit) break;
        const ch = text[at];
        i = at + 1;
        if (ch === "\n") newline();
        else if (ch === "\r") returned = true;
        else if (ch === "\b") backspace();
        else if (ch === "\x1b") {
          let match;
          const take = (pattern) => {
            pattern.lastIndex = at;
            match = pattern.exec(text);
            return match !== null;
          };
          if (take(CSI)) {
            control(match[1], match[2]);
            i = at + match[0].length;
          } else if (take(OSC) || take(STRING)) {
            i = at + match[0].length;
          } else if (take(CSI_OPEN) || take(OSC_OPEN) || take(STRING_OPEN) || take(SHORT_OPEN)) {
            // Cut by the network: its end comes with the next piece — unless
            // it never closes, and then it is dropped rather than waited for.
            if (text.length - at <= MAX_HELD) held.set(key, text.slice(at));
            i = text.length;
          } else if (take(SHORT)) {
            i = at + match[0].length;
          }
        }
        // Any other control character is obeyed by a terminal, never shown.
      }
      flush();
      while (target.childNodes.length > max) target.removeChild(target.firstChild);
    };

    return { write, clear };
  }

  /** Draws a whole output into `target`, in place of what it held. */
  function renderAnsi(target, text) {
    target.replaceChildren();
    ansiConsole(target).write(String(text ?? ""));
  }

  /** The text alone: what a terminal would show, without its looks. */
  function stripAnsi(text) {
    return String(text ?? "")
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[ -/]*[0-~]/g, "")
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
  }

  window.ansiConsole = ansiConsole;
  window.renderAnsi = renderAnsi;
  window.stripAnsi = stripAnsi;
})();

/**
 * A virtual terminal screen: just enough to read what an interactive command
 * shows (see claude-login.ts).
 *
 * Claude Code draws its screens by moving the cursor and rewrites only the
 * cells that changed since the previous frame: `Requ` then a jump to column
 * 20, then `st` — the `e` was already there. Stripping the escape sequences
 * from that output loses letters and spaces, and glues the lines together (a
 * one-year token came out stuck to the words after it, and was never found).
 * Replaying the output on a grid gives back what a terminal displays.
 *
 * Handled: printable characters; \r \n \b \t; CSI cursor moves (A B C D E F G
 * H f d), erase in line and in display (K J), save and restore of the cursor
 * (ESC 7 / ESC 8, CSI s / u); scrolling past the last row. Everything else —
 * colours, modes, OSC hyperlinks, character sets, queries — is read and ignored.
 */

const CSI = /^\x1b\[([0-9;?<>=!]*)([ -/]*)([@-~])/;

/** The lines of the screen once `output` has been played, right-trimmed. */
export function renderScreen(output: string, rows = 40): string[] {
  const lines: string[][] = [];
  // First line of the visible screen: the ones above have scrolled away.
  let top = 0;
  let row = 0;
  let col = 0;
  let saved = { row: 0, col: 0 };
  const line = (r: number): string[] => (lines[r] ??= []);
  const lineFeed = () => {
    row++;
    if (row > top + rows - 1) top = row - rows + 1;
  };

  let i = 0;
  while (i < output.length) {
    const ch = output[i];
    if (ch === "\x1b") {
      const next = output[i + 1];
      if (next === "[") {
        const m = CSI.exec(output.slice(i, i + 80));
        if (!m) {
          i++;
          continue;
        }
        i += m[0].length;
        // Private sequences (modes, keyboard protocol, queries): no effect on the text.
        if (/^[?<>=!]/.test(m[1])) continue;
        const params = m[1].split(";").map((p) => (p === "" ? NaN : Number(p)));
        const n = (k = 0, fallback = 1) => (Number.isFinite(params[k]) && params[k] > 0 ? params[k] : fallback);
        const mode = Number.isFinite(params[0]) ? params[0] : 0;
        switch (m[3]) {
          case "A":
            row = Math.max(top, row - n());
            break;
          case "B":
            row += n();
            break;
          case "C":
            col += n();
            break;
          case "D":
            col = Math.max(0, col - n());
            break;
          case "E":
            row += n();
            col = 0;
            break;
          case "F":
            row = Math.max(top, row - n());
            col = 0;
            break;
          case "G":
            col = n() - 1;
            break;
          case "d":
            row = top + n() - 1;
            break;
          case "H":
          case "f":
            row = top + n(0) - 1;
            col = n(1) - 1;
            break;
          case "K": {
            const l = line(row);
            if (mode === 0) l.length = Math.min(l.length, col);
            else if (mode === 1) for (let c = 0; c <= col && c < l.length; c++) l[c] = " ";
            else l.length = 0;
            break;
          }
          case "J":
            if (mode === 0) {
              line(row).length = Math.min(line(row).length, col);
              for (let r = row + 1; r < lines.length; r++) lines[r] = [];
            } else if (mode === 1) {
              for (let r = top; r < row; r++) lines[r] = [];
              for (let c = 0; c <= col && c < line(row).length; c++) line(row)[c] = " ";
            } else {
              for (let r = top; r < lines.length; r++) lines[r] = [];
            }
            break;
          case "s":
            saved = { row, col };
            break;
          case "u":
            ({ row, col } = saved);
            break;
        }
        continue;
      }
      if (next === "]") {
        // OSC, up to BEL or ESC \ — the text of a hyperlink follows it as plain characters.
        const rest = output.slice(i);
        const end = rest.search(/\x07|\x1b\\/);
        i = end < 0 ? output.length : i + end + (rest[end] === "\x07" ? 1 : 2);
        continue;
      }
      if (next === "7") saved = { row, col };
      else if (next === "8") ({ row, col } = saved);
      // Character sets take one more character: ESC ( B.
      i += next === "(" || next === ")" || next === "*" || next === "+" ? 3 : 2;
      continue;
    }
    if (ch === "\r") col = 0;
    else if (ch === "\n") lineFeed();
    else if (ch === "\b") col = Math.max(0, col - 1);
    else if (ch === "\t") col = (Math.floor(col / 8) + 1) * 8;
    else if (ch >= " " && ch !== "\x7f") {
      const glyph = String.fromCodePoint(output.codePointAt(i)!);
      const l = line(row);
      while (l.length < col) l.push(" ");
      l[col] = glyph;
      col++;
      i += glyph.length;
      continue;
    }
    i++;
  }
  return Array.from(lines, (l) => (l ?? []).join("").replace(/\s+$/, ""));
}

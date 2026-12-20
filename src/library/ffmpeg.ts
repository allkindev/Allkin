/**
 * ffmpeg, when the machine has it (2026-12-20): the library uses it for two
 * things only — the sound of a recording too large or of a kind the
 * transcription services do not take, and a picture the model cannot look at
 * as it is (HEIC, TIFF, a photo too heavy). Allkin installs nothing: without
 * ffmpeg, those files are kept and said not read.
 *
 * A closed frame: local files only (`-protocol_whitelist file`, so a playlist
 * inside a file cannot fetch an address), no network at all where the machine
 * allows a namespace (`unshare -rn`), no shell, an empty environment, a time
 * limit.
 */
import { execFile, spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { canUnshareNetwork } from "../skill-script-tool.js";

let found: string | null | undefined;

/** The path of ffmpeg on this machine, or null. Looked for once. */
export function ffmpegPath(): string | null {
  if (found !== undefined) return found;
  found = null;
  const dirs = (process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin").split(delimiter).concat(["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"]);
  for (const dir of dirs) {
    const candidate = join(dir, "ffmpeg");
    try {
      accessSync(candidate, constants.X_OK);
      found = candidate;
      break;
    } catch {
      // Not here.
    }
  }
  return found;
}

/** Runs ffmpeg on one file into another; resolves once the output is written, rejects with why. */
export function runFfmpeg(input: string, output: string, options: string[], timeoutMs: number): Promise<void> {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) return Promise.reject(new Error("ffmpeg is not installed on this machine."));
  const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file", "-i", input, ...options, "-y", output];
  const [command, argv] = canUnshareNetwork() ? ["unshare", ["-rn", "--", ffmpeg, ...args]] : [ffmpeg, args];
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { stdio: ["ignore", "ignore", "pipe"], env: { PATH: "/usr/bin:/bin" } });
    let errors = "";
    child.stderr.on("data", (chunk: Buffer) => {
      if (errors.length < 2000) errors += chunk.toString("utf-8");
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(signal ? `ffmpeg stopped after ${Math.round(timeoutMs / 1000)} s` : `ffmpeg failed: ${errors.trim().split("\n").slice(-2).join(" ") || `code ${code}`}`));
    });
  });
}

/** The tiles of a HEIF picture (a photo of an iPhone): ffmpeg reads each tile as a picture of its own. */
export interface TileGrid {
  width: number;
  height: number;
  tiles: { stream: number; x: number; y: number }[];
}

/** The grid of a tiled HEIF picture, read by ffprobe beside ffmpeg; null for a picture of one piece. */
export function probeTileGrid(input: string): Promise<TileGrid | null> {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) return Promise.resolve(null);
  const ffprobe = join(dirname(ffmpeg), "ffprobe");
  const args = ["-v", "error", "-protocol_whitelist", "file", "-show_stream_groups", "-of", "json", input];
  const [command, argv] = canUnshareNetwork() ? ["unshare", ["-rn", "--", ffprobe, ...args]] : [ffprobe, args];
  return new Promise((resolve) => {
    execFile(command, argv, { timeout: 30_000, maxBuffer: 4 * 1024 * 1024, env: { PATH: "/usr/bin:/bin" } }, (error, stdout) => {
      if (error) return resolve(null);
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const group = (JSON.parse(stdout).stream_groups ?? []).find((g: any) => g.type === "Tile Grid");
        const grid = group?.components?.[0];
        if (!grid || !Array.isArray(grid.subcomponents) || !Array.isArray(group.streams)) return resolve(null);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const tiles = grid.subcomponents.map((t: any) => ({ stream: Number(group.streams[t.stream_index]?.index), x: Number(t.tile_horizontal_offset), y: Number(t.tile_vertical_offset) }));
        if (!tiles.length || tiles.length > 1024 || tiles.some((t: { stream: number }) => !Number.isInteger(t.stream))) return resolve(null);
        resolve({ width: Number(grid.width), height: Number(grid.height), tiles });
      } catch {
        resolve(null);
      }
    });
  });
}

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveCommand } from "../agents/locate.js";

/** Turns a short line into Ogg Opus audio, the format Discord voice plays without re-encoding. */
export type Speak = (text: string) => Promise<Buffer>;

/**
 * Speech with what this machine already has: macOS's `say`, or `espeak-ng` elsewhere, encoded
 * by `ffmpeg`. Nothing is sent to a speech service. Says what's missing when it can't speak.
 */
export function findSpeech(): { speak: Speak } | { missing: string } {
  const ffmpeg = resolveCommand(undefined, "ffmpeg");
  const say = process.platform === "darwin" ? resolveCommand(undefined, "say") : undefined;
  const espeak = say ? undefined : resolveCommand(undefined, "espeak-ng");
  if (!say && !espeak)
    return { missing: process.platform === "darwin" ? "macOS's `say` command" : "`espeak-ng` (on Debian or Ubuntu: `sudo apt install espeak-ng`)" };
  if (!ffmpeg) return { missing: `\`ffmpeg\` (${process.platform === "darwin" ? "`brew install ffmpeg`" : "`sudo apt install ffmpeg`"})` };
  return {
    speak: async (text) => {
      const dir = mkdtempSync(join(tmpdir(), "agentdock-voice-"));
      try {
        // The line goes in on stdin, so nothing in it can be read as an option.
        const audio = join(dir, say ? "line.aiff" : "line.wav");
        if (say) await run(say, ["-o", audio, "-f", "-"], text);
        else await run(espeak!, ["--stdin", "-w", audio], text);
        return await run(ffmpeg, ["-loglevel", "error", "-i", audio, "-c:a", "libopus", "-b:a", "64k", "-ar", "48000", "-ac", "2", "-f", "ogg", "pipe:1"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

function run(command: string, args: string[], input?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let errors = "";
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${command} failed: ${errors.trim() || `exit code ${code}`}`))));
    child.stdin.end(input ?? "");
  });
}

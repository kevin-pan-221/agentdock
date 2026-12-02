import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveCommand } from "../agents/locate.js";

/** Turns a short line into the raw audio Discord voice takes: 48 kHz, 16-bit, stereo. AgentDock encodes it from there. */
export type Speak = (text: string) => Promise<Buffer>;

const RATE = 48_000;

/**
 * Speech with what the machine already has, nothing online: macOS's `say`, or `espeak-ng`
 * elsewhere. Says what's missing when it can't speak.
 */
export function findSpeech(): { speak: Speak } | { missing: string } {
  if (process.platform === "darwin") {
    const say = resolveCommand(undefined, "say");
    if (!say) return { missing: "macOS's `say` command" };
    return {
      speak: async (text) => {
        const dir = mkdtempSync(join(tmpdir(), "agentdock-voice-"));
        try {
          const file = join(dir, "line.wav");
          // The line goes in on stdin, so nothing in it can be read as an option.
          await run(say, ["--file-format=WAVE", `--data-format=LEI16@${RATE}`, "-o", file, "-f", "-"], text);
          return toDiscordAudio(readFileSync(file));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    };
  }
  const espeak = resolveCommand(undefined, "espeak-ng");
  if (!espeak) return { missing: "`espeak-ng` (on Debian or Ubuntu: `sudo apt install espeak-ng`)" };
  return { speak: async (text) => toDiscordAudio(await run(espeak, ["--stdin", "--stdout"], text)) };
}

/**
 * A 16-bit PCM WAV file as Discord's raw audio: mixed to mono, resampled to 48 kHz (linearly,
 * plenty for speech), then copied to both channels.
 */
export function toDiscordAudio(wav: Buffer): Buffer {
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") throw new Error("Speech didn't come out as a WAV file.");
  let channels = 0;
  let rate = 0;
  let samples: Int16Array | undefined;
  for (let at = 12; at + 8 <= wav.length; ) {
    const id = wav.toString("ascii", at, at + 4);
    // Streamed WAV (espeak-ng's --stdout) can't know its length up front, so a chunk runs to the end at most.
    const size = Math.min(wav.readUInt32LE(at + 4), wav.length - at - 8);
    const body = at + 8;
    if (id === "fmt ") {
      if (wav.readUInt16LE(body) !== 1 || wav.readUInt16LE(body + 14) !== 16) throw new Error("Speech came out in a format other than 16-bit PCM.");
      channels = wav.readUInt16LE(body + 2);
      rate = wav.readUInt32LE(body + 4);
    } else if (id === "data") {
      const frames = Math.floor(size / 2);
      samples = new Int16Array(frames);
      for (let i = 0; i < frames; i++) samples[i] = wav.readInt16LE(body + i * 2);
    }
    at = body + size + (size % 2);
  }
  if (!samples || !channels || !rate) throw new Error("Speech came out as an incomplete WAV file.");
  const mono = new Float64Array(Math.floor(samples.length / channels));
  for (let i = 0; i < mono.length; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += samples[i * channels + c]!;
    mono[i] = sum / channels;
  }
  const length = Math.floor((mono.length * RATE) / rate);
  const out = Buffer.alloc(length * 4);
  for (let i = 0; i < length; i++) {
    const position = (i * rate) / RATE;
    const before = Math.floor(position);
    const after = Math.min(before + 1, mono.length - 1);
    const value = Math.round(mono[before]! + (mono[after]! - mono[before]!) * (position - before));
    out.writeInt16LE(value, i * 4);
    out.writeInt16LE(value, i * 4 + 2);
  }
  return out;
}

function run(command: string, args: string[], input: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let errors = "";
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${command} failed: ${errors.trim() || `exit code ${code}`}`))));
    child.stdin.end(input);
  });
}

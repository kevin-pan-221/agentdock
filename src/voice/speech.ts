import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveCommand } from "../agents/locate.js";
import { Piper } from "./piper.js";

/**
 * Turns a short line into the raw audio Discord voice takes: 48 kHz, 16-bit, stereo. AgentDock
 * encodes it from there. `voice` picks one of the machine's voices, so speakers sound apart.
 */
export type Speak = (text: string, voice?: number, accent?: string) => Promise<Buffer>;

const RATE = 48_000;

/** How long raw Discord audio plays for. */
export function audioMs(audio: Buffer): number {
  return (audio.length / (RATE * 4)) * 1000;
}

/** Plain English voices that ship with macOS, in the order speakers get them; the rest of `say`'s list is novelty voices. */
const MAC_VOICES = ["Samantha", "Daniel", "Karen", "Moira", "Rishi", "Tessa", "Fred"];
const ESPEAK_VOICES = ["en-us", "en-gb+m3", "en-us+f3", "en-gb+f4"];

/** `say`'s list of voices, read once. */
let macVoices: Promise<string> | undefined;

export type Speech = { speak: Speak; close?: () => void } | { missing: string };

/**
 * Speech in each line's own language: Piper when `agentdock install piper` has set it up in
 * `home`, else (or for a line Piper can't say) the machine's own voices. Says what's missing when
 * it can't speak at all.
 */
export function findSpeech(home?: string): Speech {
  const system = systemSpeech();
  const piper = home && Piper.installed(home) ? new Piper(home) : undefined;
  if (!piper) return "missing" in system ? system : { speak: async (text, voice, accent) => system.speak(text, voice, accent ?? (await detectLanguage(text))) };
  return {
    speak: async (text, voice, accent) => {
      const written = await detectLanguage(text);
      const language = accent ?? written;
      // Piper's voices only pronounce their own language, so text in another one (an accent, like
      // English in a Chinese voice) goes to the Mac's voices, which read anything.
      if (accent && accent.split("-")[0] !== written && !("missing" in system)) return system.speak(text, voice, language);
      try {
        return await piper.speak(text, language, voice);
      } catch (error) {
        if ("missing" in system) throw error;
        console.warn(`[voice] Piper: ${error instanceof Error ? error.message : String(error)}. Using the system voice for this line.`);
        return system.speak(text, voice, language);
      }
    },
    close: () => piper.close(),
  };
}

/** Scripts that name their language on their own; kana first, since Japanese also uses Han. */
const SCRIPTS: [RegExp, string][] = [
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/gu, "ja"],
  [/\p{Script=Hangul}/gu, "ko"],
  [/\p{Script=Han}/gu, "zh"],
  [/\p{Script=Cyrillic}/gu, "ru"],
  [/\p{Script=Arabic}/gu, "ar"],
  [/\p{Script=Hebrew}/gu, "he"],
  [/\p{Script=Greek}/gu, "el"],
  [/\p{Script=Thai}/gu, "th"],
  [/\p{Script=Devanagari}/gu, "hi"],
  [/\p{Script=Georgian}/gu, "ka"],
];

/** The language a line's script gives away, when it's mostly in one other than Latin. */
export function scriptLanguage(text: string): string | undefined {
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  for (const [pattern, language] of SCRIPTS) {
    const count = text.match(pattern)?.length ?? 0;
    // One CJK character says as much as a few Latin letters.
    if (count && count * 3 >= latin) return language;
  }
  return undefined;
}

/**
 * A line's language as a code like "en", "es" or "zh". The speaker's name in front ("Codex: …")
 * is left out, since it would make a short line read as English. Latin-script languages are told
 * apart by macOS's own language recognizer; elsewhere they're read as English.
 */
export async function detectLanguage(line: string): Promise<string> {
  const text = line.replace(/^[^:\n]{1,40}:\s/, "");
  const byScript = scriptLanguage(text);
  if (byScript || process.platform !== "darwin") return byScript ?? "en";
  const script = "ObjC.import('NaturalLanguage'); function run(argv) { return ObjC.unwrap($.NLLanguageRecognizer.dominantLanguageForString(argv[0])) || ''; }";
  const found = await run("osascript", ["-l", "JavaScript", "-e", script, text], "").then(
    (out) => out.toString().trim(),
    () => "",
  );
  return /^[a-z]{2,3}/.exec(found)?.[0] ?? "en";
}

/** Voices `say` has for fun, not for talking. */
const NOVELTY = new Set(["Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Good News", "Jester", "Organ", "Superstar", "Trinoids", "Whisper", "Wobble", "Zarvox"]);

/**
 * The voices `say` has for a language tag like "ja" or "en-GB", most natural first: for plain
 * English the voices in `MAC_VOICES`; for others the language's own (like Kyoko for Japanese),
 * then the newer family voices such as "Flo (Japanese (Japan))". A region keeps to its voices
 * when the Mac has any.
 */
export function macVoicesFor(listed: string, language: string): string[] {
  const [family, region] = language.split("-");
  if (language === "en") return MAC_VOICES.filter((name) => new RegExp(String.raw`^${name}\s`, "m").test(listed));
  const voices = [...listed.matchAll(/^(.+?)\s+([a-z]{2,3})_([A-Z0-9]+)\s+#/gm)].filter((match) => match[2] === family && !NOVELTY.has(match[1]!));
  const local = voices.filter((match) => match[3] === region);
  return (local.length ? local : voices).map((match) => match[1]!).sort((a, b) => rank(a) - rank(b));
}

/** A language's own voices first, then the family ones ("Flo (…)"), with Grandma and Grandpa last. */
function rank(name: string): number {
  return name.startsWith("Grand") ? 2 : name.includes("(") ? 1 : 0;
}

/** macOS's `say` in the line's language, or `espeak-ng` elsewhere (English voices only); nothing to install. */
function systemSpeech(): { speak: (text: string, voice: number | undefined, language: string) => Promise<Buffer> } | { missing: string } {
  if (process.platform === "darwin") {
    const say = resolveCommand(undefined, "say");
    if (!say) return { missing: "macOS's `say` command" };
    return {
      speak: async (text, voice, language) => {
        const dir = mkdtempSync(join(tmpdir(), "agentdock-voice-"));
        try {
          const file = join(dir, "line.wav");
          macVoices ??= run(say, ["-v", "?"], "").then(
            (listed) => listed.toString(),
            () => "",
          );
          const voices = macVoicesFor(await macVoices, language);
          // Without one for the language, `say` picks the system's own voice.
          const chosen = !voices.length || (voice === undefined && language === "en") ? [] : ["-v", voices[(voice ?? 0) % voices.length]!];
          // The line goes in on stdin, so nothing in it can be read as an option.
          await run(say, [...chosen, "--file-format=WAVE", `--data-format=LEI16@${RATE}`, "-o", file, "-f", "-"], text);
          return toDiscordAudio(readFileSync(file));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    };
  }
  const espeak = resolveCommand(undefined, "espeak-ng");
  if (!espeak) return { missing: "`espeak-ng` (on Debian or Ubuntu: `sudo apt install espeak-ng`)" };
  return {
    speak: async (text, voice) =>
      toDiscordAudio(await run(espeak, [...(voice === undefined ? [] : ["-v", ESPEAK_VOICES[voice % ESPEAK_VOICES.length]!]), "--stdin", "--stdout"], text)),
  };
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
    // A program that ignores its input (osascript, `say -v ?`) may close the pipe first; the exit code decides.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

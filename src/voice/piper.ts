import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { resolveCommand } from "../agents/locate.js";
import { toDiscordAudio } from "./speech.js";

/**
 * Piper: natural-sounding neural voices in about 50 languages, run on this machine's CPU. AgentDock
 * keeps its own Python environment for it, runs Piper's local web server while the bot runs (so
 * each voice loads once rather than per line), and downloads a language's voice the first time
 * something is said in it.
 */
export const DEFAULT_VOICE = "en_US-lessac-medium";
/** The http extra is Piper's web server; 1.x is the version its API was checked against. */
const PACKAGE = "piper-tts[http]>=1.9,<2";
/** The region a language is spoken in when Piper has voices for several. */
const PREFERRED: Record<string, string> = { en: "en_US", zh: "zh_CN", pt: "pt_BR", es: "es_ES", fr: "fr_FR", de: "de_DE", ar: "ar_JO", nl: "nl_NL" };
/** A language's first voice, where it isn't simply the first by name: the others need extra packages. */
const USUAL: Record<string, string> = { en: DEFAULT_VOICE, zh: "zh_CN-huayan-medium" };
/** Medium voices sound nearly as good as high ones at half the size; low ones sound rough. */
const QUALITY = ["medium", "high"];
const START_TIMEOUT_MS = 60_000;

const folder = (home: string) => join(home, "piper");
const pythonIn = (home: string) => join(folder(home), "venv", "bin", "python");
const voicesIn = (home: string) => join(folder(home), "voices");

export interface CatalogVoice {
  key: string;
  quality: string;
  language: { family: string; code: string };
}

/**
 * The voice for a language tag like "es" or "en-GB", varied by `index` so different speakers
 * sound apart, leaving out voices that have failed here. A tag's region is kept to, since it was
 * asked for as an accent. Undefined when Piper has none for it.
 */
export function pickVoice(catalog: Record<string, CatalogVoice>, language: string, index = 0, broken: ReadonlySet<string> = new Set()): string | undefined {
  const [tagged = "", asked] = language.split("-");
  const family = tagged === "nb" ? "no" : tagged;
  const region = asked ? `${family}_${asked}` : PREFERRED[family];
  const usual = asked ? undefined : USUAL[family];
  const voices = Object.values(catalog)
    .filter((voice) => voice.language.family === family && QUALITY.includes(voice.quality) && !broken.has(voice.key))
    .filter((voice) => !asked || voice.language.code === region)
    .sort(
      (a, b) =>
        Number(b.key === usual) - Number(a.key === usual) ||
        Number(b.language.code === region) - Number(a.language.code === region) ||
        QUALITY.indexOf(a.quality) - QUALITY.indexOf(b.quality) ||
        a.key.localeCompare(b.key),
    );
  return voices.length ? voices[index % voices.length]!.key : undefined;
}

/** Sets up Piper for AgentDock: a Python environment of its own, Piper in it, and the English voice. */
export async function installPiper(home: string, report: (message: string) => void): Promise<void> {
  const python3 = resolveCommand(undefined, "python3");
  if (!python3) throw new Error("Piper needs Python 3. Install it (on macOS: `brew install python`; on Debian or Ubuntu: `sudo apt install python3-venv`), then run this again.");
  const run = (command: string, args: string[]) => promisify(execFile)(command, args, { timeout: 15 * 60_000, maxBuffer: 16 * 1024 * 1024 });
  mkdirSync(voicesIn(home), { recursive: true });
  report("Making a Python environment for Piper…");
  if (!existsSync(pythonIn(home))) await run(python3, ["-m", "venv", join(folder(home), "venv")]);
  report("Installing Piper…");
  await run(pythonIn(home), ["-m", "pip", "install", "--quiet", "--upgrade", PACKAGE]);
  report("Downloading the English voice (about 60 MB); other languages download the first time they're spoken…");
  await run(pythonIn(home), ["-m", "piper_tts.download_voices", DEFAULT_VOICE, "--data-dir", voicesIn(home)]);
}

export class Piper {
  private server: Promise<string> | undefined;
  private child: ChildProcess | undefined;
  private catalog: Promise<Record<string, CatalogVoice>> | undefined;
  private readonly downloads = new Map<string, Promise<void>>();
  /** Voices that failed to speak, such as Japanese without Piper's extra Japanese package. */
  private readonly broken = new Set<string>();

  constructor(private readonly home: string) {}

  /** Whether `installPiper` has run here. */
  static installed(home: string): boolean {
    return existsSync(pythonIn(home)) && existsSync(join(voicesIn(home), `${DEFAULT_VOICE}.onnx`));
  }

  /** A line in `language` (like "en" or "zh"), in the `index`th of that language's voices. */
  async speak(text: string, language: string, index = 0): Promise<Buffer> {
    const base = await this.start();
    const voice = pickVoice(await this.voices(base), language, index, this.broken);
    if (!voice) throw new Error(`Piper has no voice for "${language}"`);
    await this.download(base, voice);
    const response = await fetch(`${base}/synthesize`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, voice }) });
    if (!response.ok) {
      // A voice that can't speak fails at once, every time; its language falls to the next voice or the system's.
      if (response.status === 500) this.broken.add(voice);
      throw new Error(`${voice} couldn't say it (HTTP ${response.status})`);
    }
    return toDiscordAudio(Buffer.from(await response.arrayBuffer()));
  }

  close() {
    this.child?.kill();
  }

  /** Piper's list of every voice it offers, read once (it comes from Hugging Face). */
  private voices(base: string): Promise<Record<string, CatalogVoice>> {
    this.catalog ??= fetch(`${base}/all-voices`).then((response) => {
      if (!response.ok) throw new Error(`Piper couldn't list its voices (HTTP ${response.status})`);
      return response.json() as Promise<Record<string, CatalogVoice>>;
    });
    this.catalog.catch(() => (this.catalog = undefined));
    return this.catalog;
  }

  /** Piper falls back to English for a voice it doesn't have, so each is fetched before its first line. */
  private download(base: string, voice: string): Promise<void> {
    if (voice === DEFAULT_VOICE || existsSync(join(voicesIn(this.home), `${voice}.onnx`))) return Promise.resolve();
    let pending = this.downloads.get(voice);
    if (!pending) {
      pending = fetch(`${base}/download`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ voice }) }).then((response) => {
        if (!response.ok) throw new Error(`Piper couldn't download ${voice} (HTTP ${response.status})`);
      });
      this.downloads.set(voice, pending);
      pending.catch(() => this.downloads.delete(voice));
    }
    return pending;
  }

  /** Piper's web server on a free local port, started on the first line and kept while the bot runs. */
  private start(): Promise<string> {
    this.server ??= (async () => {
      const port = await freePort();
      const voices = voicesIn(this.home);
      const child = spawn(pythonIn(this.home), ["-m", "piper_tts.http_server", "-m", DEFAULT_VOICE, "--data-dir", voices, "--extra-models-dir", voices, "--host", "127.0.0.1", "--port", String(port)], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      this.child = child;
      const stop = () => child.kill();
      process.once("exit", stop);
      let errors = "";
      child.stderr?.on("data", (chunk: Buffer) => (errors = `${errors}${chunk.toString()}`.slice(-2000)));
      let exited = false;
      child.on("exit", () => {
        exited = true;
        process.off("exit", stop);
        if (this.child === child) {
          this.child = undefined;
          this.server = undefined;
        }
      });
      const base = `http://127.0.0.1:${port}`;
      for (const deadline = Date.now() + START_TIMEOUT_MS; Date.now() < deadline; ) {
        if (exited) throw new Error(`Piper didn't start: ${errors.trim().split("\n").at(-1) ?? "it exited"}`);
        if (await fetch(`${base}/health`).then((response) => response.ok, () => false)) return base;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      child.kill();
      throw new Error("Piper took over a minute to start");
    })();
    this.server.catch(() => (this.server = undefined));
    return this.server;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no free port"))));
    });
  });
}

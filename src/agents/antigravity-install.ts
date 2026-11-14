import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ANTIGRAVITY_HOME, type AntigravityRuntime } from "./antigravity.js";

interface Release {
  url: string;
  sha256: string;
}

/** Google's Antigravity ACP runtime 1.3.0, pinned by hash. */
const RELEASES: Record<string, Release> = {
  "darwin-arm64": {
    url: "https://dl.google.com/agy-extensions/releases/macos/agy-acp-server-1.3.0-darwin-arm64.zip",
    sha256: "7cd97045f7b4fe81175a107cdf16f9c51484e3c78a5162cae415338bb6aa5b88",
  },
  "darwin-x64": {
    url: "https://dl.google.com/agy-extensions/releases/macos/agy-acp-server-1.3.0-darwin-x86_64.zip",
    sha256: "bb23956b89984bf5d354af2c3725e6c57f0cc1b7228e77a0e91c9c2bc1d47646",
  },
  "linux-x64": {
    url: "https://dl.google.com/agy-extensions/releases/linux/agy-acp-server-1.3.0-linux-x86_64.zip",
    sha256: "9fb60956af0a9d76220a4db91ca9ac88e2a2372ad68f985ab5fceace6b825b96",
  },
  "linux-arm64": {
    url: "https://dl.google.com/agy-extensions/releases/linux/agy-acp-server-1.3.0-linux-arm64.zip",
    sha256: "500b0bc0fb858e88f4df404d4cedf80bf9298c178291e39e383d6c50b111cbdf",
  },
};

/** Downloads, verifies and unpacks the runtime into AgentDock's profile. */
export async function installAntigravity(onProgress: (message: string) => void, home = ANTIGRAVITY_HOME): Promise<AntigravityRuntime> {
  const release = RELEASES[`${process.platform}-${process.arch}`];
  if (!release) throw new Error(`Google doesn't publish an Antigravity runtime for ${process.platform}-${process.arch} that AgentDock supports.`);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const archive = join(home, "runtime.zip");
  const unpacked = join(home, "runtime.new");
  const target = join(home, "runtime");
  rmSync(unpacked, { recursive: true, force: true });
  try {
    onProgress(`Downloading ${release.url}…`);
    const response = await fetch(release.url);
    if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}).`);
    const hash = createHash("sha256");
    const body = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>);
    body.on("data", (chunk: Buffer) => hash.update(chunk));
    await pipeline(body, createWriteStream(archive, { mode: 0o600 }));
    if (hash.digest("hex") !== release.sha256) throw new Error("The download didn't match Google's published file. Try again later.");

    onProgress("Unpacking…");
    const unzip = spawnSync("unzip", ["-q", "-o", archive, "-d", unpacked], { stdio: "inherit" });
    if (unzip.status !== 0) throw new Error("Couldn't unpack the runtime; is `unzip` installed?");
    const folder = findRuntimeFolder(unpacked);
    if (!folder) throw new Error("The download didn't contain the Antigravity runtime.");
    for (const name of ["agy_acp_server.par", "localharness_external"]) chmodSync(join(folder, name), 0o755);
    rmSync(target, { recursive: true, force: true });
    renameSync(folder, target);
    return { executable: join(target, "agy_acp_server.par"), harness: join(target, "localharness_external") };
  } finally {
    rmSync(archive, { force: true });
    rmSync(unpacked, { recursive: true, force: true });
  }
}

/** The zip may hold the binaries at its root or one folder down. */
function findRuntimeFolder(root: string): string | undefined {
  if (existsSync(join(root, "agy_acp_server.par"))) return root;
  for (const entry of readdirSync(root)) {
    const folder = join(root, entry);
    if (statSync(folder).isDirectory() && existsSync(join(folder, "agy_acp_server.par"))) return folder;
  }
  return undefined;
}

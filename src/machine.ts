import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { cpus, homedir, release, totalmem } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { findCommand } from "./agents/locate.js";

/** Command line tools worth knowing about before work is split. */
const COMMANDS: [command: string, name: string][] = [
  ["ffmpeg", "ffmpeg"],
  ["git-lfs", "Git LFS"],
  ["docker", "Docker"],
  ["adb", "Android SDK"],
];
/** A version as these apps write theirs: "6000.7.1f1", "5.3.1", "26.3". */
const VERSION = /\d+\.\d+(?:\.\d+)?(?:[abfp]\d+)?/;

const run = async (command: string, args: string[]): Promise<string> =>
  promisify(execFile)(command, args, { timeout: 5_000, windowsHide: true }).then(
    ({ stdout }) => stdout.trim(),
    () => "",
  );

const inside = (folder: string): string[] => {
  try {
    return readdirSync(folder).map((name) => join(folder, name));
  } catch {
    return [];
  }
};

/**
 * What this machine can do, in a line, for whoever splits work between machines: its chip, memory
 * and system, then the apps and tools found on it. No names or paths: other people read it.
 */
export async function describeMachine(home = homedir()): Promise<string> {
  const [system, graphics, apps] = await Promise.all([systemName(), graphicsCard(), appsHere(home)]);
  const memory = `${Math.round(totalmem() / 1024 ** 3)} GB memory`;
  const tools = COMMANDS.filter(([command]) => findCommand(command, home)).map(([, name]) => name);
  return `${[cpus()[0]?.model.trim(), graphics, memory, system].filter(Boolean).join(", ")}; has ${[...apps, ...tools].join(", ") || "none of the usual apps"}`;
}

async function systemName(): Promise<string> {
  if (process.platform === "darwin") return `macOS ${await run("sw_vers", ["-productVersion"])}`.trim();
  return `${process.platform === "win32" ? "Windows" : "Linux"} ${release()}`;
}

/** The graphics card, where it isn't part of the chip. */
async function graphicsCard(): Promise<string | undefined> {
  if (process.platform === "darwin") {
    if (process.arch === "arm64") return undefined;
    const names = [...(await run("system_profiler", ["SPDisplaysDataType"])).matchAll(/Chipset Model: (.+)/g)].map((match) => match[1]!);
    return names.at(-1);
  }
  const listed =
    process.platform === "win32"
      ? await run("powershell", ["-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController).Name"])
      : await run("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"]);
  return listed.split(/\r?\n/).filter(Boolean).join(" and ") || undefined;
}

/** Apps for games, 3D and phones, each with the versions installed. */
async function appsHere(home: string): Promise<string[]> {
  const found: [name: string, file: string][] = [];
  if (process.platform === "darwin") {
    const folders = [
      "/Applications",
      join(home, "Applications"),
      // Unity puts each version in a folder of its own, and which one depends on how it was installed.
      ...inside("/Applications/Unity"),
      ...inside("/Applications/Unity/Hub/Editor"),
      ...inside(join(home, "Library/Application Support/Steam/steamapps/common")),
      ...inside("/Users/Shared/Epic Games").map((folder) => join(folder, "Engine/Binaries/Mac")),
    ];
    for (const [app, name] of [["Unity"], ["Blender"], ["UnrealEditor", "Unreal Engine"], ["Godot"], ["Xcode"], ["Android Studio"]] as [string, string?][])
      for (const folder of folders) found.push([name ?? app, join(folder, `${app}.app`)]);
  } else if (process.platform === "win32") {
    const programs = process.env.ProgramFiles ?? "C:\\Program Files";
    for (const folder of inside(join(programs, "Unity/Hub/Editor"))) found.push(["Unity", join(folder, "Editor/Unity.exe")]);
    for (const folder of inside(join(programs, "Blender Foundation"))) found.push(["Blender", join(folder, "blender.exe")]);
    for (const folder of inside(join(programs, "Epic Games"))) found.push(["Unreal Engine", join(folder, "Engine/Binaries/Win64/UnrealEditor.exe")]);
    found.push(["Blender", join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Steam/steamapps/common/Blender/blender.exe")]);
    found.push(["Android Studio", join(programs, "Android/Android Studio/bin/studio64.exe")]);
  } else {
    for (const folder of inside(join(home, "Unity/Hub/Editor"))) found.push(["Unity", join(folder, "Editor/Unity")]);
    for (const [command, name] of [["blender", "Blender"], ["godot", "Godot"]] as const) found.push([name, findCommand(command, home) ?? ""]);
  }
  const versions = new Map<string, Set<string>>();
  await Promise.all(
    found
      .filter(([, file]) => file && existsSync(file))
      .map(async ([name, file]) => {
        const known = versions.get(name) ?? versions.set(name, new Set()).get(name)!;
        // The folder's name when it has the version, as Unity's own file words it differently.
        const version = VERSION.exec(file) ?? (file.endsWith(".app") && VERSION.exec(await run("plutil", ["-extract", "CFBundleShortVersionString", "raw", join(file, "Contents/Info.plist")])));
        if (version) known.add(version[0]);
      }),
  );
  return [...versions].map(([name, known]) => [name, [...known].sort().join(" and ")].filter(Boolean).join(" "));
}

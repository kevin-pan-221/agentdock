import { spawn, type ChildProcess } from "node:child_process";

/**
 * Keeps a Mac from sleeping while agents work, so a run left going overnight isn't cut off.
 * `caffeinate` watches this process, so it never outlives the bot.
 * shortcut: macOS only, and a closed lid on battery still sleeps; add other systems if asked.
 */
export class KeepAwake {
  private child?: ChildProcess;

  constructor(
    private readonly start: () => ChildProcess = () => spawn("caffeinate", ["-is", "-w", String(process.pid)], { stdio: "ignore" }),
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  set(on: boolean): void {
    if (this.platform !== "darwin") return;
    if (on && !this.child) {
      const child = this.start();
      this.child = child;
      child.on("error", () => {});
      child.on("exit", () => {
        if (this.child === child) this.child = undefined;
      });
    } else if (!on && this.child) {
      this.child.kill();
      this.child = undefined;
    }
  }
}

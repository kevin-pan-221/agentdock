import { ActivityType, type PresenceData } from "discord.js";
import type { Provider, Usage } from "../agents/types.js";
import { routingLog } from "./routingLog.js";

const NAMES: Record<Provider, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };

/** Percentages used, matching the detailed /agents Usage panel. */
export function usageStatus(provider: Provider, usage: Usage | undefined): string {
  const percent = (label: string) => {
    const value = usage?.windows.find((window) => window.label.toLowerCase() === label)?.usedPercent;
    return value == null || !Number.isFinite(value) ? "n/a" : `${Math.round(Math.max(0, Math.min(100, value)))}%`;
  };
  return `${NAMES[provider]} 5h ${percent("5-hour")} · week ${percent("weekly")}`;
}

/** Independent reads keep one slow CLI from hiding the other agents' usage. */
export class UsageStatus {
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;
  private readonly pending = new Set<Provider>();
  private readonly summaries = new Map<Provider, string>();

  constructor(
    private readonly providers: () => Provider[],
    private readonly read: (provider: Provider) => Promise<Usage | undefined>,
    private readonly publish: (presence: PresenceData) => void,
  ) {}

  start(): void {
    this.refresh();
    this.timer = setInterval(() => this.refresh(), 5 * 60_000);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
  }

  private show(): void {
    if (this.stopped) return;
    const state = this.providers().map((provider) => this.summaries.get(provider) ?? `${NAMES[provider]} checking usage`).join(" | ");
    this.publish({ activities: state ? [{ name: "Usage", type: ActivityType.Custom, state: state.slice(0, 128) }] : [] });
  }

  private refresh(): void {
    if (this.stopped) return;
    for (const provider of this.providers()) {
      if (this.pending.has(provider)) continue;
      this.pending.add(provider);
      this.summaries.delete(provider);
      void Promise.resolve().then(() => this.read(provider)).then((usage) => {
        this.summaries.set(provider, usageStatus(provider, usage));
      }, (error: unknown) => {
        this.summaries.set(provider, usageStatus(provider, undefined));
        routingLog("usage.failed", { provider, error: error instanceof Error ? error.message : String(error) });
      }).finally(() => {
        this.pending.delete(provider);
        this.show();
      });
    }
    this.show();
  }
}

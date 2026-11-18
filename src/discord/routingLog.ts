import { maskSecrets } from "../secrets.js";

/** One searchable line per routing decision. Never pass message bodies or credentials here. */
export function routingLog(event: string, details: Record<string, unknown> = {}): void {
  console.log(maskSecrets(JSON.stringify({ ...details, time: new Date().toISOString(), event })));
}

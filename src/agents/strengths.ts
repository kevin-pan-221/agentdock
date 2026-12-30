import type { Provider } from "./types.js";

export const STRENGTHS_MAX = 100;

/**
 * What an agent does well or badly until its owner says otherwise, for the lead that splits the
 * work. Only what showed in real threads; the rest is for owners to say.
 */
export function usualStrengths(provider: Provider, model = ""): string | undefined {
  if (/astra/i.test(model)) return "good at 3D, modeling and visuals";
  if (provider === "antigravity") return "good at concept images, weaker at 3D, may not see screenshots";
  return undefined;
}

/** An owner's words as one line that names nobody: other people's bots read it in a list. */
export function cleanStrengths(text: string): string {
  return text.replace(/[@<>`*\s]+/g, " ").trim().slice(0, STRENGTHS_MAX).trim();
}

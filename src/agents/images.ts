import type { ToolImage } from "./types.js";

/**
 * Whether a tool's pictures show what the agent sees in a browser: Playwright, Chrome DevTools,
 * Claude in Chrome and the like. Other tools' images (an image file the agent read, say) stay out
 * of the thread.
 */
export function isBrowserTool(name: string): boolean {
  return /browser|screenshot|playwright|puppeteer|chrome/i.test(name);
}

/** The images in an MCP tool's result, whose content blocks look like `{ type: "image", data, mimeType }`. */
export function mcpImages(result: unknown): ToolImage[] {
  const content = (result as { content?: unknown } | null | undefined)?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block: { type?: unknown; data?: unknown; mimeType?: unknown } | null) =>
    block?.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string"
      ? [{ data: Buffer.from(block.data, "base64"), mediaType: block.mimeType }]
      : [],
  );
}

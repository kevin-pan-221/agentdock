import { z } from "zod";
import { CEILINGS, PROVIDERS } from "./agents/types.js";

/**
 * Messages between AgentDock and a connector running on someone's machine. The connector only
 * ever sends project names, never paths, and AgentDock only ever names a project from the list
 * the connector sent; the connector checks the name again before running anything.
 */
export const PROTOCOL_VERSION = 1;

const provider = z.enum(PROVIDERS);
const projectName = z.string().min(1).max(200);
const id = z.string().min(1).max(100);
const turnResult = z.object({
  status: z.enum(["completed", "interrupted", "failed"]),
  sessionId: z.string().max(200).nullable(),
  error: z.string().max(4000).optional(),
});
const question = z.object({
  id: z.string().max(200),
  header: z.string().max(200),
  question: z.string().max(2000),
  options: z.array(z.object({ label: z.string().max(200), description: z.string().max(1000) })).max(25),
  multiSelect: z.boolean(),
});
const machine = {
  version: z.number().int(),
  label: z.string().min(1).max(100),
  agents: z.array(provider).min(1).max(PROVIDERS.length),
  projects: z.array(projectName).max(500),
  /** What the machine lets agents do; connectors from before ceilings allow everything. */
  allows: z.enum(CEILINGS).optional(),
};

export const ConnectorMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("pair"), code: z.string().min(1).max(20), ...machine }),
  z.object({ type: z.literal("hello"), token: z.string().min(1).max(200), ...machine }),
  z.object({ type: z.literal("projects"), requestId: id, projects: machine.projects }),
  z.object({ type: z.literal("text"), turnId: id, delta: z.string().max(100_000) }),
  z.object({ type: z.literal("activity"), turnId: id, summary: z.string().max(500) }),
  z.object({
    type: z.literal("approve"),
    turnId: id,
    requestId: id,
    request: z.object({
      title: z.string().max(200),
      kind: z.enum(["command", "edit", "other"]).optional(),
      detail: z.string().max(20_000),
      reason: z.string().max(2000).optional(),
    }),
  }),
  z.object({ type: z.literal("ask"), turnId: id, requestId: id, questions: z.array(question).min(1).max(10) }),
  z.object({ type: z.literal("done"), turnId: id, result: turnResult }),
  z.object({
    type: z.literal("modelsResult"),
    requestId: id,
    models: z.array(z.object({ value: z.string().max(200), label: z.string().max(200), isDefault: z.boolean().optional() })).max(200),
    error: z.string().max(1000).optional(),
  }),
  z.object({ type: z.literal("projectCreated"), requestId: id, name: projectName.optional(), error: z.string().max(1000).optional() }),
  z.object({
    type: z.literal("usageResult"),
    requestId: id,
    usage: z
      .object({
        plan: z.string().max(100).optional(),
        windows: z.array(z.object({ label: z.string().max(100), usedPercent: z.number(), resetsAt: z.number().optional() })).max(20),
      })
      .nullable(),
    error: z.string().max(1000).optional(),
  }),
]);
export type ConnectorMessage = z.infer<typeof ConnectorMessage>;

export const HubMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    /** Sent once, after pairing; the connector saves it to reconnect. */
    token: z.string().optional(),
    agents: z.array(z.object({ provider, name: z.string() })),
  }),
  z.object({ type: z.literal("rejected"), reason: z.string() }),
  z.object({ type: z.literal("listProjects"), requestId: id }),
  z.object({
    type: z.literal("turn"),
    turnId: id,
    provider,
    project: projectName,
    sessionId: z.string().nullable(),
    prompt: z.string(),
    model: z.string().nullable().optional(),
  }),
  z.object({ type: z.literal("models"), requestId: id, provider }),
  z.object({ type: z.literal("usage"), requestId: id, provider }),
  z.object({ type: z.literal("createProject"), requestId: id, name: projectName }),
  z.object({ type: z.literal("stop"), turnId: id }),
  z.object({ type: z.literal("decision"), requestId: id, decision: z.enum(["allow", "allow_for_task", "deny"]) }),
  z.object({ type: z.literal("answers"), requestId: id, answers: z.record(z.string(), z.array(z.string())) }),
]);
export type HubMessage = z.infer<typeof HubMessage>;

/** Parses one JSON message, or returns undefined for anything malformed. */
export function parse<T>(schema: z.ZodType<T>, raw: unknown): T | undefined {
  try {
    const result = schema.safeParse(JSON.parse(String(raw)));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

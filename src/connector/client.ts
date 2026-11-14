import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import type { Answers, ApprovalDecision, Provider, TurnHandlers } from "../agents/types.js";
import type { LocalHost } from "../hosts/local.js";
import { HubMessage, parse, PROTOCOL_VERSION, type ConnectorMessage } from "../protocol.js";

export interface ConnectorEvents {
  /** First connection after pairing hands over the token to save; reconnects don't. */
  welcome(agents: { provider: Provider; name: string }[], token: string | undefined): void;
  rejected(reason: string): void;
  disconnected(retryInMs: number): void;
}

interface Waiting<T> {
  resolve(value: T): void;
}

/**
 * Keeps this machine connected to AgentDock and runs the turns it sends. Everything runs through
 * the local host, which only knows the project folders here; AgentDock never sends a path.
 */
export class Connector {
  private socket: WebSocket | undefined;
  private stopped = false;
  private retryMs = 1000;
  private readonly turns = new Map<string, AbortController>();
  private readonly decisions = new Map<string, Waiting<ApprovalDecision>>();
  private readonly answers = new Map<string, Waiting<Answers>>();

  constructor(
    private readonly url: string,
    private credential: { code: string } | { token: string },
    private readonly host: LocalHost,
    private readonly label: string,
    private readonly events: ConnectorEvents,
  ) {}

  start() {
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    this.abortAll();
    this.socket?.close(1000);
  }

  private open() {
    const socket = new WebSocket(this.url, { maxPayload: 1_000_000 });
    this.socket = socket;
    let rejected = false;
    socket.on("open", async () => {
      const machine = {
        version: PROTOCOL_VERSION,
        label: this.label,
        agents: this.host.providers,
        projects: await this.host.projects(),
        allows: this.host.allows,
      };
      this.send("code" in this.credential ? { type: "pair", code: this.credential.code, ...machine } : { type: "hello", token: this.credential.token, ...machine });
    });
    socket.on("message", (raw) => {
      const message = parse(HubMessage, raw);
      if (!message) return;
      if (message.type === "rejected") {
        rejected = true;
        this.events.rejected(message.reason);
        return;
      }
      if (message.type === "welcome") {
        this.retryMs = 1000;
        if (message.token) this.credential = { token: message.token };
        this.events.welcome(message.agents, message.token);
        return;
      }
      void this.handle(message);
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      // AgentDock already gave up on these turns when the connection dropped.
      this.abortAll();
      // A pairing code works once, so there's nothing to retry with until pairing succeeds.
      if (this.stopped || rejected || "code" in this.credential) return;
      const wait = this.retryMs;
      this.retryMs = Math.min(this.retryMs * 2, 30_000);
      this.events.disconnected(wait);
      setTimeout(() => !this.stopped && this.open(), wait);
    });
  }

  private async handle(message: HubMessage) {
    switch (message.type) {
      case "listProjects":
        return this.send({ type: "projects", requestId: message.requestId, projects: await this.host.projects() });
      case "stop":
        return this.turns.get(message.turnId)?.abort();
      case "createProject":
        try {
          return this.send({ type: "projectCreated", requestId: message.requestId, name: await this.host.createProject(message.name) });
        } catch (error) {
          return this.send({ type: "projectCreated", requestId: message.requestId, error: describe(error) });
        }
      case "models":
        try {
          return this.send({ type: "modelsResult", requestId: message.requestId, models: await this.host.models(message.provider) });
        } catch (error) {
          return this.send({ type: "modelsResult", requestId: message.requestId, models: [], error: describe(error) });
        }
      case "usage":
        try {
          return this.send({ type: "usageResult", requestId: message.requestId, usage: (await this.host.usage(message.provider)) ?? null });
        } catch (error) {
          return this.send({ type: "usageResult", requestId: message.requestId, usage: null, error: describe(error) });
        }
      case "decision":
        this.decisions.get(message.requestId)?.resolve(message.decision);
        return this.decisions.delete(message.requestId);
      case "answers":
        this.answers.get(message.requestId)?.resolve(message.answers);
        return this.answers.delete(message.requestId);
      case "turn": {
        const { turnId } = message;
        const abort = new AbortController();
        this.turns.set(turnId, abort);
        const handlers: TurnHandlers = {
          onText: (delta) => this.send({ type: "text", turnId, delta }),
          onActivity: (summary) => this.send({ type: "activity", turnId, summary }),
          approve: (request, signal) =>
            this.wait(this.decisions, signal, "deny", (requestId) => this.send({ type: "approve", turnId, requestId, request })),
          ask: (questions, signal) =>
            this.wait(this.answers, signal, {}, (requestId) => this.send({ type: "ask", turnId, requestId, questions })),
        };
        const result = await this.host.runTurn(message.provider, {
          project: message.project,
          sessionId: message.sessionId,
          prompt: message.prompt,
          model: message.model ?? null,
          handlers,
          signal: abort.signal,
        });
        this.turns.delete(turnId);
        return this.send({ type: "done", turnId, result });
      }
    }
  }

  /** Sends a request to AgentDock and waits for its reply, or `fallback` if the turn stops first. */
  private wait<T>(map: Map<string, Waiting<T>>, signal: AbortSignal, fallback: T, send: (requestId: string) => void): Promise<T> {
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const cancel = () => {
        map.delete(requestId);
        resolve(fallback);
      };
      if (signal.aborted) return cancel();
      signal.addEventListener("abort", cancel, { once: true });
      map.set(requestId, {
        resolve: (value) => {
          signal.removeEventListener("abort", cancel);
          resolve(value);
        },
      });
      send(requestId);
    });
  }

  private abortAll() {
    for (const abort of this.turns.values()) abort.abort();
    this.turns.clear();
  }

  private send(message: ConnectorMessage) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }
}

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 1000);
}

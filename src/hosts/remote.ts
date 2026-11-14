import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import type { Ceiling, ModelOption, Provider, TurnHandlers, TurnResult, Usage } from "../agents/types.js";
import { ConnectorMessage, parse, PROTOCOL_VERSION, type HubMessage } from "../protocol.js";
import type { Store } from "../store.js";
import type { AgentHost, HostTurn } from "./types.js";

const PAIRING_TTL_MS = 10 * 60_000;
/** Wrong codes allowed, across all connections, before pairing pauses for the rest of the window. */
const MAX_WRONG_CODES = 10;
const WRONG_CODE_WINDOW_MS = 10 * 60_000;
const HELLO_TIMEOUT_MS = 10_000;
const PROJECTS_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 30_000;
/** No 0/O or 1/I, so a code read aloud or retyped still works. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

interface ActiveTurn {
  handlers: TurnHandlers;
  /** Cancels the turn's open approval and question prompts once it ends. */
  prompts: AbortController;
  resolve(result: TurnResult): void;
}

/** A connected machine, seen from AgentDock. Turns and prompts travel over its socket. */
export class RemoteHost implements AgentHost {
  private socket: WebSocket | undefined;
  private projectNames: string[] = [];
  private readonly turns = new Map<string, ActiveTurn>();
  private readonly projectRequests = new Map<string, (projects: string[]) => void>();
  private readonly infoRequests = new Map<string, (message: ConnectorMessage) => void>();

  constructor(readonly deviceId: string) {}

  get online(): boolean {
    return this.socket !== undefined;
  }

  /** What the connector says its machine allows. It enforces that itself; this is for display. */
  allows: Ceiling = "full";

  attach(socket: WebSocket, projects: string[], allows: Ceiling = "full") {
    this.allows = allows;
    if (this.socket && this.socket !== socket) this.socket.close(4000, "Connected from somewhere else.");
    this.socket = socket;
    this.projectNames = projects;
    socket.on("message", (raw) => this.receive(parse(ConnectorMessage, raw)));
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      for (const [turnId, turn] of this.turns) this.finish(turnId, turn, { status: "failed", sessionId: null, error: "The machine running this agent disconnected." });
      for (const resolve of this.projectRequests.values()) resolve(this.projectNames);
      this.projectRequests.clear();
      for (const resolve of this.infoRequests.values()) resolve({ type: "usageResult", requestId: "", usage: null, error: "disconnected" });
      this.infoRequests.clear();
    });
  }

  async projects(): Promise<string[]> {
    if (!this.socket) return this.projectNames;
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.projectRequests.delete(requestId);
        resolve(this.projectNames);
      }, PROJECTS_TIMEOUT_MS);
      this.projectRequests.set(requestId, (projects) => {
        clearTimeout(timer);
        resolve(projects);
      });
      this.send({ type: "listProjects", requestId });
    });
  }

  async models(provider: Provider): Promise<ModelOption[]> {
    const reply = await this.ask({ type: "models", requestId: randomUUID(), provider });
    if (!reply || reply.type !== "modelsResult") throw new Error("That machine didn't list its models in time; its connector may need updating.");
    if (reply.error) throw new Error(reply.error);
    return reply.models;
  }

  async createProject(name: string): Promise<string> {
    const reply = await this.ask({ type: "createProject", requestId: randomUUID(), name });
    if (!reply || reply.type !== "projectCreated") throw new Error("That machine didn't answer in time; its connector may need updating.");
    if (reply.error || !reply.name) throw new Error(reply.error ?? "That machine couldn't create the directory.");
    this.projectNames = [...this.projectNames, reply.name];
    return reply.name;
  }

  async usage(provider: Provider): Promise<Usage | undefined> {
    const reply = await this.ask({ type: "usage", requestId: randomUUID(), provider });
    if (!reply || reply.type !== "usageResult") throw new Error("That machine didn't report usage in time; its connector may need updating.");
    if (reply.error) throw new Error(reply.error);
    return reply.usage ?? undefined;
  }

  /** Asks the connector something that isn't part of a turn; older connectors never answer. */
  private ask(message: HubMessage & { requestId: string }): Promise<ConnectorMessage | undefined> {
    if (!this.socket) return Promise.reject(new Error("That machine is offline."));
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.infoRequests.delete(message.requestId);
        resolve(undefined);
      }, 20_000);
      this.infoRequests.set(message.requestId, (reply) => {
        clearTimeout(timer);
        this.infoRequests.delete(message.requestId);
        resolve(reply);
      });
      this.send(message);
    });
  }

  runTurn(provider: Provider, { project, sessionId, prompt, model, handlers, signal }: HostTurn): Promise<TurnResult> {
    if (!this.socket) return Promise.resolve({ status: "failed", sessionId, error: "This agent's machine is offline." });
    const turnId = randomUUID();
    return new Promise((resolve) => {
      const stop = () => this.send({ type: "stop", turnId });
      signal.addEventListener("abort", stop, { once: true });
      this.turns.set(turnId, {
        handlers,
        prompts: new AbortController(),
        resolve: (result) => {
          signal.removeEventListener("abort", stop);
          resolve(result.sessionId === null ? { ...result, sessionId } : result);
        },
      });
      this.send({ type: "turn", turnId, provider, project, sessionId, prompt, model: model ?? null });
    });
  }

  close() {
    this.socket?.close(1001, "AgentDock is shutting down.");
  }

  private receive(message: ConnectorMessage | undefined) {
    if (!message) return;
    if (message.type === "projects") {
      this.projectNames = message.projects;
      this.projectRequests.get(message.requestId)?.(message.projects);
      this.projectRequests.delete(message.requestId);
      return;
    }
    if (message.type === "modelsResult" || message.type === "usageResult" || message.type === "projectCreated")
      return this.infoRequests.get(message.requestId)?.(message);
    if (!("turnId" in message)) return;
    const turn = this.turns.get(message.turnId);
    if (!turn) return;
    switch (message.type) {
      case "text":
        return turn.handlers.onText(message.delta);
      case "activity":
        return turn.handlers.onActivity(message.summary);
      case "approve":
        void turn.handlers
          .approve(message.request, turn.prompts.signal)
          .then((decision) => this.send({ type: "decision", requestId: message.requestId, decision }));
        return;
      case "ask":
        void turn.handlers
          .ask(message.questions, turn.prompts.signal)
          .then((answers) => this.send({ type: "answers", requestId: message.requestId, answers }));
        return;
      case "done":
        return this.finish(message.turnId, turn, message.result);
    }
  }

  private finish(turnId: string, turn: ActiveTurn, result: TurnResult) {
    this.turns.delete(turnId);
    turn.prompts.abort();
    turn.resolve(result);
  }

  private send(message: HubMessage) {
    this.socket?.send(JSON.stringify(message));
  }
}

export interface NewMachine {
  deviceId: string;
  ownerId: string;
  label: string;
  providers: Provider[];
}

/**
 * Accepts connectors. A machine joins once with a short-lived pairing code from /agents connect,
 * then reconnects with the token it was given; only a hash of that token is stored here.
 */
export class DeviceServer {
  readonly hosts = new Map<string, RemoteHost>();
  private readonly pairings = new Map<string, { ownerId: string; expires: number }>();
  /** When wrong pairing codes were tried, to stop guessing. */
  private wrongCodes: number[] = [];
  private http: Server | undefined;
  private wss: WebSocketServer | undefined;
  private heartbeat: NodeJS.Timeout | undefined;

  constructor(
    private readonly store: Store,
    /** Creates the new machine's agents (and their roles); returns their display names. */
    private readonly register: (machine: NewMachine) => Promise<{ provider: Provider; name: string }[]>,
  ) {}

  host(deviceId: string): RemoteHost {
    let host = this.hosts.get(deviceId);
    if (!host) this.hosts.set(deviceId, (host = new RemoteHost(deviceId)));
    return host;
  }

  /** A fresh one-time code for `ownerId`; any earlier unused code of theirs stops working. */
  createPairing(ownerId: string): string {
    for (const [code, pairing] of this.pairings) if (pairing.ownerId === ownerId || pairing.expires < Date.now()) this.pairings.delete(code);
    // Eight characters from 32 is about a trillion codes; with the attempt limit, guessing is hopeless.
    const raw = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
    const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
    this.pairings.set(code, { ownerId, expires: Date.now() + PAIRING_TTL_MS });
    return code;
  }

  async listen(port: number, host: string): Promise<number> {
    this.http = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" }).end("AgentDock\n");
    });
    this.wss = new WebSocketServer({ server: this.http, path: "/connect", maxPayload: 1_000_000 });
    this.wss.on("connection", (socket) => this.accept(socket));
    const alive = new WeakSet<WebSocket>();
    this.wss.on("connection", (socket) => {
      alive.add(socket);
      socket.on("pong", () => alive.add(socket));
    });
    // A laptop that sleeps drops off without closing its socket; this notices within a minute.
    this.heartbeat = setInterval(() => {
      for (const socket of this.wss?.clients ?? []) {
        if (!alive.has(socket)) socket.terminate();
        else {
          alive.delete(socket);
          socket.ping();
        }
      }
    }, HEARTBEAT_MS);
    await new Promise<void>((resolve, reject) => {
      this.http!.once("error", reject);
      this.http!.listen(port, host, resolve);
    });
    return (this.http.address() as AddressInfo).port;
  }

  async close() {
    clearInterval(this.heartbeat);
    for (const host of this.hosts.values()) host.close();
    this.wss?.close();
    await new Promise<void>((resolve) => (this.http ? this.http.close(() => resolve()) : resolve()));
  }

  private accept(socket: WebSocket) {
    const timer = setTimeout(() => socket.close(4001, "Expected a hello."), HELLO_TIMEOUT_MS);
    const reject = (reason: string) => {
      socket.send(JSON.stringify({ type: "rejected", reason } satisfies HubMessage));
      socket.close(4003, reason.slice(0, 120));
    };
    socket.once("message", async (raw) => {
      clearTimeout(timer);
      const message = parse(ConnectorMessage, raw);
      if (!message || (message.type !== "pair" && message.type !== "hello")) return reject("Expected a hello.");
      if (message.version !== PROTOCOL_VERSION) return reject("This connector is out of date. Run it again with npx to get the latest.");
      try {
        if (message.type === "pair") {
          const now = Date.now();
          this.wrongCodes = this.wrongCodes.filter((at) => at > now - WRONG_CODE_WINDOW_MS);
          if (this.wrongCodes.length >= MAX_WRONG_CODES) return reject("Too many wrong codes were tried. Wait a few minutes, then get a new code from /agents.");
          const code = message.code.trim().toUpperCase();
          const pairing = this.pairings.get(code);
          this.pairings.delete(code);
          if (!pairing || pairing.expires < now) {
            this.wrongCodes.push(now);
            return reject("That code is wrong or expired. Get a new one from /agents.");
          }
          const token = randomBytes(32).toString("base64url");
          const deviceId = randomUUID();
          this.store.createDevice({ id: deviceId, ownerId: pairing.ownerId, label: message.label, tokenHash: hashToken(token) });
          const agents = await this.register({ deviceId, ownerId: pairing.ownerId, label: message.label, providers: message.agents });
          this.host(deviceId).attach(socket, message.projects, message.allows);
          socket.send(JSON.stringify({ type: "welcome", token, agents } satisfies HubMessage));
        } else {
          const device = this.store.deviceByTokenHash(hashToken(message.token));
          if (!device) return reject("This machine was disconnected from AgentDock. Run /agents connect for a new code.");
          const agents = this.store.agentsForDevice(device.id).map(({ provider, name }) => ({ provider, name }));
          this.host(device.id).attach(socket, message.projects, message.allows);
          socket.send(JSON.stringify({ type: "welcome", agents } satisfies HubMessage));
        }
      } catch (error) {
        console.error("Connector setup failed", error);
        reject("AgentDock couldn't set up this machine; the details are in its log.");
      }
    });
  }
}

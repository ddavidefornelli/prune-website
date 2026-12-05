import { HTTP_STATUS } from "../../src/shared/api-routes.ts";
import { AGENT_MCP } from "../constants.ts";

/**
 * The MCP server people connect their own AI agents to (Claude, Cursor,
 * ChatGPT…): Streamable HTTP, stateless, JSON answers. Each request carries an
 * agent key (made in the menu) as a bearer token; the key's owner's tasks are
 * read and changed through planner_list, exactly as their browser would (see
 * 20261205000100_agent_keys.sql). Runs in the agent-mcp Edge Function.
 */

/** The planner_list actions an agent key may run. */
export type AgentAction = "sync" | "calendar";

export type AgentFailure = "unauthorized" | "refused" | "failed";

/** A backend refusal: a bad key, a request planner_list refused (its message is for people), or an outage. */
export class AgentBackendError extends Error {
  readonly kind: AgentFailure;

  constructor(kind: AgentFailure, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface AgentBackend {
  /** planner_agent_call: planner_list as the key's owner. Throws AgentBackendError. */
  call(
    key: string,
    action: AgentAction,
    args: Record<string, unknown>,
  ): Promise<unknown>;
}

/** An app that registered itself (planner_agent_register). */
export interface AgentClient {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  client_id_issued_at: number;
}

/** The OAuth side of the backend (see oauth.ts). */
export interface AgentAuthBackend {
  /** Null when a redirect address is not allowed. */
  register(name: string, redirectUris: string[]): Promise<AgentClient | null>;
  /** A key for a valid, unspent code; null otherwise (the code is spent either way). */
  exchange(
    code: string,
    client: string,
    redirect: string,
    verifier: string,
  ): Promise<string | null>;
}

/** A task as planner_list answers it. */
interface ListTask {
  id: string;
  title: string;
  done: boolean;
  createdAt: number;
  updatedAt: number;
  doneAt: number | null;
  startAt: number | null;
  minutes: number;
  notes: string;
  /** When someone started it (doing); null when not started. Older backends leave it out. */
  doingAt?: number | null;
}

interface ListSpace {
  id: string;
  kind: "personal" | "group";
  name: string | null;
  people: number;
}

interface ListAnswer {
  tasks: ListTask[];
  rejected: string[];
  spaces: ListSpace[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An ISO 8601 date and time with its offset: never a time in no zone. */
const ISO_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const KEY = /^prune_[0-9a-f]{64}$/;

const JSON_RPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
} as const;

const MESSAGES = {
  unreachable: "prune couldn't be reached. Try again.",
  badKey: "This key isn't valid. Connect prune again.",
  listFull: "This space is full (1,000 tasks). Delete some done tasks first.",
  noTask: "No task with that id in this space. Call list_tasks first.",
  stale: "Someone changed this task at the same time. Read it again and retry.",
} as const;

/** A mistake in a tool call, told to the agent so it can fix it. */
class ToolError extends Error {}

/** Reads one tool call's arguments, refusing anything off the schema. */
class ToolInput {
  private readonly args: Record<string, unknown>;

  constructor(args: unknown) {
    if (
      args !== undefined &&
      (typeof args !== "object" || args === null || Array.isArray(args))
    )
      throw new ToolError("Arguments must be an object.");
    this.args = (args ?? {}) as Record<string, unknown>;
  }

  has(name: string): boolean {
    return this.args[name] !== undefined;
  }

  text(name: string, max: number, required = false): string | undefined {
    const value = this.args[name];
    if (value === undefined && !required) return undefined;
    if (typeof value !== "string") throw new ToolError(`${name} must be text.`);
    const trimmed = value.trim();
    if (required && !trimmed) throw new ToolError(`${name} can't be empty.`);
    if (trimmed.length > max)
      throw new ToolError(`${name} is longer than ${max} characters.`);
    return trimmed;
  }

  id(name: string): string {
    const value = this.args[name];
    if (typeof value !== "string" || !UUID.test(value))
      throw new ToolError(`${name} must be a task id from list_tasks.`);
    return value.toLowerCase();
  }

  flag(name: string): boolean | undefined {
    const value = this.args[name];
    if (value === undefined) return undefined;
    if (typeof value !== "boolean")
      throw new ToolError(`${name} must be true or false.`);
    return value;
  }

  minutes(name: string): number | undefined {
    const value = this.args[name];
    if (value === undefined) return undefined;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < AGENT_MCP.minMinutes ||
      value > AGENT_MCP.maxMinutes
    )
      throw new ToolError(
        `${name} must be a whole number from ${AGENT_MCP.minMinutes} to ${AGENT_MCP.maxMinutes}.`,
      );
    return value;
  }

  /**
   * A start time in milliseconds; null clears it. Never on a day before
   * today, as the start's own offset reckons days.
   */
  time(name: string): number | null | undefined {
    const value = this.args[name];
    if (value === undefined) return undefined;
    if (value === null) return null;
    const ms =
      typeof value === "string" && ISO_TIME.test(value)
        ? Date.parse(value)
        : NaN;
    if (!Number.isFinite(ms))
      throw new ToolError(
        `${name} must be an ISO 8601 time with its offset, like 2026-12-20T09:00:00+01:00, or null.`,
      );
    const text = value as string;
    const offset = text.endsWith("Z")
      ? 0
      : (text.slice(-6, -5) === "-" ? -1 : 1) *
        (Number(text.slice(-5, -3)) * 60 + Number(text.slice(-2)));
    const today = new Date(Date.now() + offset * 60_000)
      .toISOString()
      .slice(0, 10);
    if (text.slice(0, 10) < today)
      throw new ToolError(`${name} can't be on a day before today.`);
    return ms;
  }
}

const iso = (ms: number | null): string | null =>
  ms === null ? null : new Date(ms).toISOString();

const spaceName = (space: ListSpace): string =>
  space.kind === "personal" ? AGENT_MCP.personalName : (space.name ?? "");

/** What an agent sees of a task. */
const shown = (task: ListTask) => ({
  id: task.id,
  title: task.title,
  done: task.done,
  stage: task.done ? "done" : task.doingAt ? "doing" : "not done",
  notes: task.notes,
  start: iso(task.startAt),
  minutes: task.startAt === null ? null : task.minutes,
  createdAt: iso(task.createdAt),
  doneAt: iso(task.doneAt),
});

/** One request's view of the key owner's spaces: planner_list, as they are. */
class AgentSession {
  private readonly backend: AgentBackend;
  private readonly key: string;
  private readonly now: () => number;
  private known: ListSpace[] | null = null;

  constructor(backend: AgentBackend, key: string, now: () => number) {
    this.backend = backend;
    this.key = key;
    this.now = now;
  }

  async sync(
    space: ListSpace | null,
    changes: Record<string, unknown> = {},
  ): Promise<ListAnswer> {
    const answer = (await this.backend.call(this.key, "sync", {
      ...changes,
      space: space && space.kind === "group" ? space.id : null,
    })) as ListAnswer;
    this.known = answer.spaces;
    return answer;
  }

  async spaces(): Promise<ListSpace[]> {
    return this.known ?? (await this.sync(null)).spaces;
  }

  /** A space by id or name (any case); none means Personal. */
  async space(input: ToolInput): Promise<ListSpace> {
    const spaces = await this.spaces();
    const wanted = input.text("space", 100);
    if (!wanted) return spaces.find((s) => s.kind === "personal")!;
    const lower = wanted.toLowerCase();
    const matches = spaces.filter(
      (s) => s.id === lower || spaceName(s).toLowerCase() === lower,
    );
    if (matches.length === 1) return matches[0]!;
    const names = spaces.map((s) => `"${spaceName(s)}" (${s.id})`).join(", ");
    throw new ToolError(
      matches.length
        ? `More than one space is called "${wanted}". Use its id: ${names}.`
        : `No space "${wanted}". Spaces: ${names}.`,
    );
  }

  async task(space: ListSpace, id: string): Promise<ListTask> {
    const task = (await this.sync(space)).tasks.find((t) => t.id === id);
    if (!task) throw new ToolError(MESSAGES.noTask);
    return task;
  }

  /** Saves `task` and answers it as the space now has it. */
  async save(space: ListSpace, task: ListTask): Promise<ListTask> {
    const answer = await this.sync(space, { save: [task] });
    if (answer.rejected.includes(task.id))
      throw new ToolError(MESSAGES.listFull);
    const saved = answer.tasks.find((t) => t.id === task.id);
    if (!saved || saved.updatedAt !== task.updatedAt)
      throw new ToolError(MESSAGES.stale);
    return saved;
  }

  /** Newer than the task's last change, even when a device's clock ran ahead. */
  stamp(after = 0): number {
    return Math.max(this.now(), after + 1);
  }

  newId(): string {
    return crypto.randomUUID();
  }
}

interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, boolean>;
  run(session: AgentSession, input: ToolInput): Promise<unknown>;
}

const SPACE_ARG = {
  type: "string",
  description:
    'A space\'s name or id from list_spaces. Leave out for "Personal".',
};
const START_ARG = {
  type: ["string", "null"],
  description:
    "When it's planned on the calendar: ISO 8601 with offset, like 2026-12-20T09:00:00+01:00. null takes it off the calendar.",
};
const MINUTES_ARG = {
  type: "integer",
  minimum: AGENT_MCP.minMinutes,
  maximum: AGENT_MCP.maxMinutes,
  description: `How long it takes on the calendar, in minutes (default ${AGENT_MCP.defaultMinutes}).`,
};

const TOOLS: ToolDefinition[] = [
  {
    name: "list_spaces",
    title: "List spaces",
    description:
      'The person\'s spaces: "Personal" (only theirs) and shared spaces (everyone in one sees its tasks).',
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    async run(session) {
      return {
        spaces: (await session.spaces()).map((s) => ({
          id: s.id,
          name: spaceName(s),
          shared: s.kind === "group",
          people: s.people,
        })),
      };
    },
  },
  {
    name: "list_tasks",
    title: "List tasks",
    description:
      "The tasks in one space, newest first. Open tasks only unless include_done is true. Times are UTC.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_ARG,
        include_done: { type: "boolean", description: "Also list done tasks." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    async run(session, input) {
      const space = await session.space(input);
      const all = input.flag("include_done") ?? false;
      const tasks = (await session.sync(space)).tasks.filter(
        (t) => all || !t.done,
      );
      return {
        space: spaceName(space),
        tasks: tasks.slice(0, AGENT_MCP.maxTasks).map(shown),
        more: Math.max(0, tasks.length - AGENT_MCP.maxTasks),
      };
    },
  },
  {
    name: "add_task",
    title: "Add a task",
    description:
      "Adds a task to a space. Give start (and minutes) to plan it on the calendar; notes can hold details and links.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", maxLength: AGENT_MCP.maxTitle },
        space: SPACE_ARG,
        notes: { type: "string", maxLength: AGENT_MCP.maxNotes },
        start: START_ARG,
        minutes: MINUTES_ARG,
      },
      required: ["title"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    },
    async run(session, input) {
      const title = input.text("title", AGENT_MCP.maxTitle, true)!;
      const notes = input.text("notes", AGENT_MCP.maxNotes) ?? "";
      const startAt = input.time("start") ?? null;
      const minutes = input.minutes("minutes") ?? AGENT_MCP.defaultMinutes;
      const space = await session.space(input);
      const now = session.stamp();
      const saved = await session.save(space, {
        id: session.newId(),
        title,
        done: false,
        createdAt: now,
        updatedAt: now,
        doneAt: null,
        startAt,
        minutes,
        notes,
      });
      return { space: spaceName(space), task: shown(saved) };
    },
  },
  {
    name: "update_task",
    title: "Change a task",
    description:
      "Changes a task: its title, notes, calendar start and length, or done (true ticks it off, false reopens it). Only the fields given change.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "The task's id from list_tasks." },
        space: SPACE_ARG,
        title: { type: "string", maxLength: AGENT_MCP.maxTitle },
        done: { type: "boolean" },
        notes: { type: "string", maxLength: AGENT_MCP.maxNotes },
        start: START_ARG,
        minutes: MINUTES_ARG,
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    async run(session, input) {
      const id = input.id("id");
      const title = input.text("title", AGENT_MCP.maxTitle);
      if (title === "") throw new ToolError("title can't be empty.");
      const done = input.flag("done");
      const notes = input.text("notes", AGENT_MCP.maxNotes);
      const startAt = input.time("start");
      const minutes = input.minutes("minutes");
      const space = await session.space(input);
      const task = await session.task(space, id);
      const now = session.stamp(task.updatedAt);
      const finished = done ?? task.done;
      const saved = await session.save(space, {
        ...task,
        title: title ?? task.title,
        done: finished,
        doneAt: finished ? (task.done ? task.doneAt : now) : null,
        // Reopened: back to not done, not started.
        ...(done === false && task.done ? { doingAt: null } : {}),
        notes: notes ?? task.notes,
        startAt: startAt === undefined ? task.startAt : startAt,
        minutes: minutes ?? task.minutes,
        updatedAt: now,
      });
      return { space: spaceName(space), task: shown(saved) };
    },
  },
  {
    name: "delete_task",
    title: "Delete a task",
    description:
      "Deletes a task for good, for everyone in its space. To finish a task, use update_task with done: true instead.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "The task's id from list_tasks." },
        space: SPACE_ARG,
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    },
    async run(session, input) {
      const id = input.id("id");
      const space = await session.space(input);
      const task = await session.task(space, id);
      await session.sync(space, { remove: [id] });
      return { space: spaceName(space), deleted: shown(task) };
    },
  },
];

const INSTRUCTIONS =
  "prune is a task list with a calendar. Each person has a Personal space and may be in shared spaces. " +
  "Call list_spaces, then list_tasks, before changing anything. Finish tasks with update_task (done: true) rather than deleting them.";

interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

type RpcId = string | number | null;

/** A JSON-RPC failure that ends one message. */
class RpcError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** A bad or missing key: the whole request is answered 401. */
class Unauthorized extends Error {}

export interface AgentMcpDependencies {
  backend: AgentBackend;
  now?: () => number;
  /** Server version, for initialize. */
  version?: string;
  /** Where clients learn how to sign in (OAuth protected resource metadata), sent with every 401. */
  resourceMetadata?: string;
}

export class AgentMcpEndpoint {
  private readonly backend: AgentBackend;
  private readonly now: () => number;
  private readonly version: string;
  private readonly resourceMetadata: string | null;

  constructor(dependencies: AgentMcpDependencies) {
    this.backend = dependencies.backend;
    this.now = dependencies.now ?? Date.now;
    this.version = dependencies.version ?? "1.0.0";
    this.resourceMetadata = dependencies.resourceMetadata ?? null;
  }

  static get tools(): readonly string[] {
    return TOOLS.map((tool) => tool.name);
  }

  async handle(request: Request): Promise<Response> {
    if (request.method !== "POST")
      // No server-sent stream: every answer comes back with its request.
      return new Response(null, {
        status: HTTP_STATUS.methodNotAllowed,
        headers: { Allow: "POST" },
      });
    const key = /^Bearer\s+(\S+)\s*$/i.exec(
      request.headers.get("authorization") ?? "",
    )?.[1];
    if (!key) return this.unauthorized(null);
    if (!KEY.test(key)) return this.unauthorized(MESSAGES.badKey);

    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > AGENT_MCP.maxBodyBytes) return this.tooLarge();
    const text = await request.text();
    if (new TextEncoder().encode(text).length > AGENT_MCP.maxBodyBytes)
      return this.tooLarge();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return this.json(
        this.failure(null, new RpcError(JSON_RPC.parseError, "Not JSON.")),
      );
    }

    const batch = Array.isArray(body);
    const messages = (batch ? body : [body]) as unknown[];
    if (!messages.length || messages.length > AGENT_MCP.maxBatch)
      return this.json(
        this.failure(
          null,
          new RpcError(JSON_RPC.invalidRequest, "Send one message."),
        ),
      );

    const session = new AgentSession(this.backend, key, this.now);
    const answers: unknown[] = [];
    try {
      for (const message of messages) {
        const answer = await this.message(session, message);
        if (answer) answers.push(answer);
      }
    } catch (error) {
      if (error instanceof Unauthorized)
        return this.unauthorized(error.message);
      throw error;
    }
    // Notifications and responses only: accepted, nothing to say.
    if (!answers.length) return new Response(null, { status: 202 });
    return this.json(batch ? answers : answers[0]);
  }

  private async message(session: AgentSession, raw: unknown): Promise<unknown> {
    const message = (
      typeof raw === "object" && raw !== null ? raw : {}
    ) as RpcMessage;
    const id = message.id;
    const isRequest =
      typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
    // A client's answer to us, or a notification: nothing to send back.
    if (typeof message.method !== "string" || id === undefined) return null;
    if (message.jsonrpc !== "2.0" || !isRequest)
      return this.failure(
        isRequest ? (id as RpcId) : null,
        new RpcError(JSON_RPC.invalidRequest, "Not a JSON-RPC 2.0 request."),
      );
    try {
      return {
        jsonrpc: "2.0",
        id,
        result: await this.method(session, message.method, message.params),
      };
    } catch (error) {
      if (error instanceof RpcError) return this.failure(id as RpcId, error);
      throw error;
    }
  }

  private async method(
    session: AgentSession,
    method: string,
    params: unknown,
  ): Promise<unknown> {
    const args = (
      typeof params === "object" && params !== null ? params : {}
    ) as Record<string, unknown>;
    switch (method) {
      case "initialize": {
        // Check the key now, so a removed one fails at connect, not mid-task.
        await this.guard(() => session.spaces());
        const asked = args.protocolVersion;
        const versions: readonly string[] = AGENT_MCP.protocolVersions;
        return {
          protocolVersion:
            typeof asked === "string" && versions.includes(asked)
              ? asked
              : versions[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: {
            name: AGENT_MCP.serverName,
            title: "prune",
            version: this.version,
          },
          instructions: INSTRUCTIONS,
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: TOOLS.map(
            ({ name, title, description, inputSchema, annotations }) => ({
              name,
              title,
              description,
              inputSchema,
              annotations,
            }),
          ),
        };
      case "tools/call": {
        const tool = TOOLS.find((t) => t.name === args.name);
        if (!tool)
          throw new RpcError(
            JSON_RPC.invalidParams,
            `No tool "${String(args.name)}".`,
          );
        return this.call(session, tool, args.arguments);
      }
      default:
        throw new RpcError(JSON_RPC.methodNotFound, `No method "${method}".`);
    }
  }

  private async call(
    session: AgentSession,
    tool: ToolDefinition,
    args: unknown,
  ): Promise<unknown> {
    try {
      const result = await this.guard(() =>
        tool.run(session, new ToolInput(args)),
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: result,
      };
    } catch (error) {
      if (error instanceof ToolError)
        return {
          content: [{ type: "text", text: error.message }],
          isError: true,
        };
      throw error;
    }
  }

  /** Backend failures as the agent should see them. */
  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof AgentBackendError)) throw error;
      if (error.kind === "unauthorized") throw new Unauthorized(error.message);
      throw new ToolError(
        error.kind === "refused" ? error.message : MESSAGES.unreachable,
      );
    }
  }

  private failure(id: RpcId, error: RpcError) {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: error.code, message: error.message },
    };
  }

  private json(body: unknown, status: number = HTTP_STATUS.ok): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  }

  /**
   * No key (`message` null: the client should sign in, from the resource
   * metadata), or one that does not work.
   */
  private unauthorized(message: string | null): Response {
    const ascii = (text: string) => text.replace(/[^\x20-\x7e]|"/g, "'");
    const challenge = [
      this.resourceMetadata && `resource_metadata="${this.resourceMetadata}"`,
      message && 'error="invalid_token"',
      message && `error_description="${ascii(message)}"`,
    ].filter(Boolean);
    return new Response(
      JSON.stringify(
        message
          ? { error: "invalid_token", error_description: message }
          : { error: "unauthorized" },
      ),
      {
        status: HTTP_STATUS.unauthorized,
        headers: {
          "Content-Type": "application/json",
          "WWW-Authenticate": `Bearer${challenge.length ? ` ${challenge.join(", ")}` : ""}`,
        },
      },
    );
  }

  private tooLarge(): Response {
    return this.json(
      this.failure(
        null,
        new RpcError(JSON_RPC.invalidRequest, "Request too large."),
      ),
      HTTP_STATUS.payloadTooLarge,
    );
  }
}

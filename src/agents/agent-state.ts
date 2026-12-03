import { batch, createSignal, type Accessor } from "solid-js";
import type { AccountClient } from "../cloud/account.ts";
import { CloudError } from "../cloud/cloud-error.ts";
import { MESSAGES } from "../cloud/messages.ts";

/** An agent key as planner_agents lists it: never the key itself. */
export interface Agent {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

/** A key just made: shown once, to copy into the agent. */
export interface NewAgent {
  name: string;
  key: string;
}

const UNAVAILABLE = "Couldn't do that right now. Try again.";

/**
 * The AI agents sheet: the keys that let someone's own agents (Claude,
 * ChatGPT, Cursor…) read and change their tasks over MCP. Guests can connect
 * agents too: only sharing asks to sign in. Create it inside a Solid owner.
 */
export class AgentState {
  readonly open: Accessor<boolean>;
  readonly agents: Accessor<Agent[]>;
  readonly made: Accessor<NewAgent | null>;
  readonly busy: Accessor<boolean>;
  readonly error: Accessor<string>;

  private readonly client: AccountClient;
  private readonly setOpen: (open: boolean) => void;
  private readonly setAgents: (agents: Agent[]) => void;
  private readonly setMade: (made: NewAgent | null) => void;
  private readonly setBusy: (busy: boolean) => void;
  private readonly setError: (error: string) => void;

  constructor(client: AccountClient) {
    this.client = client;
    const [open, setOpen] = createSignal(false);
    const [agents, setAgents] = createSignal<Agent[]>([]);
    const [made, setMade] = createSignal<NewAgent | null>(null);
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal("");
    this.open = open;
    this.setOpen = setOpen;
    this.agents = agents;
    this.setAgents = setAgents;
    this.made = made;
    this.setMade = setMade;
    this.busy = busy;
    this.setBusy = setBusy;
    this.error = error;
    this.setError = setError;
  }

  /** Whether this browser accepted the terms; connecting an agent does. */
  get accepted(): boolean {
    return this.client.accepted;
  }

  async show(): Promise<void> {
    batch(() => {
      this.setMade(null);
      this.setError("");
      this.setOpen(true);
    });
    // Nothing to list before there is an account; none is made just to look.
    await this.request(async () => {
      const answer = await this.client.agents<{ agents: Agent[] }>(
        "list",
        {},
        false,
      );
      this.setAgents(answer?.agents ?? []);
    });
  }

  close(): void {
    batch(() => {
      this.setOpen(false);
      this.setMade(null);
    });
  }

  /** Makes a key under `name`, accepting the terms as a first task does. */
  async create(name: string): Promise<void> {
    if (this.busy()) return;
    if (!this.client.accepted && !this.client.accept()) {
      this.setError(MESSAGES.privacyNotSaved);
      return;
    }
    await this.request(async () => {
      const made = await this.client.agents<Agent & { key: string }>(
        "create",
        { name },
        true,
      );
      if (!made) throw new CloudError("server", UNAVAILABLE);
      batch(() => {
        this.setMade({ name: made.name, key: made.key });
        this.setAgents([
          ...this.agents(),
          {
            id: made.id,
            name: made.name,
            createdAt: made.createdAt,
            lastUsedAt: null,
          },
        ]);
      });
    });
  }

  /** Takes a key away: the agent using it stops working at once. */
  async revoke(id: string): Promise<void> {
    if (this.busy()) return;
    await this.request(async () => {
      const answer = await this.client.agents<{ agents: Agent[] }>(
        "revoke",
        { id },
        false,
      );
      this.setAgents(answer?.agents ?? []);
    });
  }

  /** Back from the new key to the list. */
  done(): void {
    this.setMade(null);
  }

  private async request(work: () => Promise<void>): Promise<void> {
    batch(() => {
      this.setBusy(true);
      this.setError("");
    });
    try {
      await work();
    } catch (error) {
      const code = CloudError.codeOf(error);
      this.setError(
        code === "network"
          ? MESSAGES.unreachable
          : error instanceof CloudError && code !== "server"
            ? error.message
            : UNAVAILABLE,
      );
    } finally {
      this.setBusy(false);
    }
  }
}

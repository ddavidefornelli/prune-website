import { batch, createSignal, type Accessor } from "solid-js";
import type { AccountClient } from "../cloud/account.ts";
import { CloudError } from "../cloud/cloud-error.ts";
import { MESSAGES } from "../cloud/messages.ts";
import { STORAGE_KEYS } from "../shared/storage-keys.ts";
import { AGENTS } from "./constants.ts";

/** What an AI app asked for: an OAuth 2.1 authorization request with PKCE. */
export interface ConnectRequest {
  client: string;
  redirect: string;
  challenge: string;
  /** Echoed back unchanged. */
  state: string | null;
}

export type ConnectStep =
  | { step: "loading" }
  /** Not a request prune can answer: nowhere safe to send the person back to. */
  | { step: "invalid" }
  /** No list in this browser: Allow starts one; or sign in to use yours. */
  | { step: "new"; signIn: boolean }
  /** This browser's list: Allow this app? */
  | { step: "ask"; name: string }
  /** Allowed or cancelled: on the way back to the app. */
  | { step: "leaving" };

const UNAVAILABLE = "Couldn't connect right now. Try again.";

/**
 * The "Allow" page an AI app opens (https://www.prune.win/connect, the OAuth
 * authorization endpoint): one tap gives the app a key to this browser's
 * tasks (see planner_agents 'authorize'). Create it inside a Solid owner.
 */
export class ConnectState {
  readonly step: Accessor<ConnectStep>;
  readonly busy: Accessor<boolean>;
  readonly error: Accessor<string>;

  private readonly client: AccountClient;
  private readonly request: ConnectRequest | null;
  private readonly setStep: (step: ConnectStep) => void;
  private readonly setBusy: (busy: boolean) => void;
  private readonly setError: (error: string) => void;

  constructor(client: AccountClient, search: string) {
    this.client = client;
    this.request = ConnectState.parse(search);
    const [step, setStep] = createSignal<ConnectStep>({ step: "loading" });
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal("");
    this.step = step;
    this.setStep = setStep;
    this.busy = busy;
    this.setBusy = setBusy;
    this.error = error;
    this.setError = setError;
  }

  static readonly path = /^\/connect\/?$/;

  /** A request prune answers: a code for S256 PKCE, and where to send it. */
  static parse(search: string): ConnectRequest | null {
    const params = new URLSearchParams(search);
    const client = params.get("client_id") ?? "";
    const redirect = params.get("redirect_uri") ?? "";
    const challenge = params.get("code_challenge") ?? "";
    if (
      params.get("response_type") !== "code" ||
      params.get("code_challenge_method") !== "S256" ||
      !AGENTS.clientPattern.test(client) ||
      !redirect ||
      !AGENTS.challengePattern.test(challenge)
    )
      return null;
    return { client, redirect, challenge, state: params.get("state") };
  }

  /** Back from Google sign-in on the home page: return to the "Allow" page. */
  static resumeAfterSignIn(): boolean {
    try {
      const saved = sessionStorage.getItem(STORAGE_KEYS.agentConnect);
      if (!saved) return false;
      sessionStorage.removeItem(STORAGE_KEYS.agentConnect);
      const url = new URL(saved, location.origin);
      if (
        url.origin !== location.origin ||
        !ConnectState.path.test(url.pathname)
      )
        return false;
      location.replace(url.href);
      return true;
    } catch {
      return false;
    }
  }

  async start(): Promise<void> {
    const request = this.request;
    if (!request) {
      this.setStep({ step: "invalid" });
      return;
    }
    try {
      const account = this.client.accepted
        ? await this.client.ensureAccount(false)
        : null;
      if (!account) {
        this.setStep({ step: "new", signIn: false });
        return;
      }
      const answer = await this.client.agents<{ name: string }>(
        "client",
        { client: request.client, redirect: request.redirect },
        false,
      );
      this.setStep({ step: "ask", name: answer?.name ?? "" });
    } catch (error) {
      this.fail(error);
      this.setStep({ step: "invalid" });
    }
  }

  /** Gives the app a key and goes back to it. Allowing accepts the terms, as a first task does. */
  async allow(): Promise<void> {
    const request = this.request;
    if (!request || this.busy()) return;
    if (!this.client.accepted && !this.client.accept()) {
      this.setError(MESSAGES.privacyNotSaved);
      return;
    }
    await this.run(async () => {
      const answer = await this.client.agents<{ code: string }>(
        "authorize",
        {
          client: request.client,
          redirect: request.redirect,
          challenge: request.challenge,
        },
        true,
      );
      if (!answer) throw new CloudError("server", UNAVAILABLE);
      this.back({ code: answer.code });
    });
  }

  /** Back to the app, which hears that the person said no. */
  cancel(): void {
    if (this.step().step !== "ask") return;
    this.back({ error: "access_denied" });
  }

  showSignIn(): void {
    this.setStep({ step: "new", signIn: true });
  }

  async sendCode(email: string): Promise<boolean> {
    const address = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      this.setError(MESSAGES.emailInvalid);
      return false;
    }
    if (!this.client.accepted && !this.client.accept()) {
      this.setError(MESSAGES.privacyNotSaved);
      return false;
    }
    return this.run(() => this.client.sendCode(address));
  }

  /** Signs in with the emailed code, then asks again as that account. */
  async verifyCode(email: string, code: string): Promise<void> {
    let signedIn = false;
    const ok = await this.run(async () => {
      signedIn = await this.client.verifyCode(
        email.trim(),
        code.replace(/\D/g, ""),
      );
    });
    if (!ok) return;
    if (!signedIn) {
      this.setError(MESSAGES.codeWrong);
      return;
    }
    location.reload();
  }

  /** Leaves for Google; the home page it comes back to returns here. */
  async google(): Promise<void> {
    if (!this.client.accepted && !this.client.accept()) {
      this.setError(MESSAGES.privacyNotSaved);
      return;
    }
    let url = "";
    const ok = await this.run(async () => {
      url = await this.client.startGoogle(`${location.origin}/`);
    });
    if (!ok) return;
    try {
      sessionStorage.setItem(
        STORAGE_KEYS.agentConnect,
        location.pathname + location.search,
      );
    } catch {
      // Without session storage, Google brings them to their list instead.
    }
    location.assign(url);
  }

  private back(params: Record<string, string>): void {
    const request = this.request!;
    const url = new URL(request.redirect);
    for (const [name, value] of Object.entries(params))
      url.searchParams.set(name, value);
    if (request.state !== null) url.searchParams.set("state", request.state);
    this.setStep({ step: "leaving" });
    location.replace(url.href);
  }

  private async run(work: () => Promise<void>): Promise<boolean> {
    batch(() => {
      this.setBusy(true);
      this.setError("");
    });
    try {
      await work();
      return true;
    } catch (error) {
      this.fail(error);
      return false;
    } finally {
      this.setBusy(false);
    }
  }

  private fail(error: unknown): void {
    const code = CloudError.codeOf(error);
    this.setError(
      code === "network"
        ? MESSAGES.unreachable
        : error instanceof CloudError && code !== "server"
          ? error.message
          : UNAVAILABLE,
    );
  }
}

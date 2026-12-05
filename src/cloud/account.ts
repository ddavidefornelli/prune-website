import type { HelperRequest } from "../shared/helper-contract.ts";
import { BrowserCloud } from "./browser.ts";
import { CloudError } from "./cloud-error.ts";
import { MESSAGES } from "./messages.ts";
import { PrivacyNotice } from "./privacy-state.ts";
import { PushNotifications } from "./push.ts";
import type { RealtimeAccess } from "./realtime.ts";
import type { Account, CloudTransport, Rpc } from "./types.ts";

/** What a list sync sends: whole tasks to save and ids to remove. */
export interface ListChanges {
  save: unknown[];
  remove: string[];
}

type AcceptanceStorage = Pick<Storage, "getItem" | "setItem">;

interface AccountClientOptions {
  cloud?: CloudTransport;
  storage?: AcceptanceStorage | null;
}

/**
 * The account behind this browser's list, created when it is first needed:
 * the saved session, or a new guest. Nothing reaches the cloud before the
 * terms and privacy notice are accepted (by adding a first task).
 */
export class AccountClient {
  private readonly cloud: CloudTransport;
  private readonly storage: AcceptanceStorage | null;
  private readonly timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  private account: Account | null = null;
  /** The identity lookup on its way, shared by calls made meanwhile. */
  private looking: Promise<Account | null> | null = null;
  private disposed = false;
  private pushSaved = false;

  constructor({ cloud = new BrowserCloud(), storage }: AccountClientOptions) {
    this.cloud = cloud;
    this.storage = storage ?? null;
    // Never keep one account's list on screen once another takes this browser.
    this.cloud.onAccountChange = () => window.location.reload();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.cloud.onAccountChange = () => {};
    await this.cloud.dispose();
  }

  get current(): Account | null {
    return this.account;
  }

  /** True once this browser has accepted the current terms and notice. */
  get accepted(): boolean {
    return !!this.storage && new PrivacyNotice(this.storage).isAcknowledged();
  }

  /** Records acceptance; false when the browser cannot store it. */
  accept(): boolean {
    if (!this.storage) return false;
    try {
      new PrivacyNotice(this.storage).require();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The account to sync with. Without a saved session, a guest is made only
   * when `create` is set (there is something to sync); otherwise null.
   */
  async ensureAccount(create = true): Promise<Account | null> {
    this.assertOpen();
    if (this.account) return this.account;
    if (!this.accepted)
      throw new CloudError("privacy", MESSAGES.privacyRequired);
    // Calls made at once (the list, its files, the calendar) share one lookup;
    // a look that found no account is made again when this one may create.
    if (this.looking) {
      const found = await this.looking;
      this.assertOpen();
      if (found || this.account || !create) return this.account ?? found;
    }
    const lookup = this.cloud.identity(create);
    this.looking = lookup;
    let account: Account | null;
    try {
      account = await lookup;
    } finally {
      if (this.looking === lookup) this.looking = null;
    }
    this.assertOpen();
    // A look without `create` that ends after another call made a guest keeps that guest.
    this.account = account ?? this.account;
    return this.account;
  }

  /** Sends changes and reads a space's whole list back; null space is Personal (see planner_list). */
  syncList<T>(changes: ListChanges, space: string | null): Promise<T> {
    return this.call("planner_list", "sync", { ...changes, space });
  }

  /**
   * The signed-in account (with an email), or null for a guest or nobody.
   * Never makes a guest.
   */
  async signedIn(): Promise<Account | null> {
    if (!this.accepted) return null;
    const account = await this.ensureAccount(false);
    return account && !account.guest ? account : null;
  }

  /**
   * Shares a space: Personal becomes a new group space (its tasks move
   * there); a group space gives its link token. See planner_list('share').
   */
  async shareSpace(
    space: string | null,
    name = "",
  ): Promise<{ space: string; token: string }> {
    const result = await this.call<{ space?: unknown; token?: unknown }>(
      "planner_list",
      "share",
      { space, name },
    );
    if (typeof result.space !== "string" || typeof result.token !== "string")
      throw new CloudError("server", MESSAGES.incompleteResponse);
    return { space: result.space, token: result.token };
  }

  /** Makes an empty group space (the + beside Spaces); returns its id. */
  async createSpace(name: string): Promise<string> {
    const { space } = await this.call<{ space?: unknown }>(
      "planner_list",
      "create",
      { name },
    );
    if (typeof space !== "string")
      throw new CloudError("server", MESSAGES.incompleteResponse);
    return space;
  }

  /** Joins the group space behind a link token; returns its id. */
  async joinSpace(token: string): Promise<string> {
    const { space } = await this.call<{ space?: unknown }>(
      "planner_list",
      "join",
      { token },
    );
    if (typeof space !== "string")
      throw new CloudError("server", MESSAGES.incompleteResponse);
    return space;
  }

  /** Everyone in a space (names and emails), for its Share sheet. */
  async spacePeople(space: string): Promise<unknown[]> {
    const { people } = await this.call<{ people?: unknown }>(
      "planner_list",
      "people",
      { space },
    );
    if (!Array.isArray(people))
      throw new CloudError("server", MESSAGES.incompleteResponse);
    return people;
  }

  /** Renames a group space. */
  async renameSpace(space: string, name: string): Promise<void> {
    await this.call("planner_list", "rename", { space, name });
  }

  /**
   * What a space's calendar shows besides its own tasks, for [from, to):
   * Personal, the person's plans in their groups; a group, its people's busy
   * time. Null before there is an account.
   */
  async spaceCalendar(
    space: string | null,
    from: number,
    to: number,
  ): Promise<unknown> {
    if (this.disposed || !this.account) return null;
    return this.call(
      "planner_list",
      "calendar",
      space ? { space, from, to } : { from, to },
    );
  }

  /**
   * A space's folders and files (see planner_files); null space is Personal.
   * `create` makes a guest when there is no account yet (adding the first
   * file or folder); without it, there is nothing to list until there is one.
   */
  async files<T>(
    action: string,
    args: Record<string, unknown>,
    create: boolean,
  ): Promise<T | null> {
    if (!this.accepted) return null;
    if (!(await this.ensureAccount(create))) return null;
    return this.call<T>("planner_files", action, args);
  }

  /**
   * The keys of this account's AI agents (see planner_agents). `create` makes
   * a guest when there is no account yet (connecting a first agent).
   */
  async agents<T>(
    action: "list" | "create" | "revoke" | "client" | "authorize",
    args: Record<string, unknown>,
    create: boolean,
  ): Promise<T | null> {
    if (!this.accepted) return null;
    if (!(await this.ensureAccount(create))) return null;
    return this.call<T>("planner_agents", action, args);
  }

  /** Uploads a recorded file's bytes to its Storage path. */
  async uploadFile(path: string, file: Blob): Promise<void> {
    const account = await this.ensureAccount(true);
    this.assertOpen();
    await this.cloud.upload(account!.accountKey, path, file);
  }

  /** A space file's bytes. */
  async downloadFile(path: string): Promise<Blob> {
    const account = await this.ensureAccount(false);
    this.assertOpen();
    if (!account) throw new CloudError("unauthorized", MESSAGES.sessionExpired);
    return this.cloud.download(account.accountKey, path);
  }

  /** A member leaves a group space; its owner deletes it for everyone. */
  async leaveSpace(space: string): Promise<void> {
    await this.call("planner_list", "leave", { space });
  }

  /** For listening to this account's shared list in real time; null before there is an account. */
  async realtimeAccess(): Promise<RealtimeAccess | null> {
    if (this.disposed || !this.account) return null;
    return this.cloud.realtimeAccess(this.account.accountKey);
  }

  /** Calls the task helper as this browser's account (a guest is made if needed). */
  async helper<T>(request: HelperRequest): Promise<T> {
    const account = await this.ensureAccount(true);
    this.assertOpen();
    return this.cloud.helper<T>(account!.accountKey, request);
  }

  /** Emails a sign-in code. */
  sendCode(email: string): Promise<void> {
    this.requireAccepted();
    return this.cloud.sendCode(email);
  }

  /** Signs this browser in with an emailed code; false when the code is wrong. */
  verifyCode(email: string, code: string): Promise<boolean> {
    this.requireAccepted();
    return this.cloud.verifyCode(email, code);
  }

  /** Where to send the browser to sign in with Google; it comes back to `redirectTo`. */
  startGoogle(redirectTo: string): Promise<string> {
    this.requireAccepted();
    return this.cloud.startGoogle(redirectTo);
  }

  /**
   * Signs in with the ID token from Google's sign-in prompt. Choosing an
   * account there (which links prune's terms and privacy policy) accepts them.
   */
  async signInWithGoogleToken(idToken: string, nonce: string): Promise<void> {
    if (!this.accept())
      throw new CloudError("storage", MESSAGES.sessionNotSaved);
    await this.cloud.googleIdToken(idToken, nonce);
  }

  /** True when this browser keeps a signed-in (not guest) session; no network. */
  signedInLocally(): boolean {
    try {
      return this.cloud.signedInLocally();
    } catch {
      return false;
    }
  }

  /** Finishes a Google sign-in this browser started; false when there was none. */
  finishGoogle(code: string): Promise<boolean> {
    if (!this.accepted) return Promise.resolve(false);
    return this.cloud.finishGoogle(code);
  }

  /**
   * Stores this browser's notification subscription with its account, once
   * per page load: it also tells the server prune was opened today. Only
   * with permission and an account (after the first task); never throws.
   */
  async savePush(): Promise<void> {
    if (this.pushSaved || !this.account || !PushNotifications.granted) return;
    this.pushSaved = true;
    try {
      const subscription = await PushNotifications.subscription();
      if (subscription)
        await this.call("planner_call", "save_push", { ...subscription });
    } catch {
      // Best effort: the next visit tries again.
      this.pushSaved = false;
    }
  }

  /**
   * Erases this browser's account in the cloud: its helper answers, a guest's list, or an older
   * account (marked for removal after its list is erased). Then forgets the
   * session, so the next task starts a new guest.
   */
  async eraseEverything(): Promise<void> {
    if (!this.accepted) return;
    // Never make a guest just to erase it: no session, nothing in the cloud.
    const account = await this.ensureAccount(false);
    if (!account) return;
    await this.cloud.helper(account.accountKey, { action: "erase" });
    const endpoint = await PushNotifications.unsubscribe();
    if (endpoint)
      await this.call("planner_call", "remove_push", { endpoint }).catch(
        () => {},
      );
    await this.call("planner_list", "erase", {});
    if (!account.guest) {
      const result = await this.call<{ isDeleted: boolean }>(
        "planner_call",
        "delete_account",
        {},
      );
      if (result?.isDeleted !== true)
        throw new Error(MESSAGES.deletionUnconfirmed);
    }
    await this.forget();
  }

  /** Forgets this browser's session. */
  async forget(): Promise<void> {
    if (this.accepted) await this.cloud.signOut().catch(() => {});
    this.account = null;
  }

  private requireAccepted(): void {
    this.assertOpen();
    if (!this.accepted)
      throw new CloudError("privacy", MESSAGES.privacyRequired);
  }

  private assertOpen(): void {
    if (this.disposed) throw new Error(MESSAGES.clientClosed);
  }

  private call<T>(
    rpc: Rpc,
    action: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    this.assertOpen();
    if (!this.account)
      throw new CloudError("privacy", MESSAGES.privacyRequired);
    return this.cloud.call<T>(rpc, this.account.accountKey, {
      action,
      args,
      timezone: this.timezone,
    });
  }
}

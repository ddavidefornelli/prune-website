import { Buffer } from "node:buffer";
import { test as base, expect, type Page } from "@playwright/test";
import { PRIVACY_ACKNOWLEDGEMENT_KEY, PRIVACY_POLICY_VERSION } from "../../src/cloud/privacy-state";
import type { Task } from "../../src/tasks/types";

export const PROJECT = "https://web-fixture.supabase.co";
/** The one app registered with the fixture's agent OAuth. */
export const AGENT_CLIENT = { id: `prune-${"c".repeat(32)}`, name: "Claude", redirect: "http://127.0.0.1:4173/callback" } as const;
export const AUTH_KEY = `prune:auth:${PROJECT}`;
export const LIST_KEY = "prune:list:v1";
/** A returning guest's id, and the one an account from before guests has. */
export const GUEST_ID = "33333333-3333-4333-8333-333333333333";
export const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";

function user(id: string, guest: boolean) {
  return { id, aud: "authenticated", role: "authenticated", email: guest ? "" : "user@example.com", app_metadata: guest ? {} : { provider: "google", providers: ["google"] }, user_metadata: {}, identities: [], created_at: "2026-01-01T00:00:00Z", is_anonymous: guest };
}
/** `signedInAt`: when the session's sign-in happened (Supabase's amr claim), in seconds. */
export function session(id = GUEST_ID, guest = true, signedInAt = Math.floor(Date.now() / 1000), expiresIn = 3600) {
  const now = Math.floor(Date.now() / 1000);
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { sub: id, aud: "authenticated", role: "authenticated", exp: now + expiresIn, iat: now, is_anonymous: guest, amr: [{ method: guest ? "anonymous" : "oauth", timestamp: signedInAt }], email: guest ? "" : "user@example.com" };
  return { access_token: `${part({ alg: "HS256", typ: "JWT" })}.${part(claims)}.fixture`, refresh_token: `fixture-refresh-${id}`, token_type: "bearer", expires_in: expiresIn, expires_at: now + expiresIn, user: user(id, guest) };
}
/** The claims inside a request's bearer token. */
function claims(authorization: string | undefined): { sub?: string; is_anonymous?: boolean; amr?: { timestamp: number }[] } {
  try {
    return JSON.parse(Buffer.from((authorization ?? "").split(".")[1] ?? "", "base64url").toString() || "{}");
  } catch {
    return {};
  }
}

let counter = 0;
/** A task already in the cloud, `minutesAgo` old. */
export function cloudTask(title: string, fields: Partial<Task> = {}, minutesAgo = 10): Task {
  counter += 1;
  const at = Date.now() - minutesAgo * 60_000 - counter;
  const id = `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
  return { id, title, done: false, createdAt: at, updatedAt: at, doneAt: null, startAt: null, notes: "", minutes: 60, doingAt: null, owner: null, takenAt: null, ...fields };
}

export interface RequestLog { path: string; body: Record<string, any>; authorization: string | undefined }
export interface Backend {
  /** The list in the cloud, for whoever syncs. */
  tasks: Task[];
  requests: RequestLog[];
  /** Every planner_list sync body received, in order. */
  syncs: { save: Task[]; remove: string[] }[];
  /** Guest ids created (anonymous sign-ups), in order. */
  guests: string[];
  /** Anonymous sign-ins are switched off in the project. */
  guestsDisabled: boolean;
  /** Every backend call fails as if the network were down. */
  offline: boolean;
  /** List syncs answer with this HTTP error instead. */
  failSyncs: { status: number; body: unknown } | null;
  /** The account from before guests was deleted. */
  isDeleted: boolean;
  /** When it was deleted, in seconds: sessions signed in after it restore it. */
  deletedAt: number | null;
  /** New tasks are refused, as a full list would. */
  full: boolean;
  /** User ids the Auth server no longer knows (a cleaned-up guest). */
  removedUsers: string[];
  /** Whose sessions were refreshed, in order. */
  refreshes: string[];
  /** Refresh tokens are refused, as for a revoked session. */
  refreshRevoked: boolean;
  /** task-helper calls received, in order (the request body). */
  helperCalls: Record<string, any>[];
  /** Helper answers by task id; a working one is finished by the next "get". */
  helperRuns: Map<string, Record<string, any>>;
  /** Answers each user started. */
  helperStarts: Record<string, number>;
  /** Emails a sign-in code was sent to. */
  codesSent: string[];
  /** Group spaces (Personal is `tasks` above, for whoever syncs). */
  groups: GroupSpace[];
  /** planner_agents: AI agent keys, with whose they are. */
  agents: { id: string; owner: string; name: string; key: string; createdAt: number; lastUsedAt: number | null }[];
  /** "Allow" answers given on /connect: whose, and for which PKCE challenge. */
  agentCodes: { owner: string; challenge: string }[];
  /** planner_list 'calendar': other spaces' plans (Personal) and busy time (groups), as the server would answer. */
  calendar: { elsewhere: Record<string, unknown>[]; busy: { start: number; end: number }[] };
  /** planner_files: every space's folders and files, and the uploaded bytes by Storage path. */
  folders: { space: string; id: string; parent: string | null; name: string; createdAt: number }[];
  files: { space: string; id: string; folder: string | null; name: string; size: number; type: string; createdAt: number; by: string }[];
  objects: Map<string, Buffer>;
}

/** A group space in the fixture: made by sharing Personal, joined by its link. */
export interface GroupSpace {
  id: string;
  name: string;
  token: string;
  owner: string;
  members: string[];
  tasks: Task[];
}

export const GROUP_ID = "55555555-5555-4555-8555-555555555555";
export const TOKEN = "0123456789abcdef0123456789abcdef";

/**
 * planner_list's merge: removals, then saves where the newest edit wins. The
 * owner comes from the caller, never the browser: whoever adds a task,
 * starts it, or takes it (a newer takenAt).
 */
function applySync(state: { tasks: Task[]; full?: boolean }, save: Task[], remove: string[], caller: string): string[] {
  const rejected: string[] = [];
  state.tasks = state.tasks.filter((task) => !remove.includes(task.id));
  for (const task of save) {
    const index = state.tasks.findIndex((saved) => saved.id === task.id);
    if (index === -1) {
      if (state.full) rejected.push(task.id);
      else state.tasks.push({ ...task, title: task.title.trim(), owner: caller });
    } else if (state.tasks[index].updatedAt <= task.updatedAt) {
      const old = state.tasks[index];
      const started = task.doingAt != null && old.doingAt == null;
      const took = task.takenAt != null && (old.takenAt == null || task.takenAt > old.takenAt);
      state.tasks[index] = {
        ...task,
        createdAt: old.createdAt,
        owner: took || started ? caller : old.owner,
        takenAt: took ? task.takenAt : old.takenAt,
      };
    }
  }
  return rejected;
}

/** A shared space's people, as its sync lists them. */
export const memberName = (id: string) => (id === ACCOUNT_ID ? "Alice Rossi" : id.slice(0, 4));

/**
 * Who opens the page: "new" (never used prune here), "guest" (a returning
 * guest who accepted the current notice) or "account" (signed in before
 * guests existed).
 */
type Visitor = "new" | "guest" | "account";

export const test = base.extend<{ backend: Backend; visitor: Visitor; seed: { tasks: Task[] } }>({
  visitor: ["guest", { option: true }],
  /** The cloud's list when the test starts (wrapped: test.use reads a bare array as [value, options]). */
  seed: [{ tasks: [] }, { option: true }],
  backend: async ({ context, visitor, seed }, use) => {
    const state: Backend = { tasks: structuredClone(seed.tasks), requests: [], syncs: [], guests: [], guestsDisabled: false, offline: false, failSyncs: null, isDeleted: false, deletedAt: null, full: false, removedUsers: [], refreshes: [], refreshRevoked: false, helperCalls: [], helperRuns: new Map(), helperStarts: {}, codesSent: [], groups: [], calendar: { elsewhere: [], busy: [] }, agents: [], agentCodes: [], folders: [], files: [], objects: new Map() };
    const initial = visitor === "account" ? session(ACCOUNT_ID, false) : visitor === "guest" ? session(GUEST_ID, true) : null;
    // Seed once per browser context, not on reload or each new tab.
    await context.addInitScript(({ initialSession, authKey, privacyKey, version }) => {
      if (localStorage.getItem("prune:test:seeded")) return;
      localStorage.setItem("prune:test:seeded", "true");
      // Most workflows are returning visits; cookie specs exercise the banner.
      localStorage.setItem("prune:cookies:v1", JSON.stringify({ choice: "rejected", at: Date.now() }));
      if (initialSession) {
        localStorage.setItem(privacyKey, JSON.stringify({ version, acknowledgedAt: new Date().toISOString() }));
        localStorage.setItem(authKey, JSON.stringify(initialSession));
      }
    }, { initialSession: initial, authKey: AUTH_KEY, privacyKey: PRIVACY_ACKNOWLEDGEMENT_KEY, version: PRIVACY_POLICY_VERSION });
    await context.route(`${PROJECT}/**`, async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const headers = { "Access-Control-Allow-Origin": "http://127.0.0.1:4173", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-supabase-api-version, x-upsert", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
      const send = async (value: unknown, status = 200) => route.fulfill({ status, headers, contentType: "application/json", body: JSON.stringify(value) });
      if (request.method() === "OPTIONS") { await route.fulfill({ status: 204, headers }); return; }
      const storage = url.pathname.startsWith("/storage/");
      const body = storage ? {} : (request.postDataJSON() ?? {});
      const authorization = request.headers().authorization;
      state.requests.push({ path: url.pathname + url.search, body, authorization });
      if (state.offline) { await route.abort("internetdisconnected"); return; }
      const caller = claims(authorization).sub ?? "";
      if (url.pathname === "/auth/v1/signup") {
        if (state.guestsDisabled) { await send({ code: 422, error_code: "anonymous_provider_disabled", msg: "Anonymous sign-ins are disabled" }, 422); return; }
        const id = `44444444-4444-4444-8444-${String(state.guests.length + 1).padStart(12, "0")}`;
        state.guests.push(id);
        await send(session(id, true));
        return;
      }
      if (url.pathname === "/auth/v1/user") {
        if (state.removedUsers.includes(caller)) { await send({ code: 403, error_code: "user_not_found", msg: "User from sub claim in JWT does not exist" }, 403); return; }
        await send(user(caller, caller !== ACCOUNT_ID));
        return;
      }
      if (url.pathname === "/auth/v1/token") {
        // A refresh keeps the session's user, and its sign-in time.
        const id = String(body.refresh_token ?? "").replace("fixture-refresh-", "");
        if (state.refreshRevoked || !id) { await send({ code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" }, 400); return; }
        state.refreshes.push(id);
        await send(session(id, id !== ACCOUNT_ID));
        return;
      }
      if (url.pathname === "/auth/v1/logout") { await route.fulfill({ status: 204, headers }); return; }
      if (url.pathname === "/auth/v1/otp") { state.codesSent.push(body.email); await send({}); return; }
      // The code 123456 signs in to the account from before guests.
      if (url.pathname === "/auth/v1/verify") {
        if (body.token !== "123456") { await send({ code: 403, error_code: "otp_expired", msg: "Token has expired or is invalid" }, 403); return; }
        await send(session(ACCOUNT_ID, false));
        return;
      }
      if (url.pathname === "/functions/v1/task-helper") {
        state.helperCalls.push(body);
        if (!caller) { await send({ code: "unauthorized", message: "Open prune again to continue." }, 401); return; }
        if (body.action === "classify") {
          // Errands get no help; everything else is something to write.
          await send({ kinds: Object.fromEntries(body.tasks.map((task: { id: string; title: string }) => [task.id, /milk|gym/i.test(task.title) ? null : "draft"])) });
          return;
        }
        if (body.action === "choices") { await send({ choices: [{ question: "How should it sound?", options: ["Warm", "Formal"] }] }); return; }
        if (body.action === "start") {
          const started = state.helperStarts[caller] ?? 0;
          state.helperStarts[caller] = started + 1;
          const run = { taskId: body.taskId, status: "working", answer: null, sources: [], turns: [], error: null, updatedAt: Date.now(), title: body.title };
          state.helperRuns.set(body.taskId, run);
          await send({ run });
          return;
        }
        if (body.action === "get") {
          const found = body.taskIds.map((id: string) => state.helperRuns.get(id)).filter(Boolean);
          for (const run of found)
            if (run.status === "working") Object.assign(run, { status: "done", answer: run.answer ? `${run.answer}\nShorter.` : `Hi Marco,\n- Friday works\n- See https://example.com/notes`, sources: [{ title: "Notes", url: "https://example.com/notes" }], updatedAt: Date.now() });
          await send({ runs: found });
          return;
        }
        if (body.action === "refine") {
          const run = state.helperRuns.get(body.taskId)!;
          Object.assign(run, { status: "working", turns: [...run.turns, { role: "user", text: body.message }] });
          await send({ run });
          return;
        }
        if (body.action === "discard") state.helperRuns.delete(body.taskId);
        if (body.action === "erase") state.helperRuns.clear();
        await send({});
        return;
      }
      const args = body.p_args ?? {};
      // Space files: planner_files, and the space-files bucket (any member may read).
      const fileSpace = (space: unknown) => (typeof space === "string" ? space : caller);
      const memberOf = (space: string) => space === caller || state.groups.some((g) => g.id === space && g.members.includes(caller));
      const upload = url.pathname.match(/^\/storage\/v1\/object\/space-files\/([^/]+)\/([^/]+)$/);
      if (upload) {
        const record = state.files.find((f) => f.space === upload[1] && f.id === upload[2]);
        if (!record || record.by !== caller || !memberOf(record.space)) { await send({ statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" }, 400); return; }
        // WebKit's interception does not expose File bodies: the declared size stands in.
        state.objects.set(`${upload[1]}/${upload[2]}`, request.postDataBuffer() ?? Buffer.alloc(record.size));
        await send({ Key: `space-files/${upload[1]}/${upload[2]}` });
        return;
      }
      const download = url.pathname.match(/^\/storage\/v1\/object\/authenticated\/space-files\/([^/]+)\/([^/]+)$/);
      if (download) {
        const bytes = state.objects.get(`${download[1]}/${download[2]}`);
        if (!bytes || !memberOf(download[1])) { await send({ statusCode: "404", error: "not_found", message: "Object not found" }, 400); return; }
        await route.fulfill({ status: 200, headers, contentType: "application/octet-stream", body: bytes });
        return;
      }
      if (url.pathname === "/rest/v1/rpc/planner_agents") {
        // As planner_agents: the caller's keys, never the key itself after it is made.
        const listed = () => ({ agents: state.agents.filter((a) => a.owner === caller).map(({ id, name, createdAt, lastUsedAt }) => ({ id, name, createdAt, lastUsedAt })) });
        if (body.p_action === "create") {
          const made = { id: crypto.randomUUID(), owner: caller, name: String(args.name ?? "").trim().slice(0, 40) || "Agent", key: `prune_${crypto.randomUUID().replace(/-/g, "")}${crypto.randomUUID().replace(/-/g, "")}`, createdAt: Date.now(), lastUsedAt: null };
          state.agents.push(made);
          await send({ id: made.id, name: made.name, key: made.key, createdAt: made.createdAt });
          return;
        }
        if (body.p_action === "client" || body.p_action === "authorize") {
          // As planner_agents: one registered app, Claude, sent back to its callback.
          if (args.client !== AGENT_CLIENT.id || args.redirect !== AGENT_CLIENT.redirect) { await send({ code: "PT404", message: "This app isn't known. Start connecting from the app again." }, 404); return; }
          if (body.p_action === "client") { await send({ name: AGENT_CLIENT.name }); return; }
          state.agentCodes.push({ owner: caller, challenge: String(args.challenge) });
          await send({ code: `prunecode_${state.agentCodes.length}` });
          return;
        }
        if (body.p_action === "revoke") state.agents = state.agents.filter((a) => !(a.owner === caller && a.id === args.id));
        await send(listed());
        return;
      }
      if (url.pathname === "/rest/v1/rpc/planner_files") {
        const space = fileSpace(args.space);
        if (!memberOf(space)) { await send({ code: "PT404", message: "This space isn't available any more." }, 404); return; }
        const action = body.p_action;
        const folders = state.folders.filter((f) => f.space === space);
        const target = args.parent ?? args.folder ?? null;
        if (target && !folders.some((f) => f.id === target)) { await send({ code: "PT404", message: "That folder isn't there any more." }, 404); return; }
        if (action === "list") {
          const files = state.files.filter((f) => f.space === space && state.objects.has(`${space}/${f.id}`));
          await send({
            space,
            folders: folders.map(({ id, parent, name, createdAt }) => ({ id, parent, name, createdAt })),
            files: files.map(({ id, folder, name, type, createdAt, by }) => ({ id, folder, name, size: state.objects.get(`${space}/${id}`)!.length, type, createdAt, mine: by === caller })),
            used: files.reduce((sum, f) => sum + f.size, 0),
            limit: 250 * 1024 * 1024,
          });
          return;
        }
        if (action === "folder") {
          const id = crypto.randomUUID();
          state.folders.push({ space, id, parent: target, name: String(args.name).trim(), createdAt: Date.now() });
          await send({ id });
          return;
        }
        if (action === "attach") {
          if (args.size > 25 * 1024 * 1024) { await send({ code: "PT409", message: "Files can be up to 25 MB." }, 409); return; }
          const id = crypto.randomUUID();
          state.files.push({ space, id, folder: target, name: String(args.name).trim(), size: args.size, type: args.type ?? "", createdAt: Date.now(), by: caller });
          await send({ id, path: `${space}/${id}` });
          return;
        }
        const list = args.kind === "folder" ? state.folders : state.files;
        const entry = list.find((item) => item.space === space && item.id === args.id);
        if (!entry) { await send({ code: "PT404", message: "That isn't there any more." }, 404); return; }
        if (action === "rename") Object.assign(entry, { name: String(args.name).trim() });
        if (action === "move") Object.assign(entry, args.kind === "folder" ? { parent: target } : { folder: target });
        if (action === "delete") {
          if (args.kind === "file") state.files = state.files.filter((f) => f !== entry);
          else {
            const gone = new Set([entry.id]);
            for (let grew = true; grew; ) {
              grew = false;
              for (const f of state.folders) if (f.parent && gone.has(f.parent) && !gone.has(f.id)) { gone.add(f.id); grew = true; }
            }
            state.folders = state.folders.filter((f) => !gone.has(f.id));
            state.files = state.files.filter((f) => !f.folder || !gone.has(f.folder));
          }
        }
        await send({ ok: true });
        return;
      }
      if (url.pathname === "/rest/v1/rpc/planner_list") {
        if (caller === ACCOUNT_ID && state.isDeleted) {
          // As planner_list: a sign-in after the deletion restores the account.
          const signedIn = Math.max(0, ...(claims(authorization).amr ?? []).map((method) => method.timestamp));
          if (state.deletedAt === null || signedIn <= state.deletedAt) { await send({ code: "PT403", message: "This account was deleted." }, 403); return; }
          state.isDeleted = false;
          state.deletedAt = null;
        }
        if (body.p_action === "erase") { state.tasks = []; await send({ tasks: [], rejected: [] }); return; }
        // Spaces: Personal is `state.tasks`; group spaces are `state.groups`.
        const anonymous = Boolean(claims(authorization).is_anonymous);
        const group = (id: unknown) => state.groups.find((g) => g.id === id);
        const missing = () => send({ code: "PT404", message: "This space isn't available any more." }, 404);
        if (["share", "join", "create"].includes(body.p_action) && anonymous) { await send({ code: "PT400", message: "Sign in to share a list." }, 400); return; }
        if (body.p_action === "join") {
          const found = state.groups.find((g) => g.token === args.token);
          if (!found) { await send({ code: "PT404", message: "This link doesn't work any more. Ask for a new one." }, 404); return; }
          if (!found.members.includes(caller)) found.members.push(caller);
          await send({ space: found.id });
          return;
        }
        const space = args.space && args.space !== caller ? group(args.space) : null;
        if (args.space && args.space !== caller && (!space || !space.members.includes(caller))) { await missing(); return; }
        if (body.p_action === "share") {
          if (space) { await send({ space: space.id, token: space.token }); return; }
          const made: GroupSpace = { id: GROUP_ID, name: args.name?.trim() || "Shared list", token: TOKEN, owner: caller, members: [caller], tasks: state.tasks };
          state.groups.push(made);
          state.tasks = [];
          await send({ space: made.id, token: made.token });
          return;
        }
        if (body.p_action === "create") {
          const made: GroupSpace = { id: GROUP_ID, name: args.name?.trim() || "Shared list", token: TOKEN, owner: caller, members: [caller], tasks: [] };
          state.groups.push(made);
          await send({ space: made.id, token: made.token });
          return;
        }
        if (body.p_action === "people") {
          const members = space ? space.members : [caller];
          await send({ people: members.map((member) => ({ name: member === ACCOUNT_ID ? "Alice" : null, email: `${member.slice(0, 4)}@example.test`, owner: space ? space.owner === member : true, you: member === caller })) });
          return;
        }
        if (body.p_action === "calendar") {
          await send(space ? { elsewhere: [], busy: state.calendar.busy } : { elsewhere: state.calendar.elsewhere, busy: [] });
          return;
        }
        if (body.p_action === "rename" && space) { space.name = args.name.trim(); await send({ space: space.id, name: space.name }); return; }
        if (body.p_action === "leave" && space) {
          if (space.owner === caller) state.groups = state.groups.filter((g) => g !== space);
          else space.members = space.members.filter((m) => m !== caller);
          await send({ left: true });
          return;
        }
        if (state.failSyncs) { await send(state.failSyncs.body, state.failSyncs.status); return; }
        const save: Task[] = args.save ?? [];
        const remove: string[] = args.remove ?? [];
        state.syncs.push({ save, remove });
        const holder = space ?? state;
        const rejected = applySync(holder, save, remove, caller);
        const spaces = [
          { id: caller, kind: "personal", name: "", people: 1, owner: true },
          ...state.groups.filter((g) => g.members.includes(caller)).map((g) => ({ id: g.id, kind: "group", name: g.name, people: g.members.length, owner: g.owner === caller })),
        ];
        const people = space ? space.members.map((member) => ({ id: member, name: memberName(member), you: member === caller })) : [];
        await send({ tasks: [...holder.tasks].sort((a, b) => b.createdAt - a.createdAt), rejected, spaces, people });
        return;
      }
      if (url.pathname !== "/rest/v1/rpc/planner_call") { await send({ error: "Unexpected fixture route" }, 404); return; }
      if (body.p_action === "delete_account" && caller === ACCOUNT_ID) {
        if (!state.isDeleted) state.deletedAt = Math.floor(Date.now() / 1000);
        state.isDeleted = true;
        await send({ isDeleted: true });
        return;
      }
      await send({ code: "PT400", message: "Unknown action." }, 400);
    });
    await use(state);
  },
  page: async ({ page, backend }, use) => {
    const errors: string[] = [];
    const unexpected: string[] = [];
    const sameOriginTracking: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      const url = new URL(request.url());
      // File previews read bytes already downloaded, through blob: URLs.
      if (url.protocol === "blob:" || url.protocol === "data:") return;
      if (!["127.0.0.1", "web-fixture.supabase.co"].includes(url.hostname)) unexpected.push(url.hostname);
      if (/^\/_vercel\/(?:insights|speed-insights)(?:\/|$)/.test(url.pathname)) sameOriginTracking.push(url.pathname);
    });
    await use(page);
    expect(errors, "No uncaught browser exceptions").toEqual([]);
    expect(unexpected, "The list must not load third-party trackers").toEqual([]);
    expect(sameOriginTracking, "The list must not send same-origin Vercel analytics").toEqual([]);
    void backend;
  },
});
export { expect };

export const newTask = (page: Page) => page.getByRole("textbox", { name: "New task", exact: true });

/** Opens the list; a returning visitor's first sync finishes too. */
export async function openList(page: Page) {
  await page.goto("/");
  await expect(newTask(page)).toBeVisible();
  if (await page.evaluate((key) => localStorage.getItem(key) !== null, PRIVACY_ACKNOWLEDGEMENT_KEY)) await synced(page);
}
export async function addTask(page: Page, title: string) {
  await newTask(page).fill(title);
  await newTask(page).press("Enter");
  await expect(page.getByRole("checkbox", { name: title, exact: true })).toBeVisible();
  await expect(newTask(page)).toHaveValue("");
}
/** This browser's list, as saved in its storage. */
export async function savedList(page: Page): Promise<{ tasks: Task[]; pending: Record<string, number>; owner: string | null } | null> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), LIST_KEY);
}
/** The list has synced with an account, and every change on this device has reached it. */
export async function synced(page: Page) {
  await expect.poll(async () => {
    const saved = await savedList(page);
    return saved?.owner ? Object.keys(saved.pending).length : -1;
  }).toBe(0);
}
export async function openMenu(page: Page) {
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Menu" })).toBeVisible();
}

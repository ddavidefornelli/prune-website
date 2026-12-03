// Supabase Edge Function (Deno). The MCP server for people's own AI agents and
// its OAuth (see server/agent/): agents add https://www.prune.win/mcp, which
// the website's host proxies here, with /.well-known/oauth-* and /oauth/*.
// Deploy with JWT verification off (supabase/config.toml): the bearer token is
// an agent key, not a Supabase JWT, and planner_agent_call checks it.
// Optional PUBLIC_ORIGIN (default https://www.prune.win): where agents reach it.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY come from the platform.
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  AgentBackendError,
  type AgentAuthBackend,
  type AgentBackend,
  type AgentClient,
} from "../../../server/agent/mcp.ts";
import { AgentServer } from "../../../server/agent/server.ts";
import { SITE } from "../../../src/shared/site.ts";

declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};

const env = (name: string) => Deno.env.get(name);
const db = createClient(
  env("SUPABASE_URL")!,
  env("SUPABASE_SERVICE_ROLE_KEY")!,
  {
    auth: { persistSession: false, autoRefreshToken: false },
  },
);

/** planner_list's own refusals, worded for people; anything else is an outage. */
const REFUSALS = new Set(["PT400", "PT403", "PT404", "PT409"]);

const backend: AgentBackend & AgentAuthBackend = {
  async call(key, action, args) {
    const { data, error } = await db.rpc("planner_agent_call", {
      p_key: key,
      p_action: action,
      p_args: args,
    });
    if (!error) return data;
    if (error.code === "PT401")
      throw new AgentBackendError("unauthorized", error.message);
    if (REFUSALS.has(error.code))
      throw new AgentBackendError("refused", error.message);
    console.error("agent-mcp: planner_agent_call failed", error.code);
    throw new AgentBackendError("failed", "Unavailable");
  },
  async register(name, redirectUris) {
    const { data, error } = await db.rpc("planner_agent_register", {
      p_name: name,
      p_redirect_uris: redirectUris,
    });
    if (error?.code === "PT400") return null;
    if (error) throw new Error("Register failed");
    return data as AgentClient;
  },
  async exchange(code, client, redirect, verifier) {
    const { data, error } = await db.rpc("planner_agent_exchange", {
      p_code: code,
      p_client: client,
      p_redirect: redirect,
      p_verifier: verifier,
    });
    if (error?.code === "PT400") return null;
    if (error) throw new Error("Exchange failed");
    const answer = data as { key?: string };
    return answer.key ?? null;
  },
};

const endpoint = new AgentServer({
  backend,
  origin: env("PUBLIC_ORIGIN") || SITE.origin,
});

Deno.serve(async (request) => {
  try {
    return await endpoint.handle(request);
  } catch (error) {
    console.error(
      "agent-mcp: unexpected failure",
      error instanceof Error ? error.name : typeof error,
    );
    return new Response(null, { status: 500 });
  }
});

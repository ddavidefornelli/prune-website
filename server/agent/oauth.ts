import { HTTP_STATUS } from "../../src/shared/api-routes.ts";
import { AGENT_MCP } from "../constants.ts";
import type { AgentAuthBackend } from "./mcp.ts";

/**
 * OAuth 2.1 for MCP clients, so connecting is "paste the URL, tap Allow":
 * discovery (RFC 9728 and RFC 8414), dynamic client registration (RFC 7591)
 * and the token endpoint, public clients with PKCE (S256) only. The consent
 * page is the website's /connect; the access token is an agent key that never
 * expires until it is removed in the menu.
 */
export class AgentOAuth {
  private readonly backend: AgentAuthBackend;
  readonly origin: string;

  constructor(backend: AgentAuthBackend, origin: string) {
    this.backend = backend;
    this.origin = origin;
  }

  /** The MCP server's address, as clients are told to use it. */
  get resource(): string {
    return `${this.origin}${AGENT_MCP.mcpPath}`;
  }

  get resourceMetadataUrl(): string {
    return `${this.origin}/.well-known/oauth-protected-resource${AGENT_MCP.mcpPath}`;
  }

  protectedResource(): Response {
    return json({
      resource: this.resource,
      authorization_servers: [this.origin],
      bearer_methods_supported: ["header"],
      scopes_supported: [AGENT_MCP.scope],
      resource_name: "prune",
    });
  }

  authorizationServer(): Response {
    return json({
      issuer: this.origin,
      authorization_endpoint: `${this.origin}${AGENT_MCP.authorizePath}`,
      token_endpoint: `${this.origin}${AGENT_MCP.tokenPath}`,
      registration_endpoint: `${this.origin}${AGENT_MCP.registerPath}`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [AGENT_MCP.scope],
    });
  }

  async register(request: Request): Promise<Response> {
    const body = await readBody(request);
    if (!body) return oauthError("invalid_client_metadata");
    const uris = body.redirect_uris;
    if (
      !Array.isArray(uris) ||
      !uris.length ||
      uris.length > AGENT_MCP.maxRedirectUris ||
      uris.some((uri) => typeof uri !== "string")
    )
      return oauthError("invalid_redirect_uri");
    const name =
      typeof body.client_name === "string"
        ? body.client_name
            .replace(CONTROL_CHARACTERS, "")
            .trim()
            .slice(0, AGENT_MCP.maxClientName)
        : "";
    const client = await this.backend.register(name, uris as string[]);
    if (!client) return oauthError("invalid_redirect_uri");
    return json(
      {
        ...client,
        grant_types: ["authorization_code"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: AGENT_MCP.scope,
      },
      201,
    );
  }

  async token(request: Request): Promise<Response> {
    const body = await readBody(request);
    if (!body) return oauthError("invalid_request");
    const field = (name: string) =>
      typeof body[name] === "string" ? (body[name] as string) : "";
    if (field("grant_type") !== "authorization_code")
      return oauthError("unsupported_grant_type");
    const [code, client, redirect, verifier] = [
      "code",
      "client_id",
      "redirect_uri",
      "code_verifier",
    ].map(field);
    if (!code || !client || !redirect || !verifier)
      return oauthError("invalid_request");
    const key = await this.backend.exchange(code, client, redirect, verifier);
    if (!key) return oauthError("invalid_grant");
    return json({
      access_token: key,
      token_type: "Bearer",
      scope: AGENT_MCP.scope,
    });
  }
}

/** Control characters (a NUL cannot even be stored). */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;

/** A form (as OAuth sends) or JSON body, small, as plain fields. */
async function readBody(
  request: Request,
): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (text.length > AGENT_MCP.maxBodyBytes) return null;
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/x-www-form-urlencoded"))
    return Object.fromEntries(new URLSearchParams(text));
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function json(body: unknown, status: number = HTTP_STATUS.ok): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

const oauthError = (error: string) => json({ error }, HTTP_STATUS.badRequest);

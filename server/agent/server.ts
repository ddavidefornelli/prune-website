import { HTTP_STATUS } from "../../src/shared/api-routes.ts";
import {
  AgentMcpEndpoint,
  type AgentAuthBackend,
  type AgentBackend,
} from "./mcp.ts";
import { AgentOAuth } from "./oauth.ts";

/** CORS for browser-based MCP clients: bearer keys, never cookies. */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id",
  "Access-Control-Expose-Headers": "WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
} as const;

export interface AgentServerDependencies {
  backend: AgentBackend & AgentAuthBackend;
  /** The website's origin, where /mcp and the OAuth paths are served. */
  origin: string;
  now?: () => number;
}

/**
 * Everything the agent-mcp function serves, reached as
 * https://www.prune.win/mcp, /.well-known/oauth-*, /oauth/* (proxied by the
 * website's host) or straight at /functions/v1/agent-mcp/….
 */
export class AgentServer {
  private readonly mcp: AgentMcpEndpoint;
  private readonly oauth: AgentOAuth;

  constructor(dependencies: AgentServerDependencies) {
    this.oauth = new AgentOAuth(dependencies.backend, dependencies.origin);
    this.mcp = new AgentMcpEndpoint({
      backend: dependencies.backend,
      now: dependencies.now,
      resourceMetadata: this.oauth.resourceMetadataUrl,
    });
  }

  /** The path below the function: "/agent-mcp/oauth/token" → "/oauth/token". */
  static route(pathname: string): string {
    const below = pathname.replace(/^.*?\/agent-mcp(?=\/|$)/, "");
    const path = below.replace(/\/+$/, "");
    return path === "/mcp" ? "" : path;
  }

  async handle(request: Request): Promise<Response> {
    if (request.method === "OPTIONS")
      return new Response(null, {
        status: HTTP_STATUS.noContent,
        headers: CORS,
      });
    const response = await this.dispatch(
      request,
      AgentServer.route(new URL(request.url).pathname),
    );
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(CORS)) headers.set(name, value);
    return new Response(response.body, { status: response.status, headers });
  }

  private dispatch(
    request: Request,
    path: string,
  ): Promise<Response> | Response {
    const get = request.method === "GET";
    const post = request.method === "POST";
    if (path === "") return this.mcp.handle(request);
    if (/^\/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(path) && get)
      return this.oauth.protectedResource();
    if (
      /^\/\.well-known\/(oauth-authorization-server|openid-configuration)(\/mcp)?$/.test(
        path,
      ) &&
      get
    )
      return this.oauth.authorizationServer();
    if (path === "/oauth/register" && post) return this.oauth.register(request);
    if (path === "/oauth/token" && post) return this.oauth.token(request);
    return new Response(null, { status: HTTP_STATUS.notFound });
  }
}

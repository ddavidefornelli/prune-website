import { SITE } from "../shared/site.ts";

/** People's own AI agents (see server/agent/ and planner_agents). */
export const AGENTS = {
  /** The MCP server, on the website (proxied to the agent-mcp function). */
  mcpPath: "/mcp",
  /** The name MCP clients list the server under. */
  serverName: "prune",
  defaultName: "Agent",
  /** Mirrors planner_agents' limits. */
  nameLength: 40,
  max: 10,
  copiedMs: 1500,
  /** What planner_agent_register issues, and a base64url SHA-256 (PKCE S256). */
  clientPattern: /^prune-[0-9a-f]{32}$/,
  challengePattern: /^[A-Za-z0-9_-]{43}$/,
} as const;

/** The one address every agent adds: it signs in with "Allow" on its own. */
export const MCP_URL = `${SITE.origin}${AGENTS.mcpPath}`;

/** How to add prune in each app: one step, or one button. */
export interface AgentApp {
  id: string;
  name: string;
  /** What to do there, after copying the address; null when the button does it all. */
  steps: string | null;
  /** Opens the app (or adds prune to it). */
  action?: { label: string; href: string };
  /** A command to copy instead of the address. */
  command?: string;
}

export const AGENT_APPS: readonly AgentApp[] = [
  {
    id: "claude",
    name: "Claude",
    steps: "Settings → Connectors → Add custom connector. Paste the address.",
    action: {
      label: "Open Claude",
      href: "https://claude.ai/settings/connectors",
    },
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    steps: "Settings → Apps & Connectors → Create. Paste the address.",
    action: {
      label: "Open ChatGPT",
      href: "https://chatgpt.com/#settings/Connectors",
    },
  },
  {
    id: "cursor",
    name: "Cursor",
    steps: null,
    action: {
      label: "Add to Cursor",
      href: `cursor://anysphere.cursor-deeplink/mcp/install?name=${AGENTS.serverName}&config=${btoa(JSON.stringify({ url: MCP_URL }))}`,
    },
  },
  {
    id: "vscode",
    name: "VS Code",
    steps: null,
    action: {
      label: "Add to VS Code",
      href: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: AGENTS.serverName, type: "http", url: MCP_URL }))}`,
    },
  },
  {
    id: "claude-code",
    name: "Claude Code",
    steps: "Run this, then /mcp to sign in.",
    command: `claude mcp add --transport http ${AGENTS.serverName} ${MCP_URL}`,
  },
];

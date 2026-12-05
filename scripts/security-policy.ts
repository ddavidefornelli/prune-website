import { createHash } from "node:crypto";
import { hasMarketingTracker } from "./tracking-policy.ts";
import {
  GOOGLE_SIGN_IN,
  POSTHOG,
  PRODUCTION_ORIGINS,
} from "../src/shared/site.ts";
import {
  ERROR_LOG_PATH,
  REALTIME,
  SUPABASE_ROUTES,
} from "../src/shared/api-routes.ts";

/** Every path that answers with the app's one HTML document. */
export const DOCUMENT_ROUTES = {
  /** Vercel route source for documents that must never be cached: "/", /index.html, /login, /privacy and /about. */
  noStore: "^/(?:index\\.html|login/?|connect/?|privacy/?|about/?)?$",
  /** Vercel route source rewritten to /index.html: sign-in's return and an AI agent's "Allow" page. */
  rewrite: "^/(?:login|connect)/?$",
  /** Vercel route source for the terms and privacy page, served as its own static document. */
  privacy: "^/privacy/?$",
  /** The privacy page's file: index.html with the notice as static text. */
  privacyFile: "/privacy.html",
  /** Vercel route source for the public about page (the OAuth consent screen's home page). */
  about: "^/about/?$",
  /** The about page's file: index.html with what prune is as static text. */
  aboutFile: "/about.html",
  /** The aliases hosted checks fetch besides "/". */
  aliases: ["/login", "/login/", "/privacy", "/privacy/", "/about", "/about/", "/index.html"],
} as const;

/**
 * The website's paths for AI agents (MCP and its OAuth), proxied to the
 * agent-mcp Edge Function so agents add https://www.prune.win/mcp. The only
 * routes that leave the deployment; the checker allows exactly these.
 */
export const AGENT_PROXY = {
  functionPath: "/functions/v1/agent-mcp",
  routes: (backend: string): { src: string; dest: string }[] => [
    { src: "^/mcp/?$", dest: `${backend}${AGENT_PROXY.functionPath}` },
    {
      src: "^/\\.well-known/(oauth-protected-resource|oauth-authorization-server|openid-configuration)(/mcp)?/?$",
      dest: `${backend}${AGENT_PROXY.functionPath}/.well-known/$1$2`,
    },
    { src: "^/oauth/(register|token)/?$", dest: `${backend}${AGENT_PROXY.functionPath}/oauth/$1` },
  ],
} as const;

/**
 * Built scripts and styles are named by their content hash, so browsers may
 * keep them for a year without asking again: a new build has new names.
 */
export const IMMUTABLE_ASSETS = {
  route: "^/assets/[A-Za-z0-9_.-]+\\.(?:js|css)$",
  cacheControl: "public, max-age=31536000, immutable",
} as const;

// Deliberately no origin-wide allowlist: do not permit other Storage buckets,
// arbitrary RPCs, other Edge Functions, Realtime or another Supabase tenant.
// The space-files routes end in "/": CSP matches them as prefixes.
export const API_PATHS = Object.values(SUPABASE_ROUTES);

// Exceptions for managed (non-SRI-pinned) analytics scripts.
export const ANALYTICS_ORIGINS = PRODUCTION_ORIGINS;
export const ANALYTICS_SCRIPTS = ANALYTICS_ORIGINS.map(
  (origin) => `${origin}/_vercel/insights/script.js`,
);
export const ANALYTICS_CONNECTIONS = ANALYTICS_ORIGINS.map(
  (origin) => `${origin}/_vercel/insights/`,
);
// Exact same-domain error relay path, so reports work when Supabase is blocked.
export const ERROR_LOG_CONNECTIONS = PRODUCTION_ORIGINS.map(
  (origin) => `${origin}${ERROR_LOG_PATH}`,
);
// PostHog (EU cloud) loads only after cookie consent. The API host receives
// events; the assets host serves the library, remote config and the lazily
// loaded recorder, by fetch and by script. Exact origins, no wildcard.
export const POSTHOG_SCRIPTS = [POSTHOG.assetsHost];
export const POSTHOG_CONNECTIONS = [POSTHOG.apiHost, POSTHOG.assetsHost];
// Google's sign-in prompt for visitors who are not signed in: its script by
// exact path, its stylesheet, and its frame and calls under /gsi/ only.
export const GOOGLE_SIGN_IN_SCRIPTS = [GOOGLE_SIGN_IN.library];

// The service worker (notifications only) and the web app manifest, by exact
// path: never 'self', which would include /api/.
export const WORKER_SOURCES = PRODUCTION_ORIGINS.map(
  (origin) => `${origin}/sw.js`,
);
export const MANIFEST_SOURCES = PRODUCTION_ORIGINS.map(
  (origin) => `${origin}/manifest.webmanifest`,
);

export function integrity(content: string | Uint8Array): string {
  return `sha384-${createHash("sha384").update(content).digest("base64")}`;
}

/** The shared list's Realtime WebSocket (see src/cloud/realtime.ts). */
export function realtimeSocket(apiOrigin: string): string {
  return `${apiOrigin.replace(/^https:/, "wss:")}${REALTIME.socketPath}`;
}

export function securityHeaders(
  apiOrigin: string,
  scriptHashes: string[],
): Record<string, string> {
  const url = new URL(apiOrigin);
  if (url.protocol !== "https:" || url.origin !== apiOrigin) {
    throw new Error("Production CSP requires an exact HTTPS Supabase origin.");
  }
  if (
    !scriptHashes.length ||
    scriptHashes.some((hash) => !/^sha384-[A-Za-z0-9+/]{64}$/.test(hash))
  ) {
    throw new Error(
      "Production CSP requires SHA-384 hashes for the built scripts.",
    );
  }
  const policy = [
    "default-src 'none'",
    // App scripts remain hash-pinned; managed analytics sources are explicit exceptions.
    `script-src ${[...new Set(scriptHashes)].map((hash) => `'${hash}'`).join(" ")} ${[...ANALYTICS_SCRIPTS, ...POSTHOG_SCRIPTS, ...GOOGLE_SIGN_IN_SCRIPTS].join(" ")}`,
    "script-src-attr 'none'",
    `style-src 'self' ${GOOGLE_SIGN_IN.style}`,
    "style-src-attr 'none'",
    `connect-src ${[...API_PATHS.map((path) => `${apiOrigin}${path}`), realtimeSocket(apiOrigin), ...ERROR_LOG_CONNECTIONS, ...ANALYTICS_CONNECTIONS, ...POSTHOG_CONNECTIONS, GOOGLE_SIGN_IN.connections].join(" ")}`,
    // blob: only for previews of space files: URLs the app makes from bytes it
    // downloaded. Never framed; the one opened (a PDF) is retyped first, so an
    // uploaded HTML file can never run as this site.
    "img-src 'self' blob:",
    "font-src 'self'",
    `manifest-src ${MANIFEST_SOURCES.join(" ")}`,
    "media-src blob:",
    "object-src 'none'",
    "child-src 'none'",
    `frame-src ${GOOGLE_SIGN_IN.frames}`,
    `worker-src ${WORKER_SOURCES.join(" ")}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
  return {
    "Content-Security-Policy": policy,
    "Strict-Transport-Security": "max-age=31536000",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-DNS-Prefetch-Control": "off",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()",
    "X-Frame-Options": "DENY",
  };
}

// This is a strict contract for generated build tags, not an HTML sanitizer.
// Reject duplicate/unknown attributes instead of guessing how a browser parses
// them (e.g. data-src must never be mistaken for src).
function assetAttributes(
  tag: string,
  element: "script" | "link",
): Map<string, string> {
  const opening = new RegExp(`^<${element}\\b([^>]*)>`, "i").exec(tag);
  if (!opening) throw new Error("Unexpected HTML asset tag.");
  const raw = opening[1]!.replace(/\s*\/$/, "");
  const attributes = new Map<string, string>();
  const pattern = /\s+([a-z][a-z0-9-]*)(?:="([^"<>]*)")?/gi;
  const allowed = new Set(
    element === "script"
      ? ["type", "src", "crossorigin", "integrity"]
      : ["rel", "href", "crossorigin", "integrity", "type", "sizes"],
  );
  let end = 0;
  for (const match of raw.matchAll(pattern)) {
    const name = match[1]!.toLowerCase();
    if (
      match.index !== end ||
      !allowed.has(name) ||
      attributes.has(name) ||
      (match[2] === undefined && name !== "crossorigin")
    ) {
      throw new Error("Unexpected or duplicate HTML asset attribute.");
    }
    attributes.set(name, match[2] ?? "");
    end = match.index + match[0].length;
  }
  if (
    raw.slice(end).trim() ||
    (attributes.has("crossorigin") &&
      !["", "anonymous"].includes(attributes.get("crossorigin")!))
  ) {
    throw new Error("Unexpected HTML asset attributes or credential mode.");
  }
  return attributes;
}

/** The one non-executable inline script allowed: schema.org JSON-LD. */
const STRUCTURED_DATA =
  /^<script type="application\/ld\+json">([\s\S]*)<\/script>$/;

/**
 * Whether a script tag is an allowed schema.org data block: exactly this
 * opening tag, a JSON object (or array of objects) body and no "<". Browsers never execute it, so
 * CSP does not govern it. Shared by the build and the deployment checker.
 */
export function isStructuredData(tag: string): boolean {
  const body = STRUCTURED_DATA.exec(tag)?.[1];
  if (body === undefined || body.includes("<")) return false;
  try {
    const parsed: unknown = JSON.parse(body);
    const isObject = (value: unknown) =>
      typeof value === "object" && value !== null && !Array.isArray(value);
    // JSON-LD allows a top-level object or an array of objects.
    return Array.isArray(parsed)
      ? parsed.length > 0 && parsed.every(isObject)
      : isObject(parsed);
  } catch {
    return false;
  }
}

/** Harden Vite's final HTML, or revalidate the exact artifact before packaging. */
export function hardenHtml(
  html: string,
  assets: Map<string, string | Uint8Array>,
  apiOrigin: string,
  { verify = false }: { verify?: boolean } = {},
): { html: string; headers: Record<string, string> } {
  if (hasMarketingTracker(html))
    throw new Error("Marketing tracker integration in production HTML.");
  for (const [path, content] of assets) {
    if (
      /\.(?:[cm]?js|css|html|json)$/i.test(path) &&
      hasMarketingTracker(
        typeof content === "string"
          ? content
          : new TextDecoder().decode(content),
      )
    ) {
      throw new Error(`Marketing tracker integration in built asset: ${path}`);
    }
  }
  const hashes: string[] = [];
  const assetIntegrity = (tag: string, element: "script" | "link"): string => {
    const attributes = assetAttributes(tag, element);
    const script = element === "script";
    const path = attributes.get(script ? "src" : "href");
    const content =
      path &&
      /^\/assets\/[A-Za-z0-9_.-]+\.(?:js|css)$/.test(path) &&
      assets.get(path.slice(1));
    if (
      !content ||
      !path?.endsWith(script ? ".js" : ".css") ||
      attributes.get(script ? "type" : "rel") !==
        (script ? "module" : "stylesheet")
    ) {
      throw new Error("Cannot integrity-pin an unexpected HTML asset.");
    }
    const hash = integrity(content);
    if (
      verify
        ? attributes.get("integrity") !== hash
        : attributes.has("integrity")
    ) {
      throw new Error("Missing, unexpected or mismatched asset integrity.");
    }
    return hash;
  };
  let structuredData = 0;
  html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, (tag) => {
    if (isStructuredData(tag)) {
      if (++structuredData > 1)
        throw new Error(
          "Production HTML may contain one structured data block.",
        );
      return tag;
    }
    if (!/^<script\b[^>]*\btype="module"[^>]*>\s*<\/script>$/i.test(tag)) {
      throw new Error(
        "Production HTML may contain only external module entry scripts.",
      );
    }
    const hash = assetIntegrity(tag, "script");
    hashes.push(hash);
    return verify
      ? tag
      : tag.replace(/^<script\b/i, `<script integrity="${hash}"`);
  });
  html = html.replace(/<link\b[^>]*>/gi, (tag) => {
    const attributes = assetAttributes(tag, "link");
    if (attributes.get("rel") !== "stylesheet") {
      // Only non-executable, same-origin icon and manifest metadata is expected alongside
      // styles. Do not silently miss a differently quoted/encoded stylesheet,
      // module preload or a newly introduced resource hint.
      if (
        !["icon", "apple-touch-icon", "manifest"].includes(
          attributes.get("rel") ?? "",
        ) ||
        !/^\/(?!\/)[A-Za-z0-9_./-]+$/.test(attributes.get("href") ?? "")
      ) {
        throw new Error("Unexpected production HTML link.");
      }
      return tag;
    }
    const hash = assetIntegrity(tag, "link");
    return verify ? tag : tag.replace(/^<link\b/i, `<link integrity="${hash}"`);
  });
  if (
    (html.match(/<script\b/gi) ?? []).length !==
      hashes.length + structuredData ||
    /<style\b|<base\b|\s(?:style|on\w+)\s*=/i.test(html)
  ) {
    throw new Error("Unexpected inline executable content in production HTML.");
  }
  const headers = securityHeaders(apiOrigin, hashes);
  // frame-ancestors is HTTP-only. The upgrade directive stays in HTTPS response
  // headers, not meta, so the same artifact also works on HTTP loopback preview.
  // Other restrictions provide a meta fallback, not a substitute for headers.
  const metaPolicy = headers["Content-Security-Policy"]!.replace(
    "; frame-ancestors 'none'",
    "",
  ).replace("; upgrade-insecure-requests", "");
  const meta = `<meta http-equiv="Content-Security-Policy" content="${metaPolicy}" />`;
  const policies =
    html.match(
      /<meta\b[^>]*\bhttp-equiv\s*=\s*["']?Content-Security-Policy\b[^>]*>/gi,
    ) ?? [];
  if (!html.includes("<head>")) throw new Error("Production HTML has no head.");
  if (verify) {
    if (
      policies.length !== 1 ||
      policies[0] !== meta ||
      html.indexOf(meta) > html.search(/<script\b/i)
    ) {
      throw new Error(
        "HTML meta policy does not match its HTTP security policy.",
      );
    }
  } else {
    if (policies.length)
      throw new Error(
        "Production CSP must be generated, not supplied by the source HTML.",
      );
    html = html.replace("<head>", `<head>\n    ${meta}`);
  }
  return { html, headers };
}

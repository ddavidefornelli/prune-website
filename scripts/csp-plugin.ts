import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import {
  HOME_PAGE_HTML,
  policyPageHtml,
} from "../src/shared/privacy-policy.ts";
import { aboutPageHtml } from "../src/shared/about-page.ts";
import { DOCUMENT_ROUTES, hardenHtml } from "./security-policy.ts";

const DOCUMENT = new RegExp(DOCUMENT_ROUTES.noStore);
const PRIVACY = new RegExp(DOCUMENT_ROUTES.privacy);
const ABOUT = new RegExp(DOCUMENT_ROUTES.about);
const ROOT = '<div id="root"></div>';

/**
 * Puts readable text inside the app's root, for visitors and checkers that do
 * not run JavaScript (Google's app verification reads the raw HTML). The app
 * clears it when it starts. Scripts and headers stay exactly as hardened.
 */
function withStaticText(html: string, text: string): string {
  if (html.split(ROOT).length !== 2)
    throw new Error("Production HTML must have exactly one empty app root.");
  return html.replace(ROOT, () => `<div id="root">${text}</div>`);
}

export function productionCsp(apiOrigin: string | null): Plugin {
  return {
    name: "production-csp",
    apply: (_config, { command, isPreview }) =>
      command === "build" || !!isPreview,
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        if (!apiOrigin)
          throw new Error("Production CSP requires a configured backend.");
        const entry = bundle["index.html"];
        if (!entry || entry.type !== "asset")
          throw new Error("Production HTML is missing.");
        const assets = new Map<string, string | Uint8Array>();
        for (const [name, output] of Object.entries(bundle)) {
          if (output.type === "chunk") {
            // Hash-only CSP does not delegate trust to module loaders. Review
            // code splitting/import integrity before introducing more chunks.
            if (output.imports.length || output.dynamicImports.length) {
              throw new Error(
                "Hash-locked CSP requires a self-contained JavaScript bundle.",
              );
            }
            assets.set(name, output.code);
          } else {
            assets.set(name, output.source);
          }
        }
        const html =
          typeof entry.source === "string"
            ? entry.source
            : new TextDecoder().decode(entry.source);
        const hardened = hardenHtml(html, assets, apiOrigin);
        entry.source = withStaticText(hardened.html, HOME_PAGE_HTML);
        this.emitFile({
          type: "asset",
          fileName: DOCUMENT_ROUTES.privacyFile.slice(1),
          source: withStaticText(
            hardened.html,
            policyPageHtml(
              readFileSync(new URL("../PRIVACY.md", import.meta.url), "utf8"),
            ),
          ),
        });
        this.emitFile({
          type: "asset",
          fileName: DOCUMENT_ROUTES.aboutFile.slice(1),
          source: withStaticText(hardened.html, aboutPageHtml()),
        });
        this.emitFile({
          type: "asset",
          fileName: "security-headers.json",
          source: JSON.stringify(hardened.headers, null, 2),
        });
      },
    },
    configurePreviewServer(server) {
      // Use the artifact, never the current environment: hashes and headers
      // must always describe the exact bytes being served.
      const headers = JSON.parse(
        readFileSync(
          resolve(
            server.config.root,
            server.config.build.outDir,
            "security-headers.json",
          ),
          "utf8",
        ),
      );
      // HTTP loopback preview has no TLS listener. In particular, WebKit would
      // upgrade its local assets to HTTPS and make the preview unusable.
      if (!server.config.preview.https) {
        headers["Content-Security-Policy"] = headers[
          "Content-Security-Policy"
        ].replace("; upgrade-insecure-requests", "");
      }
      const outDir = resolve(server.config.root, server.config.build.outDir);
      const html = readFileSync(resolve(outDir, "index.html"));
      const privacyHtml = readFileSync(
        resolve(outDir, DOCUMENT_ROUTES.privacyFile.slice(1)),
      );
      const aboutHtml = readFileSync(
        resolve(outDir, DOCUMENT_ROUTES.aboutFile.slice(1)),
      );
      server.middlewares.use((request, response, next) => {
        for (const [name, value] of Object.entries(headers))
          response.setHeader(name, String(value));
        const path = request.url?.split("?")[0] ?? "/";
        if (
          ["GET", "HEAD"].includes(request.method ?? "") &&
          DOCUMENT.test(path)
        ) {
          // Serve the exact document ourselves: Vite's HTML middleware would
          // overwrite Cache-Control with no-cache rather than no-store.
          response.setHeader("Cache-Control", "no-store");
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          const page = PRIVACY.test(path)
            ? privacyHtml
            : ABOUT.test(path)
              ? aboutHtml
              : html;
          response.end(request.method === "HEAD" ? undefined : page);
          return;
        }
        next();
      });
    },
  };
}

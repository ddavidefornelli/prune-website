/**
 * The terms and privacy notice (PRIVACY.md), parsed once for the in-app
 * dialog and the /privacy page, and rendered to plain HTML at build time so
 * the page reads the same without JavaScript.
 */

export type PolicyBlock =
  | { kind: "heading" | "paragraph"; text: string }
  | { kind: "list"; items: string[] };

export interface Policy {
  blocks: PolicyBlock[];
  /** Operator details are still to be filled in. */
  draft: boolean;
}

/** Deliberately limited Markdown, rendered as text; never interpret raw HTML. */
export function parsePolicy(source: string): Policy {
  const blocks: PolicyBlock[] = [];
  let paragraph: string[] = [];
  let list: string[] | undefined;
  const flush = () => {
    if (paragraph.length)
      blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
    paragraph = [];
  };
  for (const line of source.split(/\r?\n/)) {
    if (line.startsWith("# ")) continue;
    if (!line.trim()) {
      flush();
      list = undefined;
    } else if (line.startsWith("## ")) {
      flush();
      list = undefined;
      blocks.push({ kind: "heading", text: line.slice(3) });
    } else if (line.startsWith("- ")) {
      flush();
      if (!list) {
        list = [];
        blocks.push({ kind: "list", items: list });
      }
      list.push(line.slice(2));
    } else {
      list = undefined;
      paragraph.push(line);
    }
  }
  flush();
  return {
    blocks,
    draft: source.includes("[TO COMPLETE:") || /^Status: Draft\b/m.test(source),
  };
}

export const DRAFT_WARNING =
  "Draft policy. Operator details and deployed services still require review before public release.";

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** The /privacy page as static HTML, in the same markup the app renders. */
export function policyPageHtml(source: string): string {
  const policy = parsePolicy(source);
  const blocks = policy.blocks.map((block) =>
    block.kind === "list"
      ? `<ul>${block.items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`
      : block.kind === "heading"
        ? `<h3>${escapeHtml(block.text)}</h3>`
        : `<p>${escapeHtml(block.text)}</p>`,
  );
  return [
    '<main class="privacy-page">',
    '<header class="privacy-page-header"><h1>Terms &amp; Privacy</h1><a href="/">Open prune</a></header>',
    policy.draft
      ? `<p class="privacy-template-warning">${escapeHtml(DRAFT_WARNING)}</p>`
      : "",
    `<article class="privacy-policy-content" aria-label="Full terms and privacy policy">${blocks.join("")}</article>`,
    "</main>",
  ].join("");
}

/** The home page before the app starts: what prune is, and where its terms are. */
export const HOME_PAGE_HTML = [
  '<main class="static-home">',
  "<h1>prune</h1>",
  "<p>A minimal to-do list with no sign-up: open it and type. Your list is saved in your browser and backed up, and you can plan tasks on a calendar.</p>",
  "<p>Sign in with Google or an emailed code only to share a list with other people.</p>",
  '<p><a href="/about">About prune</a> · <a href="/privacy">Terms &amp; Privacy</a></p>',
  "</main>",
].join("");

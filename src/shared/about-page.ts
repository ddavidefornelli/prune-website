/**
 * prune.win/about: what prune is, for people and for Google's OAuth review,
 * which needs a public home page that names the app and says what it does.
 * One source for the static HTML (served before JavaScript) and the app.
 */

export const APP_NAME = "prune";

export const ABOUT_PATH = /^\/about\/?$/;

export type AboutSection = { heading: string; paragraphs: readonly string[] };

export const ABOUT_INTRO =
  "prune is a minimal to-do list. Open it and type: no sign-up, no account needed.";

export const ABOUT_FEATURES: readonly string[] = [
  "Keep a list of tasks, saved in your browser and backed up.",
  "Plan tasks on a calendar and get a reminder when they start.",
  "Keep files and folders next to your tasks.",
  "Share a list with other people and work on it together in real time.",
  "Let an AI agent you trust read and add tasks for you.",
];

export const ABOUT_SECTIONS: readonly AboutSection[] = [
  {
    heading: "Sign in with Google",
    paragraphs: [
      "You only sign in to share a list, so prune knows who is in it. You can use Google or a six-digit code sent by email.",
      "From your Google account prune receives only your name, email address and profile picture, to show who each shared task belongs to. It does not read your Gmail, Drive, Calendar or contacts, and it does not sell your data.",
    ],
  },
];

const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The /about page as static HTML, in the same markup the app renders. */
export function aboutPageHtml(): string {
  return [
    '<main class="privacy-page about-page">',
    `<header class="privacy-page-header"><h1>${APP_NAME}</h1><a href="/">Open prune</a></header>`,
    '<article class="privacy-policy-content">',
    `<p>${escapeHtml(ABOUT_INTRO)}</p>`,
    `<ul>${ABOUT_FEATURES.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`,
    ...ABOUT_SECTIONS.map(
      (section) =>
        `<h3>${escapeHtml(section.heading)}</h3>${section.paragraphs
          .map((text) => `<p>${escapeHtml(text)}</p>`)
          .join("")}`,
    ),
    '<p><a href="/privacy">Terms &amp; Privacy</a></p>',
    "</article>",
    "</main>",
  ].join("");
}

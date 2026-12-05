import { For } from "solid-js";
import {
  ABOUT_FEATURES,
  ABOUT_INTRO,
  ABOUT_SECTIONS,
  APP_NAME,
} from "../shared/about-page";

/** prune.win/about: what prune is and why it may ask for Google sign-in. */
export function AboutPage() {
  document.title = "About · prune";
  return (
    <main class="privacy-page about-page">
      <header class="privacy-page-header">
        <h1>{APP_NAME}</h1>
        <a href="/">Open prune</a>
      </header>
      <article class="privacy-policy-content">
        <p>{ABOUT_INTRO}</p>
        <ul>
          <For each={ABOUT_FEATURES}>{(item) => <li>{item}</li>}</For>
        </ul>
        <For each={ABOUT_SECTIONS}>
          {(section) => (
            <>
              <h3>{section.heading}</h3>
              <For each={section.paragraphs}>{(text) => <p>{text}</p>}</For>
            </>
          )}
        </For>
        <p>
          <a href="/privacy">Terms & Privacy</a>
        </p>
      </article>
    </main>
  );
}

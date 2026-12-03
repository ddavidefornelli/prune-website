import { createSignal, createUniqueId, For, Show } from "solid-js";
import policy from "../../PRIVACY.md?raw";
import {
  DRAFT_WARNING,
  type Policy,
  parsePolicy,
} from "../shared/privacy-policy";
import { Dialog } from "./Dialog";

let parsed: Policy | undefined;
/**
 * Parsed the first time someone opens it, not on every page load. The one
 * reference to the text keeps the bundle from carrying copies of it.
 */
const loadPolicy = (): Policy => (parsed ??= parsePolicy(policy));

/** The notice itself: the draft warning, then the text. */
function PolicyText() {
  return (
    <>
      <Show when={loadPolicy().draft}>
        <p class="privacy-template-warning">{DRAFT_WARNING}</p>
      </Show>
      <article
        class="privacy-policy-content"
        tabIndex={0}
        aria-label="Full terms and privacy policy"
      >
        <For each={loadPolicy().blocks}>
          {(block) =>
            block.kind === "list" ? (
              <ul>
                <For each={block.items}>{(item) => <li>{item}</li>}</For>
              </ul>
            ) : block.kind === "heading" ? (
              <h3>{block.text}</h3>
            ) : (
              <p>{block.text}</p>
            )
          }
        </For>
      </article>
    </>
  );
}

/** prune.win/privacy: the same notice as a page anyone can link to. */
export const PRIVACY_PATH = /^\/privacy\/?$/;

export function PrivacyPage() {
  document.title = "Terms & Privacy · prune";
  return (
    <main class="privacy-page">
      <header class="privacy-page-header">
        <h1>Terms & Privacy</h1>
        <a href="/">Open prune</a>
      </header>
      <PolicyText />
    </main>
  );
}

export function PrivacyPolicyButton(props: { label?: string }) {
  const [open, setOpen] = createSignal(false);
  const titleId = createUniqueId();
  return (
    <>
      <button
        type="button"
        class="privacy-policy-button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {props.label ?? "Terms & Privacy"}
      </button>
      <Show when={open()}>
        <Dialog
          class="privacy-dialog"
          aria-labelledby={titleId}
          onDismiss={() => setOpen(false)}
          initialFocus={(dialog) =>
            dialog.querySelector<HTMLButtonElement>("button")?.focus()
          }
        >
          <header class="privacy-dialog-header">
            <h2 id={titleId}>Terms & Privacy</h2>
            <button type="button" onClick={() => setOpen(false)}>
              Close privacy policy
            </button>
          </header>
          <PolicyText />
        </Dialog>
      </Show>
    </>
  );
}

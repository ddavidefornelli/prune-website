import { createSignal, For, Show } from "solid-js";
import { Dialog } from "../../components/Dialog";
import { PrivacyPolicyButton } from "../../components/PrivacyPolicyButton";
import type { AgentState, NewAgent } from "../agent-state";
import { AGENT_APPS, AGENTS, MCP_URL } from "../constants";

/** AI agents: add prune to Claude, ChatGPT, Cursor… with one address. */
export function AgentSheet(props: { agents: AgentState }) {
  return (
    <Show when={props.agents.open()}>
      <Dialog
        class="sheet"
        aria-label="AI agents"
        onDismiss={() => props.agents.close()}
        onClick={(event) => {
          if (event.target === event.currentTarget) props.agents.close();
        }}
        initialFocus={(dialog) =>
          dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus() ??
          dialog.querySelector<HTMLButtonElement>(".sheet-close")?.focus()
        }
      >
        <div class="sheet-body">
          <header class="sheet-header">
            <button
              type="button"
              class="sheet-close"
              aria-label="Close"
              onClick={() => props.agents.close()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 7l10 10M17 7L7 17" />
              </svg>
            </button>
          </header>
          <Show
            when={props.agents.made()}
            fallback={<Overview agents={props.agents} />}
          >
            {(made) => <NewKey agents={props.agents} made={made()} />}
          </Show>
          <Show when={props.agents.error()}>
            <p class="error" role="alert">
              {props.agents.error()}
            </p>
          </Show>
        </div>
      </Dialog>
    </Show>
  );
}

const used = (at: number | null) =>
  at === null
    ? "Not used yet"
    : `Used ${new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;

function Overview(props: { agents: AgentState }) {
  const [appId, setAppId] = createSignal(AGENT_APPS[0]!.id);
  const [manual, setManual] = createSignal(false);
  const app = () => AGENT_APPS.find((a) => a.id === appId()) ?? AGENT_APPS[0]!;
  return (
    <div class="agents">
      <h2>AI agents</h2>
      <p class="helper-note">Let your AI read and manage your tasks.</p>
      <div class="agent-apps" role="tablist" aria-label="App">
        <For each={AGENT_APPS}>
          {(item) => (
            <button
              type="button"
              role="tab"
              class="agent-app"
              aria-selected={item.id === appId()}
              onClick={() => setAppId(item.id)}
            >
              {item.name}
            </button>
          )}
        </For>
      </div>
      <div class="agent-how" role="tabpanel" aria-label={app().name}>
        <Show
          when={app().command}
          fallback={
            <Show when={app().steps}>
              <CopyField label="Address" value={MCP_URL} autofocus />
            </Show>
          }
        >
          {(command) => <CopyField label="Command" value={command()} />}
        </Show>
        <Show when={app().steps}>
          {(steps) => <p class="helper-note">{steps()}</p>}
        </Show>
        <Show when={app().action}>
          {(action) => (
            <a
              class="primary-button is-wide"
              href={action().href}
              target={action().href.startsWith("https:") ? "_blank" : undefined}
              rel="noopener noreferrer"
            >
              {action().label}
            </a>
          )}
        </Show>
      </div>
      <Show when={props.agents.agents().length}>
        <ul class="agent-list" aria-label="Connected">
          <For each={props.agents.agents()}>
            {(agent) => (
              <li class="person">
                <span class="person-text">
                  <span class="person-name">{agent.name}</span>
                  <span class="person-email">{used(agent.lastUsedAt)}</span>
                </span>
                <button
                  type="button"
                  class="text-button is-danger"
                  aria-label={`Remove ${agent.name}`}
                  disabled={props.agents.busy()}
                  onClick={() => void props.agents.revoke(agent.id)}
                >
                  Remove
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show
        when={manual()}
        fallback={
          <button
            type="button"
            class="text-button agent-other"
            onClick={() => setManual(true)}
          >
            Another app? Use a key
          </button>
        }
      >
        <KeyForm agents={props.agents} />
      </Show>
      <Show when={!props.agents.accepted}>
        <p class="share-terms">
          By connecting you accept the <PrivacyPolicyButton />.
        </p>
      </Show>
    </div>
  );
}

/** For apps without sign-in: a key to send as a bearer token. */
function KeyForm(props: { agents: AgentState }) {
  const [name, setName] = createSignal("");
  const full = () => props.agents.agents().length >= AGENTS.max;
  return (
    <form
      class="helper-field"
      onSubmit={(event) => {
        event.preventDefault();
        void props.agents.create(name()).then(() => setName(""));
      }}
    >
      <input
        data-autofocus=""
        aria-label="App name"
        placeholder="App name"
        maxLength={AGENTS.nameLength}
        enterkeyhint="go"
        value={name()}
        onInput={(event) => setName(event.currentTarget.value)}
      />
      <button
        type="submit"
        class="secondary-button"
        disabled={props.agents.busy() || full()}
      >
        Make key
      </button>
    </form>
  );
}

/** One value to paste, with its copy button. */
function CopyField(props: {
  label: string;
  value: string;
  autofocus?: boolean;
}) {
  const [copied, setCopied] = createSignal(false);
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(props.value);
    } catch {
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), AGENTS.copiedMs);
  }
  return (
    <label class="agent-field">
      <span>{props.label}</span>
      <span class="helper-field">
        <input
          readOnly
          value={props.value}
          onFocus={(event) => event.currentTarget.select()}
        />
        <button
          type="button"
          class="primary-button"
          data-autofocus={props.autofocus ? "" : undefined}
          aria-label={`Copy ${props.label}`}
          onClick={() => void copy()}
        >
          {copied() ? "Copied" : "Copy"}
        </button>
      </span>
    </label>
  );
}

/** A key just made by hand, shown once. */
function NewKey(props: { agents: AgentState; made: NewAgent }) {
  return (
    <div class="agents">
      <h2>{props.made.name}</h2>
      <p class="helper-note">
        Add the address as an MCP server and send the key as a header:
        Authorization: Bearer &lt;key&gt;. The key is shown only once.
      </p>
      <CopyField label="Address" value={MCP_URL} />
      <CopyField label="Key" value={props.made.key} autofocus />
      <button
        type="button"
        class="primary-button is-wide"
        onClick={() => props.agents.done()}
      >
        Done
      </button>
    </div>
  );
}

import {
  createEffect,
  createSignal,
  For,
  Match,
  on,
  Show,
  Switch,
} from "solid-js";
import { Dialog } from "../../components/Dialog";
import { SheetHeader } from "../../components/SheetHeader";
import { PrivacyPolicyButton } from "../../components/PrivacyPolicyButton";
import { SHARE, SPACES } from "../constants";
import { SpaceState } from "../space-state";
import type { ShareFlow, ShareState } from "../share-state";
import type { Person } from "../types";
import { SignInForm } from "./SignInForm";

/** Share: sign in, copy the link. Also where a link brings the person it was sent to. */
export function ShareSheet(props: { share: ShareState; spaces: SpaceState }) {
  return (
    <Show when={props.share.flow()}>
      {(flow) => (
        <Dialog
          class="sheet"
          aria-label={flow().step === "create" ? "New space" : "Share list"}
          onDismiss={() => props.share.close()}
          onClick={(event) => {
            if (event.target === event.currentTarget) props.share.close();
          }}
          initialFocus={(dialog) =>
            dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus() ??
            dialog.querySelector<HTMLButtonElement>(".sheet-close")?.focus()
          }
        >
          <div class="sheet-body">
            <SheetHeader onClose={() => props.share.close()}>
              <Show
                when={flow().step === "link"}
                fallback={
                  <Show when={title(flow())}>
                    {(text) => <h2 class="sheet-heading">{text()}</h2>}
                  </Show>
                }
              >
                <SpaceName share={props.share} spaces={props.spaces} />
              </Show>
            </SheetHeader>
            <Switch>
              <Match when={flow().step === "loading"}>
                <p class="helper-status" role="status">
                  <span class="helper-spinner" aria-hidden="true" />
                  One moment…
                </p>
              </Match>
              <Match when={flow().step === "sign_in" && flow()}>
                {(step) => (
                  <SignIn
                    share={props.share}
                    flow={step() as Extract<ShareFlow, { step: "sign_in" }>}
                  />
                )}
              </Match>
              <Match when={flow().step === "create"}>
                <Create share={props.share} />
              </Match>
              <Match when={flow().step === "start"}>
                <Start share={props.share} />
              </Match>
              <Match when={flow().step === "link"}>
                <Link share={props.share} spaces={props.spaces} />
              </Match>
            </Switch>
            <Show when={props.share.error()}>
              <p class="error" role="alert">
                {props.share.error()}
              </p>
            </Show>
          </div>
        </Dialog>
      )}
    </Show>
  );
}

/** The sheet's title; the link step's is the space's own name, editable. */
function title(flow: ShareFlow): string | null {
  switch (flow.step) {
    case "sign_in":
      return flow.joining ? "Join" : flow.creating ? "New space" : "Share";
    case "create":
      return "New space";
    case "start":
      return "Share";
    default:
      return null;
  }
}

function SignIn(props: {
  share: ShareState;
  flow: Extract<ShareFlow, { step: "sign_in" }>;
}) {
  return (
    <div class="sheet-stack">
      <Show when={props.flow.joining}>
        <p class="helper-note">Sign in to open the shared list.</p>
      </Show>
      <SignInForm
        busy={props.share.busy()}
        onGoogle={() => void props.share.google()}
        onSendCode={(email) => props.share.sendCode(email)}
        onVerify={(email, code) => void props.share.verifyCode(email, code)}
      />
      <p class="share-terms">
        By continuing you accept the <PrivacyPolicyButton />.
      </p>
    </div>
  );
}

/** A name, then one button: making a space, or sharing Personal. */
function NameForm(props: {
  share: ShareState;
  note?: string;
  action: string;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = createSignal("");
  return (
    <form
      class="sheet-stack"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit(name());
      }}
    >
      <Show when={props.note}>
        <p class="helper-note">{props.note}</p>
      </Show>
      <input
        class="sheet-input"
        data-autofocus=""
        aria-label="Name"
        placeholder={SPACES.groupName}
        maxLength={SPACES.nameLength}
        enterkeyhint="go"
        value={name()}
        onInput={(event) => setName(event.currentTarget.value)}
      />
      <button
        type="submit"
        class="primary-button is-wide"
        disabled={props.share.busy()}
      >
        {props.action}
      </button>
    </form>
  );
}

/** The + beside Spaces: a new, empty space under this name. */
function Create(props: { share: ShareState }) {
  return (
    <NameForm
      share={props.share}
      action="Create"
      onSubmit={(name) => void props.share.createSpace(name)}
    />
  );
}

/** Sharing Personal: what is in it becomes a new shared space, under this name. */
function Start(props: { share: ShareState }) {
  return (
    <NameForm
      share={props.share}
      note="Your tasks move to a new shared space."
      action="Create link"
      onSubmit={(name) => void props.share.create(name)}
    />
  );
}

/** The first letter of someone's name or email, for their round avatar. */
const initial = (person: Person) =>
  (person.name ?? person.email ?? "?").trim().charAt(0).toUpperCase() || "?";

/** The link step's title: the space's name, which anyone in it can change. */
function SpaceName(props: { share: ShareState; spaces: SpaceState }) {
  return (
    <Show
      when={props.spaces.open()?.kind === "group" && props.spaces.open()}
      fallback={
        <h2 class="sheet-heading">{SpaceState.label(props.spaces.open())}</h2>
      }
    >
      {(group) => (
        <input
          class="sheet-heading share-title"
          aria-label="Name"
          value={group().name}
          placeholder={SPACES.groupName}
          maxLength={SPACES.nameLength}
          enterkeyhint="done"
          onChange={(event) =>
            void props.share.rename(event.currentTarget.value)
          }
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      )}
    </Show>
  );
}

function Link(props: { share: ShareState; spaces: SpaceState }) {
  const [copied, setCopied] = createSignal(false);
  // Only when the browser will not copy: the link, to copy by hand.
  const [manual, setManual] = createSignal(false);
  const space = () => props.spaces.open();
  // Who is in it: on opening, and again whenever someone joins or leaves.
  createEffect(
    on(
      () => [space()?.id, space()?.people],
      () => void props.share.loadPeople(),
    ),
  );

  async function copy(): Promise<void> {
    if (!(await props.share.copy())) {
      setManual(true);
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), SHARE.copiedMs);
  }

  return (
    <div class="sheet-stack">
      <button
        type="button"
        class="primary-button is-wide"
        data-autofocus=""
        onClick={() => void copy()}
      >
        {copied() ? "Copied" : "Copy link"}
      </button>
      <Show when={manual()}>
        <input
          class="sheet-input share-link"
          readOnly
          aria-label="Link"
          value={props.share.link()}
          ref={(element) => queueMicrotask(() => element.select())}
          onFocus={(event) => event.currentTarget.select()}
        />
      </Show>
      <Show when={space()?.kind === "group" && space()}>
        {(group) => (
          <>
            <section class="share-people" aria-label="People">
              <p class="share-people-title">
                {group().people === 1
                  ? "Only you so far"
                  : `${group().people} people`}
              </p>
              <ul>
                <For each={props.share.people()}>
                  {(person) => (
                    <li class="person">
                      <span class="person-avatar" aria-hidden="true">
                        {initial(person)}
                      </span>
                      <span class="person-text">
                        <span class="person-name">
                          {person.name ?? person.email ?? "Someone"}
                          {person.you ? " (you)" : ""}
                        </span>
                        <Show when={person.name && person.email}>
                          <span class="person-email">{person.email}</span>
                        </Show>
                      </span>
                      <Show when={person.owner}>
                        <span class="person-role">Owner</span>
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
            </section>
            <button
              type="button"
              class="sheet-row is-danger"
              disabled={props.share.busy()}
              onClick={() => void props.share.leave()}
            >
              {group().owner ? "Delete space" : "Leave space"}
            </button>
          </>
        )}
      </Show>
    </div>
  );
}

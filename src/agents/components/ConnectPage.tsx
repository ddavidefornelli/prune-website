import { Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { AccountClient } from "../../cloud/account";
import { PrivacyPolicyButton } from "../../components/PrivacyPolicyButton";
import { SignInForm } from "../../tasks/components/SignInForm";
import { browserStorage } from "../../tasks/task-storage";
import { ConnectState } from "../connect-state";

/** The prune mark (scripts/brand/prune-mark.svg), in the text colour. */
const Mark = () => (
  <svg class="connect-mark" viewBox="0 0 100 100" aria-hidden="true">
    <path d="M50 24C71 24 83 42 81 61C79 80 64 90 48 88C30 86 18 72 19 55C20 37 32 24 50 24Z" />
    <path class="wordmark-cut" d="M51 30C43 46 43 68 50 84" />
    <path class="wordmark-stem" d="M50 25C50 18 53 12 59 8" />
  </svg>
);

/** https://www.prune.win/connect: where an AI app asks to manage the list. */
export function ConnectPage() {
  document.title = "Connect · prune";
  const client = new AccountClient({ storage: browserStorage() });
  onCleanup(() => void client.dispose());
  const state = new ConnectState(client, location.search);
  onMount(() => void state.start());

  return (
    <main class="connect-page">
      <section class="connect-card" aria-live="polite">
        <Mark />
        <Switch>
          <Match when={state.step().step === "loading"}>
            <p class="helper-status" role="status">
              <span class="helper-spinner" aria-hidden="true" />
              One moment…
            </p>
          </Match>
          <Match when={state.step().step === "invalid"}>
            <h1>Can't connect</h1>
            <p class="helper-note">Start connecting from the app again.</p>
            <a class="primary-button is-wide" href="/">
              Open prune
            </a>
          </Match>
          <Match when={state.step().step === "ask" && state.step()}>
            {(step) => {
              const name = () =>
                (step() as { name: string }).name || "This app";
              return (
                <>
                  <h1>Connect {name()}</h1>
                  <p class="helper-note">
                    {name()} will see and manage the tasks in all your spaces.
                  </p>
                  <button
                    type="button"
                    class="primary-button is-wide"
                    data-autofocus=""
                    disabled={state.busy()}
                    onClick={() => void state.allow()}
                  >
                    Allow
                  </button>
                  <button
                    type="button"
                    class="text-button"
                    onClick={() => state.cancel()}
                  >
                    Cancel
                  </button>
                </>
              );
            }}
          </Match>
          <Match when={state.step().step === "new" && state.step()}>
            {(step) => (
              <>
                <h1>Connect to prune</h1>
                <Show
                  when={(step() as { signIn: boolean }).signIn}
                  fallback={
                    <>
                      <p class="helper-note">
                        Your AI will keep your tasks in a new list.
                      </p>
                      <button
                        type="button"
                        class="primary-button is-wide"
                        disabled={state.busy()}
                        onClick={() => void state.allow()}
                      >
                        Allow
                      </button>
                      <button
                        type="button"
                        class="text-button"
                        onClick={() => state.showSignIn()}
                      >
                        Use the list from my other device
                      </button>
                    </>
                  }
                >
                  <p class="helper-note">Sign in to use your list.</p>
                  <SignInForm
                    busy={state.busy()}
                    onGoogle={() => void state.google()}
                    onSendCode={(email) => state.sendCode(email)}
                    onVerify={(email, code) =>
                      void state.verifyCode(email, code)
                    }
                  />
                </Show>
                <p class="share-terms">
                  By continuing you accept the <PrivacyPolicyButton />.
                </p>
              </>
            )}
          </Match>
          <Match when={state.step().step === "leaving"}>
            <p class="helper-status" role="status">
              <span class="helper-spinner" aria-hidden="true" />
              Going back…
            </p>
          </Match>
        </Switch>
        <Show when={state.error()}>
          <p class="error" role="alert">
            {state.error()}
          </p>
        </Show>
      </section>
    </main>
  );
}

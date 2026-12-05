import { ErrorBoundary, Match, Switch } from "solid-js";
import { ConnectState } from "./agents/connect-state";
import { ConnectPage } from "./agents/components/ConnectPage";
import { AboutPage } from "./components/AboutPage";
import { PRIVACY_PATH, PrivacyPage } from "./components/PrivacyPolicyButton";
import { Unsubscribe, UnsubscribeRequest } from "./components/Unsubscribe";
import { ABOUT_PATH } from "./shared/about-page";
import { TaskApp } from "./tasks/TaskApp";

export default function App() {
  const unsubscribe = UnsubscribeRequest.fromSearch(location.search);
  // Keep the token out of the address bar, history and any consented analytics.
  if (unsubscribe) history.replaceState(null, "", location.pathname);
  return (
    <ErrorBoundary
      fallback={
        <p class="error" role="alert">
          prune could not start. Reload to try again. Your tasks are still saved
          in this browser.
        </p>
      }
    >
      <Switch
        fallback={
          unsubscribe ? <Unsubscribe request={unsubscribe} /> : <TaskApp />
        }
      >
        <Match when={PRIVACY_PATH.test(location.pathname)}>
          <PrivacyPage />
        </Match>
        <Match when={ABOUT_PATH.test(location.pathname)}>
          <AboutPage />
        </Match>
        <Match when={ConnectState.path.test(location.pathname)}>
          <ConnectPage />
        </Match>
      </Switch>
    </ErrorBoundary>
  );
}

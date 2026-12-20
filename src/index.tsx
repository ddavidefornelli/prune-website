import { render } from "solid-js/web";
import { inject } from "@vercel/analytics";
import { PrivacyPreferences } from "./components/PrivacyPreferences";
import App from "./App";
import { ShareState } from "./tasks/share-state";
import { PRODUCTION_ORIGINS } from "./shared/site";
import { SmoothScroll } from "./smooth-scroll";
import { SmartPointer } from "./smart-pointer";
import "./styles/app.css";

const root = document.getElementById("root");
if (!root) throw new Error("The app root is missing.");

SmoothScroll.install();
SmartPointer.install();

// A shared list's link: its token leaves the address bar before anything records it.
ShareState.takeInvite();

// The page's static text is for readers without JavaScript; the app replaces it.
root.replaceChildren();
render(
  () => (
    <>
      <App />
      <PrivacyPreferences />
    </>
  ),
  root,
);

// Track production page views only, never auth query strings/fragments or task data.
if (import.meta.env.PROD && PRODUCTION_ORIGINS.includes(location.origin)) {
  inject({
    mode: "production",
    beforeSend: (event) => {
      const url = new URL(event.url);
      url.search = "";
      url.hash = "";
      return { ...event, url: url.toString() };
    },
  });
}

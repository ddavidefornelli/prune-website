import { analytics } from "../analytics";
import { GOOGLE_SIGN_IN } from "../shared/site.ts";
import { AccountClient } from "./account.ts";

/** The part of Google Identity Services this page uses. */
interface GoogleIdentity {
  initialize(options: {
    client_id: string;
    callback: (response: { credential?: string }) => void;
    nonce: string;
    context: "signin";
    auto_select: false;
    cancel_on_tap_outside: true;
    itp_support: true;
    use_fedcm_for_prompt: true;
  }): void;
  prompt(): void;
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleIdentity } };
  }
}

const ONE_TAP = {
  /** Random bytes in the nonce, before it is hex-encoded. */
  nonceBytes: 32,
} as const;

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Google's sign-in prompt (One Tap), top-right, for visitors who are not
 * signed in. Choosing an account signs this browser in with it and reloads as
 * that account, exactly as signing in from Share does. Off unless the build
 * has a Google client id.
 */
export class GoogleOneTap {
  private readonly clientId: string;

  private constructor(clientId: string) {
    this.clientId = clientId;
  }

  /** The build's client id, if it looks like one Google issued. */
  static configured(): GoogleOneTap | null {
    const id: unknown = import.meta.env.VITE_GOOGLE_CLIENT_ID;
    return typeof id === "string" && GOOGLE_SIGN_IN.clientId.test(id)
      ? new GoogleOneTap(id)
      : null;
  }

  /** Shows the prompt unless this browser is already signed in. Never throws. */
  static start(storage: Storage | null): void {
    const tap = GoogleOneTap.configured();
    if (!tap) return;
    const client = new AccountClient({ storage });
    const signedIn = client.signedInLocally();
    void client.dispose();
    if (signedIn) return;
    tap.show(storage).catch(() => {});
  }

  private async show(storage: Storage | null): Promise<void> {
    const identity = await GoogleOneTap.load();
    const nonce = hex(
      crypto.getRandomValues(new Uint8Array(ONE_TAP.nonceBytes)),
    );
    // Google gets the nonce's hash; Supabase checks the token against the raw value.
    const hashed = hex(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(nonce)),
      ),
    );
    identity.initialize({
      client_id: this.clientId,
      callback: ({ credential }) => {
        if (credential) void GoogleOneTap.signIn(storage, credential, nonce);
      },
      nonce: hashed,
      context: "signin",
      auto_select: false,
      cancel_on_tap_outside: true,
      itp_support: true,
      use_fedcm_for_prompt: true,
    });
    identity.prompt();
  }

  private static async signIn(
    storage: Storage | null,
    credential: string,
    nonce: string,
  ): Promise<void> {
    const client = new AccountClient({ storage });
    try {
      await client.signInWithGoogleToken(credential, nonce);
      analytics.capture("signed_in", { method: "google_one_tap" });
      // Open again as that account: this browser's list is copied to it.
      window.location.reload();
    } catch {
      // Still not signed in: Share can sign in the usual way.
    } finally {
      await client.dispose();
    }
  }

  /** Google's library, by exact path (the CSP allows only that). */
  private static load(): Promise<GoogleIdentity> {
    return new Promise((resolve, reject) => {
      const ready = window.google?.accounts?.id;
      if (ready) return resolve(ready);
      const script = document.createElement("script");
      script.src = GOOGLE_SIGN_IN.library;
      script.async = true;
      script.onload = () => {
        const identity = window.google?.accounts?.id;
        if (identity) resolve(identity);
        else reject(new Error("Google sign-in did not load."));
      };
      script.onerror = () => reject(new Error("Google sign-in did not load."));
      document.head.append(script);
    });
  }
}

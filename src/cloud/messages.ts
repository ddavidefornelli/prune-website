/**
 * Copy shared by the transport and the list. Most of it is never shown: the
 * list on the device is the one that counts, and a sync that fails is retried
 * quietly. Only answers to something the person did (Delete everything, a full
 * list) reach the screen.
 */
export const MESSAGES = {
  sessionExpired: "This browser's session has ended.",
  accountChanged: "This browser now uses another account.",
  accountDeleted: "This account was deleted.",
  deletionUnconfirmed: "Deleting was not confirmed. Please try again.",
  clientClosed: "The account client is closed.",
  privacyRequired: "Accept the Terms & Privacy before continuing.",
  privacyNotSaved:
    "Could not save your terms acceptance. Allow browser storage and try again.",
  guestUnavailable: "A guest id could not be created right now.",
  signOutStorage: "Could not clear this browser's session.",
  sessionNotSaved: "Could not save this browser's session.",

  // Signing in
  emailInvalid: "Enter a valid email address.",
  codeNotSent: "Couldn't send the code. Check the address and try again.",
  codeWrong: "That code didn't work. Check it, or send a new one.",
  googleFailed: "Couldn't sign in with Google. Try again.",

  // Requests
  unreachable: "Could not reach prune.",
  incompleteResponse: "The server returned an incomplete response.",
  serverFailed: "prune could not save right now.",
  rateLimited: "Too many requests. Please try again later.",
  responseTooLarge: "The server response is too large.",

  // The list
  listFull: "Your list is full. Delete some tasks to add more.",
  openLimit: "Five tasks at a time. Finish one to add another.",
  confirmErase:
    "Delete everything? All your tasks are erased, on this device and in the cloud. This can't be undone.",
  eraseFailed:
    "Couldn't delete right now. Check your connection and try again.",

  // Sharing
  shareUnavailable: "Couldn't share right now. Try again.",
  joined: "You joined a shared list.",
  confirmLeaveSpace: (name: string) =>
    `Leave ${name}? It stays with the people in it.`,
  confirmDeleteSpace: (name: string) =>
    `Delete ${name}? Its tasks are erased for everyone in it. This can't be undone.`,

  // Files
  fileTooLarge: "Files can be up to 25 MB.",
  fileMissing: "That file isn't there any more.",
  fileFailed: "Couldn't do that right now. Try again.",
  confirmDeleteFile: (name: string) =>
    `Delete ${name}? It's removed for everyone in this space.`,
  confirmDeleteFolder: (name: string) =>
    `Delete ${name} and everything in it? It's removed for everyone in this space.`,

  // The helper
  helperUnavailable: "The helper isn't available right now. Try again.",

  // Configuration
  configMissing:
    "prune is not configured yet. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, then rebuild.",
  configBadUrl: "VITE_SUPABASE_URL must be your HTTPS Supabase project URL.",
  configUrlShape:
    "Use the HTTPS Supabase project URL without a path, query or credentials.",
  configSecretKey:
    "Use a Supabase publishable or anon key, never a service-role or secret key.",
} as const;

import { createSignal, type Accessor } from "solid-js";
import { STORAGE_KEYS } from "../shared/storage-keys";

/** What this browser remembers about the laptop sidebar. */
const SIDEBAR_CLOSED = "closed";

/** ⌘\ (Ctrl+\ elsewhere) slides the sidebar in and out, as in Notion and Linear. */
const TOGGLE_KEY = "\\";

/** Whether the laptop sidebar of spaces is out, remembered per browser. */
export class SidebarState {
  readonly open: Accessor<boolean>;
  #setOpen: (open: boolean) => void;
  #storage: Storage | null;

  constructor(storage: Storage | null) {
    this.#storage = storage;
    const [open, setOpen] = createSignal(this.#read() !== SIDEBAR_CLOSED);
    this.open = open;
    this.#setOpen = setOpen;
  }

  toggle(): void {
    const open = !this.open();
    this.#setOpen(open);
    try {
      if (open) this.#storage?.removeItem(STORAGE_KEYS.sidebar);
      else this.#storage?.setItem(STORAGE_KEYS.sidebar, SIDEBAR_CLOSED);
    } catch {
      // Storage full or blocked: it stays as set for this visit.
    }
  }

  /** Listens for the shortcut; returns the function that stops listening. */
  listen(): () => void {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== TOGGLE_KEY || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      this.toggle();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }

  #read(): string | null {
    try {
      return this.#storage?.getItem(STORAGE_KEYS.sidebar) ?? null;
    } catch {
      return null;
    }
  }
}

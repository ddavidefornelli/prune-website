import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  Switch,
} from "solid-js";
import { Dialog } from "../../components/Dialog";
import { MESSAGES } from "../../cloud/messages";
import { FILE_LIMITS } from "../constants";
import type { FilesState } from "../files-state";
import type { EntryKind } from "../types";
import { FolderIcon } from "./icons";

type Mode = "menu" | "rename" | "move";

/** A folder's or file's actions: rename, move, save, delete. */
export function EntrySheet(props: {
  files: FilesState;
  kind: EntryKind;
  id: string;
  onClose: () => void;
}) {
  const [mode, setMode] = createSignal<Mode>("menu");
  const [busy, setBusy] = createSignal(false);
  const tree = () => props.files.tree();
  const folder = createMemo(() =>
    props.kind === "folder" ? tree().folder(props.id) : null,
  );
  const file = createMemo(() =>
    props.kind === "file"
      ? (tree().files.find((item) => item.id === props.id) ?? null)
      : null,
  );
  const name = () => folder()?.name ?? file()?.name ?? "";
  const [draft, setDraft] = createSignal(name());
  /** Where it is now: moving there changes nothing. */
  const here = () => folder()?.parent ?? file()?.folder ?? null;
  /** A folder may not go inside itself. */
  const blocked = createMemo(() =>
    props.kind === "folder" ? tree().within(props.id) : new Set<string>(),
  );

  // Deleted or gone elsewhere: nothing left to act on.
  createEffect(() => {
    if (props.files.ready() && !folder() && !file()) props.onClose();
  });

  async function run(action: () => Promise<boolean>): Promise<void> {
    setBusy(true);
    const done = await action();
    setBusy(false);
    if (done) props.onClose();
  }

  function remove(): void {
    const question =
      props.kind === "folder"
        ? MESSAGES.confirmDeleteFolder(name())
        : MESSAGES.confirmDeleteFile(name());
    const { files, kind, id } = props;
    if (window.confirm(question)) void run(() => files.remove(kind, id));
  }

  return (
    <Dialog
      class="sheet"
      aria-label={name()}
      onDismiss={() => props.onClose()}
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
      initialFocus={(dialog) =>
        dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus()
      }
    >
      <div class="sheet-body">
        <header class="sheet-header">
          <h2 class="sheet-title entry-title">{name()}</h2>
          <button
            type="button"
            class="sheet-close"
            aria-label="Close"
            onClick={() => props.onClose()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 7l10 10M17 7L7 17" />
            </svg>
          </button>
        </header>
        <Switch>
          <Match when={mode() === "menu"}>
            <div class="sheet-rows">
              {file() && (
                <button
                  type="button"
                  class="sheet-row"
                  data-autofocus=""
                  onClick={() => {
                    const item = file();
                    if (item) void props.files.download(item);
                    props.onClose();
                  }}
                >
                  Download
                </button>
              )}
              <button
                type="button"
                class="sheet-row"
                data-autofocus={file() ? undefined : ""}
                onClick={() => {
                  setDraft(name());
                  setMode("rename");
                }}
              >
                Rename
              </button>
              <button
                type="button"
                class="sheet-row"
                onClick={() => setMode("move")}
              >
                Move
              </button>
              <button
                type="button"
                class="sheet-row is-danger"
                disabled={busy()}
                onClick={remove}
              >
                Delete
              </button>
            </div>
          </Match>
          <Match when={mode() === "rename"}>
            <form
              class="helper-field"
              onSubmit={(event) => {
                event.preventDefault();
                void run(() =>
                  props.files.rename(props.kind, props.id, draft()),
                );
              }}
            >
              <input
                ref={(element) =>
                  queueMicrotask(() => {
                    element.focus();
                    element.select();
                  })
                }
                aria-label="Name"
                maxLength={
                  props.kind === "folder"
                    ? FILE_LIMITS.folderNameLength
                    : FILE_LIMITS.fileNameLength
                }
                enterkeyhint="done"
                value={draft()}
                onInput={(event) => setDraft(event.currentTarget.value)}
              />
              <button
                type="submit"
                class="primary-button"
                disabled={busy() || !draft().trim()}
              >
                Save
              </button>
            </form>
          </Match>
          <Match when={mode() === "move"}>
            <nav class="sheet-rows move-rows" aria-label="Move to">
              <button
                type="button"
                class="sheet-row move-row"
                disabled={busy() || here() === null}
                aria-current={here() === null ? "location" : undefined}
                onClick={() =>
                  void run(() => props.files.move(props.kind, props.id, null))
                }
              >
                <FolderIcon />
                Files
              </button>
              <For each={tree().outline()}>
                {(row) => (
                  <button
                    type="button"
                    class="sheet-row move-row"
                    style={{ "--depth": row.depth + 1 }}
                    disabled={
                      busy() ||
                      here() === row.folder.id ||
                      blocked().has(row.folder.id)
                    }
                    aria-current={
                      here() === row.folder.id ? "location" : undefined
                    }
                    onClick={() =>
                      void run(() =>
                        props.files.move(props.kind, props.id, row.folder.id),
                      )
                    }
                  >
                    <FolderIcon />
                    {row.folder.name}
                  </button>
                )}
              </For>
            </nav>
          </Match>
        </Switch>
        <p class="error" role="alert">
          {props.files.notice()}
        </p>
      </div>
    </Dialog>
  );
}

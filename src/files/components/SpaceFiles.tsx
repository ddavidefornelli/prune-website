import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { FILE_LIMITS } from "../constants";
import { FileTree } from "../file-tree";
import type { FilesState } from "../files-state";
import type { EntryKind, Folder, SpaceFile } from "../types";
import { FileKind } from "../file-kind";
import { EntrySheet } from "./EntrySheet";
import { FilePreview } from "./FilePreview";
import { FileThumb } from "./FileThumb";
import {
  FileIcon,
  FolderIcon,
  MoreIcon,
  NewFolderIcon,
  UploadIcon,
} from "./icons";

const dateFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
});

/** The entry whose sheet is open. */
type Picked =
  { kind: "folder"; item: Folder } | { kind: "file"; item: SpaceFile };

/**
 * A space's files, under its list: folders to open, files to save, a new
 * folder and uploads (the button, or dropping files anywhere on it). Everyone
 * in the space sees the same files.
 */
export function SpaceFiles(props: { files: FilesState }) {
  const files = () => props.files;
  const [naming, setNaming] = createSignal(false);
  const [name, setName] = createSignal("");
  const [dragging, setDragging] = createSignal(false);
  const [picked, setPicked] = createSignal<Picked | null>(null);
  const [previewing, setPreviewing] = createSignal<string | null>(null);
  const previewed = () =>
    files()
      .tree()
      .files.find((file) => file.id === previewing());
  let input!: HTMLInputElement;
  let newForm: HTMLFormElement | undefined;
  let newToggle: HTMLButtonElement | undefined;

  function stopNaming(): void {
    setNaming(false);
    setName("");
  }

  // A press anywhere outside the new-folder row drops it (the toggle button
  // handles itself, so it doesn't close and reopen).
  createEffect(() => {
    if (!naming()) return;
    const press = (event: PointerEvent) => {
      const target = event.target as Node;
      if (newForm?.contains(target) || newToggle?.contains(target)) return;
      stopNaming();
    };
    document.addEventListener("pointerdown", press, true);
    onCleanup(() => document.removeEventListener("pointerdown", press, true));
  });

  const uploadsHere = () =>
    files()
      .uploads()
      .filter((upload) => upload.folder === files().folder());
  const empty = () =>
    files().ready() &&
    !files().folders().length &&
    !files().files().length &&
    !uploadsHere().length;

  async function createFolder(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (await files().createFolder(name())) {
      stopNaming();
    }
  }

  function drop(event: DragEvent): void {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer?.files.length)
      void files().upload(event.dataTransfer.files);
  }

  return (
    <section
      class="files"
      classList={{ "is-dropping": dragging() }}
      aria-label="Files"
      onDragOver={(event) => {
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setDragging(false);
      }}
      onDrop={drop}
    >
      <div class="files-bar">
        <nav class="files-trail" aria-label="Folders">
          <button
            type="button"
            class="files-crumb"
            aria-current={files().folder() === null ? "location" : undefined}
            onClick={() => files().open(null)}
          >
            Files
          </button>
          <For each={files().trail()}>
            {(folder) => (
              <>
                <span class="files-sep" aria-hidden="true">
                  /
                </span>
                <button
                  type="button"
                  class="files-crumb"
                  aria-current={
                    files().folder() === folder.id ? "location" : undefined
                  }
                  onClick={() => files().open(folder.id)}
                >
                  {folder.name}
                </button>
              </>
            )}
          </For>
        </nav>
        <div class="files-actions">
          <Show when={files().trail().length < FILE_LIMITS.depth}>
            <button
              type="button"
              class="files-action"
              aria-label="New folder"
              aria-expanded={naming()}
              ref={(element) => (newToggle = element)}
              onClick={() => (naming() ? stopNaming() : setNaming(true))}
            >
              <NewFolderIcon />
            </button>
          </Show>
          <button
            type="button"
            class="files-action"
            aria-label="Upload files"
            onClick={() => input.click()}
          >
            <UploadIcon />
          </button>
          <input
            ref={(element) => (input = element)}
            class="visually-hidden"
            type="file"
            multiple
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const chosen = event.currentTarget.files;
              if (chosen?.length) void files().upload(chosen);
              event.currentTarget.value = "";
            }}
          />
        </div>
      </div>

      <Show when={naming()}>
        <form
          ref={(element) => (newForm = element)}
          class="files-new"
          onSubmit={(event) => void createFolder(event)}
        >
          <FolderIcon />
          <input
            ref={(element) => queueMicrotask(() => element.focus())}
            aria-label="New folder name"
            placeholder="New folder name"
            maxLength={FILE_LIMITS.folderNameLength}
            enterkeyhint="done"
            value={name()}
            onInput={(event) => setName(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") stopNaming();
            }}
          />
          <button type="submit" class="text-button" disabled={!name().trim()}>
            Create
          </button>
        </form>
      </Show>

      <Show when={files().notice()}>
        <p class="notice" role="alert">
          {files().notice()}
        </p>
      </Show>

      <ul class="files-rows">
        <For each={files().folders()}>
          {(folder) => (
            <li class="file-row">
              <button
                type="button"
                class="file-open"
                onClick={() => files().open(folder.id)}
              >
                <FolderIcon />
                <span class="file-name">{folder.name}</span>
                <span class="file-meta">
                  {files().tree().count(folder.id) || ""}
                </span>
              </button>
              <button
                type="button"
                class="file-more"
                aria-label={`More for ${folder.name}`}
                aria-haspopup="dialog"
                onClick={() => setPicked({ kind: "folder", item: folder })}
              >
                <MoreIcon />
              </button>
            </li>
          )}
        </For>
        <For each={uploadsHere()}>
          {(upload) => (
            <li class="file-row is-uploading" aria-busy="true">
              <span class="file-open">
                <FileIcon />
                <span class="file-name">{upload.name}</span>
                <span class="file-meta">Uploading…</span>
              </span>
            </li>
          )}
        </For>
        <For each={files().files()}>
          {(file) => (
            <li class="file-row">
              <button
                type="button"
                class="file-open"
                aria-label={`Open ${file.name}`}
                aria-haspopup="dialog"
                // Start fetching on touch, before the tap ends.
                onPointerDown={() => {
                  if (FileKind.of(file) !== "none")
                    void files()
                      .bytes(file)
                      .catch(() => {});
                }}
                onClick={() => setPreviewing(file.id)}
              >
                <FileThumb files={files()} file={file} />
                <span class="file-name">{file.name}</span>
                <span class="file-meta">
                  {FileTree.size(file.size)} ·{" "}
                  {dateFormat.format(file.createdAt)}
                </span>
              </button>
              <button
                type="button"
                class="file-more"
                aria-label={`More for ${file.name}`}
                aria-haspopup="dialog"
                onClick={() => setPicked({ kind: "file", item: file })}
              >
                <MoreIcon />
              </button>
            </li>
          )}
        </For>
      </ul>

      <Show when={empty() && !naming()}>
        <p class="files-empty">
          {files().folder() === null ? "No files yet" : "Empty folder"}
        </p>
      </Show>

      <Show when={previewed()}>
        {(file) => (
          <FilePreview
            files={files()}
            file={file()}
            onMore={() => {
              setPicked({ kind: "file", item: file() });
              setPreviewing(null);
            }}
            onClose={() => setPreviewing(null)}
          />
        )}
      </Show>

      <Show when={picked()}>
        {(entry) => (
          <EntrySheet
            files={files()}
            kind={entry().kind as EntryKind}
            id={entry().item.id}
            onClose={() => setPicked(null)}
          />
        )}
      </Show>
    </section>
  );
}

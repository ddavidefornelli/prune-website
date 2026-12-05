import {
  createEffect,
  createMemo,
  createResource,
  Match,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import { Dialog } from "../../components/Dialog";
import { MESSAGES } from "../../cloud/messages";
import { FILE_PREVIEW } from "../constants";
import { FileKind, type PreviewKind } from "../file-kind";
import { FileTree } from "../file-tree";
import type { FilesState } from "../files-state";
import type { SpaceFile } from "../types";
import { MoreIcon } from "./icons";

/** What the preview shows, once the bytes are here. */
interface Shown {
  kind: PreviewKind;
  url: string | null;
  text: string;
  /** The text goes on past what is shown. */
  cut: boolean;
}

const PDF_MAGIC = "%PDF";

/** Turns a file's bytes into something to show; only these types ever get a URL. */
async function show(kind: PreviewKind, blob: Blob): Promise<Shown> {
  if (kind === "text") {
    const text = await blob.slice(0, FILE_PREVIEW.textBytes).text();
    return { kind, url: null, text, cut: blob.size > FILE_PREVIEW.textBytes };
  }
  if (kind === "pdf") {
    // Typed here, never by the uploader: a blob URL is this site's origin.
    const head = await blob.slice(0, PDF_MAGIC.length).text();
    if (head !== PDF_MAGIC)
      return { kind: "none", url: null, text: "", cut: false };
    const pdf = new Blob([blob], { type: "application/pdf" });
    return { kind, url: URL.createObjectURL(pdf), text: "", cut: false };
  }
  if (kind === "none") return { kind, url: null, text: "", cut: false };
  return { kind, url: URL.createObjectURL(blob), text: "", cut: false };
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** A quick look at a file: the picture, the player or the text; a PDF opens in the browser. */
export function FilePreview(props: {
  files: FilesState;
  file: SpaceFile;
  onMore: () => void;
  onClose: () => void;
}) {
  const kind = createMemo(() => FileKind.of(props.file));
  // Keyed by id: a rename or a fresh listing keeps what is shown.
  const [shown] = createResource(
    () => (kind() === "none" ? null : props.file.id),
    async () => show(kind(), await props.files.bytes(props.file)),
  );
  /** The shown bytes; undefined while loading or after a failure (reading those throws). */
  const ready = () => (shown.state === "ready" ? shown() : undefined);
  // Each URL lives as long as it is on screen.
  createEffect(() => {
    const url = ready()?.url;
    if (url) onCleanup(() => URL.revokeObjectURL(url));
  });

  return (
    <Dialog
      class="sheet preview-sheet"
      aria-label={props.file.name}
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
          <h2 class="sheet-title entry-title">{props.file.name}</h2>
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

        <div class="preview" data-kind={ready()?.kind ?? kind()}>
          <Switch
            fallback={
              <div class="preview-blank">
                <span class="preview-label">
                  {FileKind.label(props.file.name) || "FILE"}
                </span>
              </div>
            }
          >
            <Match when={shown.state === "errored"}>
              <p class="preview-blank error" role="alert">
                {MESSAGES.fileFailed}
              </p>
            </Match>
            <Match when={shown.loading}>
              <div class="preview-blank" aria-busy="true">
                <span class="helper-spinner" aria-label="Loading" />
              </div>
            </Match>
            <Match when={ready()?.kind === "image" && ready()?.url}>
              {(url) => <img src={url()} alt={props.file.name} />}
            </Match>
            <Match when={ready()?.kind === "video" && ready()?.url}>
              {(url) => (
                <video src={url()} controls playsinline preload="metadata" />
              )}
            </Match>
            <Match when={ready()?.kind === "audio" && ready()?.url}>
              {(url) => <audio src={url()} controls preload="metadata" />}
            </Match>
            <Match when={ready()?.kind === "pdf" && ready()?.url}>
              {(url) => (
                // The browser's own viewer: a framed blob would inherit
                // frame-ancestors 'none' and stay blank.
                <div class="preview-blank">
                  <a
                    class="secondary-button preview-open"
                    href={url()}
                    target="_blank"
                    rel="noopener"
                  >
                    Open PDF
                  </a>
                </div>
              )}
            </Match>
            <Match when={ready()?.kind === "text" && ready()}>
              {(text) => (
                <pre tabIndex={0}>
                  {text().text}
                  {text().cut ? "\n…" : ""}
                </pre>
              )}
            </Match>
          </Switch>
        </div>

        <div class="preview-bar">
          <span class="file-meta">
            {FileTree.size(props.file.size)} ·{" "}
            {dateFormat.format(props.file.createdAt)}
          </span>
          <div class="preview-actions">
            <button
              type="button"
              class="file-more"
              aria-label={`More for ${props.file.name}`}
              aria-haspopup="dialog"
              onClick={() => props.onMore()}
            >
              <MoreIcon />
            </button>
            <button
              type="button"
              class="primary-button"
              data-autofocus=""
              onClick={() => void props.files.download(props.file)}
            >
              Download
            </button>
          </div>
        </div>
        <Show when={props.files.notice()}>
          <p class="error" role="alert">
            {props.files.notice()}
          </p>
        </Show>
      </div>
    </Dialog>
  );
}

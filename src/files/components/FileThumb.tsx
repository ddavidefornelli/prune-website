import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { FILE_PREVIEW } from "../constants";
import { FileKind } from "../file-kind";
import type { FilesState } from "../files-state";
import type { SpaceFile } from "../types";
import { FileIcon } from "./icons";

/**
 * A file's mark in its row: a small picture for images (fetched when the row
 * comes near the screen), the file icon for everything else.
 */
export function FileThumb(props: { files: FilesState; file: SpaceFile }) {
  const [url, setUrl] = createSignal<string | null>(null);
  let box!: HTMLSpanElement;
  let gone = false;

  const show = (blob: Blob | null) => {
    if (gone || !blob) return;
    setUrl(URL.createObjectURL(blob));
  };

  onMount(() => {
    if (FileKind.of(props.file) !== "image") return;
    const kept = props.files.cached(props.file);
    if (kept) return show(kept);
    const watch = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        watch.disconnect();
        void props.files.thumbnail(props.file).then(show);
      },
      { rootMargin: FILE_PREVIEW.thumbnailMargin },
    );
    watch.observe(box);
    onCleanup(() => watch.disconnect());
  });
  onCleanup(() => {
    gone = true;
    const shown = url();
    if (shown) URL.revokeObjectURL(shown);
  });

  return (
    <span class="file-thumb" ref={(element) => (box = element)}>
      <Show when={url()} fallback={<FileIcon />}>
        {(src) => <img src={src()} alt="" decoding="async" />}
      </Show>
    </span>
  );
}

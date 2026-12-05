import type { SpaceFile } from "./types.ts";

/** How a file previews. */
export type PreviewKind = "image" | "video" | "audio" | "pdf" | "text" | "none";

/** By extension, for files the browser gave no type. */
const EXTENSIONS: Record<PreviewKind, readonly string[]> = {
  image: ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg", "ico"],
  video: ["mp4", "m4v", "webm", "mov", "ogv"],
  audio: ["mp3", "m4a", "aac", "wav", "ogg", "oga", "opus", "flac"],
  pdf: ["pdf"],
  text: [
    "txt",
    "md",
    "markdown",
    "csv",
    "tsv",
    "json",
    "xml",
    "yml",
    "yaml",
    "log",
    "ini",
    "toml",
    "js",
    "ts",
    "tsx",
    "jsx",
    "css",
    "html",
    "py",
    "rb",
    "go",
    "rs",
    "java",
    "c",
    "h",
    "cpp",
    "swift",
    "kt",
    "sh",
    "sql",
  ],
  none: [],
};

/** MIME types that are text without saying so. */
const TEXT_TYPES = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/x-yaml",
  "application/yaml",
  "application/sql",
]);

/** Image types every browser shows (HEIC and TIFF are not among them). */
const SHOWN_IMAGES =
  /^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml|x-icon|vnd\.microsoft\.icon)$/;

/** Reads a file's type and name to decide how it previews. */
export class FileKind {
  static of(file: Pick<SpaceFile, "name" | "type">): PreviewKind {
    const type = file.type.toLowerCase();
    if (SHOWN_IMAGES.test(type)) return "image";
    if (type.startsWith("video/")) return "video";
    if (type.startsWith("audio/")) return "audio";
    if (type === "application/pdf") return "pdf";
    if (type.startsWith("text/") || TEXT_TYPES.has(type)) return "text";
    const extension = FileKind.extension(file.name);
    for (const kind of Object.keys(EXTENSIONS) as PreviewKind[])
      if (EXTENSIONS[kind].includes(extension)) return kind;
    return "none";
  }

  /** The lower-case extension, or "". */
  static extension(name: string): string {
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  }

  /** A short label for files without a preview: "ZIP", "DOCX". */
  static label(name: string): string {
    return FileKind.extension(name).slice(0, 4).toUpperCase();
  }
}

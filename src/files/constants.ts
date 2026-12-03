import { TIME } from "../shared/time-constants.ts";

/** Mirrors planner_files' limits (20261204000100_space_files.sql). */
export const FILE_LIMITS = {
  fileBytes: 25 * 1024 * 1024,
  spaceBytes: 250 * 1024 * 1024,
  folderNameLength: 120,
  fileNameLength: 200,
  depth: 8,
} as const;

/** When the files talk to the cloud. */
export const FILE_SYNC = {
  /** Picks up other people's changes while the page is visible (Realtime is quicker). */
  pollMs: TIME.minuteMs,
  /** Uploads at once from one drop or pick. */
  concurrency: 3,
} as const;

/** Byte units for sizes on screen. */
export const SIZE_UNITS = ["B", "KB", "MB", "GB"] as const;
export const BYTES_PER_KB = 1024;

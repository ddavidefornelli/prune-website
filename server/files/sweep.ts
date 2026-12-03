// Space files' bytes are removed here, never from the browser: a deleted file
// (by itself, with its folder, its space or its account) leaves its Storage
// path in planner_file_trash (20261204000100_space_files.sql), and each hourly
// run of daily-reminders removes those objects with the service role.
import { FILE_SWEEP } from "../constants.ts";

export interface FileSweepDependencies {
  /** Up to `limit` trashed paths, oldest first. */
  claim: (limit: number) => Promise<string[]>;
  /** Removes the objects (a missing one counts as removed). */
  remove: (paths: string[]) => Promise<void>;
  /** Forgets paths whose objects are gone. */
  done: (paths: string[]) => Promise<void>;
}

export class FileSweep {
  private readonly deps: FileSweepDependencies;

  constructor(deps: FileSweepDependencies) {
    this.deps = deps;
  }

  /** How many objects were removed. A failed batch stays in the trash for the next run. */
  async run(): Promise<number> {
    let paths: string[];
    try {
      paths = await this.deps.claim(FILE_SWEEP.perRun);
    } catch {
      return 0;
    }
    let removed = 0;
    for (let start = 0; start < paths.length; start += FILE_SWEEP.perRequest) {
      const batch = paths.slice(start, start + FILE_SWEEP.perRequest);
      try {
        await this.deps.remove(batch);
        await this.deps.done(batch);
        removed += batch.length;
      } catch {
        // Kept for the next run.
      }
    }
    return removed;
  }
}

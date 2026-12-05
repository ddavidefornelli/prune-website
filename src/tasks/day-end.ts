import { createSignal, onCleanup, type Accessor } from "solid-js";

/**
 * When today ends on this device (the next local midnight), kept current: at
 * midnight, and when the page comes back after a sleep. Create it inside a
 * Solid owner: its timer and listener end with that owner.
 */
export class DayEnd {
  readonly at: Accessor<number>;

  constructor() {
    let end = DayEnd.after(Date.now());
    const [at, setAt] = createSignal(end);
    this.at = at;
    const roll = (): void => {
      end = DayEnd.after(Date.now());
      setAt(end);
    };
    // Timers drift while a device sleeps: visibility catches that too.
    let timer = setTimeout(
      function tick() {
        roll();
        timer = setTimeout(tick, end - Date.now() + 1);
      },
      end - Date.now() + 1,
    );
    const visible = (): void => {
      if (document.visibilityState === "visible" && Date.now() >= end) roll();
    };
    document.addEventListener("visibilitychange", visible);
    onCleanup(() => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    });
  }

  /** The local midnight that began `time`'s day. */
  static start(time: number): number {
    const day = new Date(time);
    day.setHours(0, 0, 0, 0);
    return day.getTime();
  }

  /** A plan may start today or later, never on a day already gone. */
  static plannable(startAt: number | null): boolean {
    return startAt === null || startAt >= DayEnd.start(Date.now());
  }

  /** The local midnight after `time`. */
  static after(time: number): number {
    const next = new Date(time);
    next.setHours(24, 0, 0, 0);
    return next.getTime();
  }
}

import type { JSX } from "solid-js";

/** A sheet's top row: its title on the left (if any), the close button on the right. */
export function SheetHeader(props: {
  onClose: () => void;
  children?: JSX.Element;
}) {
  return (
    <header class="sheet-header">
      {props.children}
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
  );
}

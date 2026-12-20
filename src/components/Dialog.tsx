import { onCleanup, onMount, splitProps, type JSX } from "solid-js";
import { APP_EVENTS } from "../shared/storage-keys";

interface DialogProps extends JSX.DialogHtmlAttributes<HTMLDialogElement> {
  onDismiss: () => void;
  initialFocus?: (dialog: HTMLDialogElement) => void;
}

/** Native modality and focus restoration, owned by the component lifecycle. */
export function Dialog(props: DialogProps) {
  const [local, attributes] = splitProps(props, [
    "children",
    "onDismiss",
    "initialFocus",
  ]);
  let dialog!: HTMLDialogElement;

  onMount(() => {
    const opener = document.activeElement;
    dialog.showModal();
    window.dispatchEvent(new Event(APP_EVENTS.topLayerChanged));
    local.initialFocus?.(dialog);
    onCleanup(() => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    });
  });

  return (
    <dialog
      {...attributes}
      ref={(element) => (dialog = element)}
      onCancel={(event) => {
        event.preventDefault();
        local.onDismiss();
      }}
    >
      {local.children}
    </dialog>
  );
}

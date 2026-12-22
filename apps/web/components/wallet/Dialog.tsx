"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { PAGE_TITLE_ID } from "./DepotShell";
import styles from "./wallet.module.css";

interface DialogProps {
  readonly title: string;
  /** While true, Escape doesn't close the dialog. */
  readonly locked: boolean;
  readonly onClose: () => void;
  readonly children: (close: () => void) => ReactNode;
}

/**
 * Modal on the native `<dialog>`, which keeps focus inside, makes the page inert and returns
 * focus to the button that opened it.
 */
export function Dialog({ title, locked, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    // Without this the browser focuses the first control.
    dialog.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
  }, []);

  const handleClose = () => {
    onClose();
    // The opening button is gone after a sale or a new listing. Don't lose the reader's place.
    setTimeout(() => {
      if (document.activeElement === document.body) document.getElementById(PAGE_TITLE_ID)?.focus();
    }, 0);
  };

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (locked) event.preventDefault();
      }}
      onClose={handleClose}
    >
      <h2 id={titleId} className={styles.dialogTitle}>
        {title}
      </h2>
      {children(() => ref.current?.close())}
    </dialog>
  );
}

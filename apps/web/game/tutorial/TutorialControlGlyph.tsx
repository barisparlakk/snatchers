import type { TutorialControl } from "./controls";
import styles from "./tutorial.module.css";

/** Small picture of the real control: key caps, the touch stick or the touch button. */
export function TutorialControlGlyph({ control }: { readonly control: TutorialControl }) {
  switch (control.kind) {
    case "move-keys": {
      const [up, left, down, right] = control.keys;
      return (
        <span className={styles.moveKeys} aria-hidden="true">
          <kbd className={`${styles.keyCap} ${styles.keyUp}`}>{up}</kbd>
          <kbd className={styles.keyCap}>{left}</kbd>
          <kbd className={styles.keyCap}>{down}</kbd>
          <kbd className={styles.keyCap}>{right}</kbd>
        </span>
      );
    }
    case "action-key":
      return (
        <kbd className={`${styles.keyCap} ${styles.actionKey}`} aria-hidden="true">
          {control.key}
        </kbd>
      );
    case "stick":
      return (
        <span className={styles.stick} aria-hidden="true">
          <span className={styles.stickKnob} />
        </span>
      );
    case "action-button":
      return (
        <span className={styles.actionButton} aria-hidden="true">
          {control.label}
        </span>
      );
  }
}

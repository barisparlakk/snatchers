"use client";

import { useState } from "react";
import live from "./live.module.css";

interface InviteFriendsProps {
  /** Null until the room exists. */
  readonly url: string | null;
  readonly isHeld: boolean;
  readonly onHold: (held: boolean) => void;
}

/** Lets the guest who opened the room keep it open for friends, instead of starting with bots. */
export function InviteFriends({ url, isHeld, onHold }: InviteFriendsProps) {
  const [copied, setCopied] = useState(false);

  if (!isHeld) {
    return (
      <div className={live.actions}>
        <button type="button" className={live.secondary} onClick={() => onHold(true)}>
          Wait for friends
        </button>
      </div>
    );
  }
  return (
    <>
      <p className={live.invite}>{url ?? "Your invite link is on its way."}</p>
      <div className={live.actions}>
        <button
          type="button"
          className={live.primary}
          disabled={!url}
          onClick={() => onHold(false)}
        >
          Start the round
        </button>
        <button
          type="button"
          className={live.secondary}
          disabled={!url}
          onClick={() =>
            void navigator.clipboard.writeText(url!).then(
              () => setCopied(true),
              // The link stays on screen, and one click selects it.
              () => setCopied(false),
            )
          }
        >
          {copied ? "Link copied" : "Copy invite link"}
        </button>
      </div>
    </>
  );
}

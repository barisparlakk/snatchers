/**
 * Single seam for landing-page "Play" navigation targets.
 *
 * Matchmaking and room creation will replace `DEFAULT_GUEST_ROOM` once the
 * room-allocator service lands; callers should keep importing from this file
 * rather than hardcoding `/play/...` paths across landing components.
 */

export const DEFAULT_GUEST_ROOM = "lobby" as const;

export function getPlayTarget(): string {
  return `/play/${DEFAULT_GUEST_ROOM}`;
}

export function getRoomPlayTarget(roomId: number | string): string {
  const encoded = encodeURIComponent(String(roomId));
  return `/play/${encoded}`;
}

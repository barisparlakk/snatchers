import { BASE_PALETTE, type BaseColorTheme } from "../render/palette";
import { MIN_TOUCH_TARGET_PX } from "./button";

export interface LobbySlotState {
  readonly baseIndex: number;
  readonly crew: BaseColorTheme;
  readonly occupantName: string | null;
  readonly isLocal: boolean;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface LobbyLayout {
  readonly compact: boolean;
  readonly columns: 2 | 3;
  readonly rows: 2 | 3;
  readonly headingY: number;
  readonly railY: number;
  readonly railLeft: number;
  readonly railRight: number;
  readonly tagX: number;
  readonly tagY: number;
  readonly tagScale: number;
  readonly boardRect: Rect;
  readonly slotRects: readonly Rect[];
  readonly statusY: number;
  readonly buttonRect: Rect;
  readonly hintY: number;
}

export interface ResultsLayout {
  readonly compact: boolean;
  readonly titleY: number;
  readonly tagX: number;
  readonly tagY: number;
  readonly tagScale: number;
  readonly statusY: number;
  readonly primaryButtonRect: Rect;
  readonly secondaryButtonRect: Rect;
}

/**
 * Mock slot occupants matching the mock names used in the game simulation
 * (Vex, Kora, Sable) with Vex marked as the local player ("You").
 */
const MOCK_LOBBY_OCCUPANTS: ReadonlyMap<number, { name: string; isLocal: boolean }> = new Map([
  [0, { name: "Vex", isLocal: true }],
  [1, { name: "Kora", isLocal: false }],
  [3, { name: "Sable", isLocal: false }],
]);

/**
 * Returns the 6 crew lockup slot states.
 * Without mock mode, every slot is honestly "Open" (occupantName: null).
 * With ?mock=1, fills 3 slots with Vex ("You"), Kora, and Sable.
 */
export function buildLobbySlots(mockMode: boolean): readonly LobbySlotState[] {
  return BASE_PALETTE.map((crew) => {
    if (!mockMode) {
      return {
        baseIndex: crew.baseIndex,
        crew,
        occupantName: null,
        isLocal: false,
      };
    }
    const mock = MOCK_LOBBY_OCCUPANTS.get(crew.baseIndex);
    return {
      baseIndex: crew.baseIndex,
      crew,
      occupantName: mock ? mock.name : null,
      isLocal: mock ? mock.isLocal : false,
    };
  });
}

export function getLobbyStatusText(slots: readonly LobbySlotState[]): string {
  const occupiedCount = slots.filter((slot) => slot.occupantName !== null).length;
  if (occupiedCount === 0) {
    return "Waiting for players";
  }
  return `${occupiedCount} of ${slots.length} crews ready`;
}

/**
 * Responsive layout for the Lobby dispatch board.
 * - Desktop / wide (>= 640px): 3 columns × 2 rows, centered with generous space.
 * - Mobile / narrow (< 640px, e.g. 375×667): 2 columns × 3 rows, zero overflow.
 */
export function computeLobbyLayout(viewportWidth: number, viewportHeight: number): LobbyLayout {
  const width = Math.max(280, Math.floor(viewportWidth));
  const height = Math.max(420, Math.floor(viewportHeight));
  const compact = width < 640;

  const columns: 2 | 3 = compact ? 2 : 3;
  const rows: 2 | 3 = compact ? 3 : 2;
  const outerPadX = compact ? 16 : 36;
  const outerPadY = compact ? 18 : 28;

  const maxBoardWidth = compact ? width - outerPadX * 2 : Math.min(780, width - outerPadX * 2);
  const boardPad = compact ? 12 : 20;
  const gapX = compact ? 10 : 16;
  const gapY = compact ? 10 : 16;

  const slotWidth = Math.floor((maxBoardWidth - boardPad * 2 - gapX * (columns - 1)) / columns);
  const idealSlotHeight = compact ? 72 : 86;

  const headingHeight = compact ? 34 : 44;
  const tagBlockHeight = compact ? 86 : 112;
  const statusHeight = 24;
  const buttonHeight = Math.max(MIN_TOUCH_TARGET_PX, compact ? 48 : 52);
  const hintHeight = 20;

  const gapHeadingToTag = compact ? 12 : 18;
  const gapTagToBoard = compact ? 18 : 28;
  const gapBoardToStatus = compact ? 16 : 24;
  const gapStatusToButton = compact ? 12 : 16;
  const gapButtonToHint = compact ? 10 : 12;

  const fixedVertical =
    headingHeight +
    gapHeadingToTag +
    tagBlockHeight +
    gapTagToBoard +
    boardPad * 2 +
    gapY * (rows - 1) +
    gapBoardToStatus +
    statusHeight +
    gapStatusToButton +
    buttonHeight +
    gapButtonToHint +
    hintHeight;

  const availableForSlots = Math.max(rows * 56, height - outerPadY * 2 - fixedVertical);
  const slotHeight = Math.max(56, Math.min(idealSlotHeight, Math.floor(availableForSlots / rows)));

  const boardHeight = boardPad * 2 + rows * slotHeight + gapY * (rows - 1);
  const totalContentHeight = fixedVertical - (boardPad * 2 + gapY * (rows - 1)) + boardHeight;

  const startY = Math.max(outerPadY, Math.floor((height - totalContentHeight) / 2));
  const cx = Math.floor(width / 2);

  const headingY = startY + Math.floor(headingHeight / 2);
  const tagTop = startY + headingHeight + gapHeadingToTag;
  const tagY = tagTop + Math.floor(tagBlockHeight / 2);
  const railY = tagTop + Math.floor(tagBlockHeight * 0.48);

  const boardWidth = boardPad * 2 + columns * slotWidth + gapX * (columns - 1);
  const boardX = cx - Math.floor(boardWidth / 2);
  const boardY = tagTop + tagBlockHeight + gapTagToBoard;

  const slotRects: Rect[] = [];
  for (let i = 0; i < BASE_PALETTE.length; i += 1) {
    const col = i % columns;
    const row = Math.floor(i / columns);
    slotRects.push({
      x: boardX + boardPad + col * (slotWidth + gapX),
      y: boardY + boardPad + row * (slotHeight + gapY),
      width: slotWidth,
      height: slotHeight,
    });
  }

  const statusY = boardY + boardHeight + gapBoardToStatus + Math.floor(statusHeight / 2);

  const buttonWidth = compact
    ? Math.min(boardWidth, width - outerPadX * 2)
    : Math.min(280, boardWidth);
  const buttonX = cx - Math.floor(buttonWidth / 2);
  const buttonY = boardY + boardHeight + gapBoardToStatus + statusHeight + gapStatusToButton;

  const hintY = buttonY + buttonHeight + gapButtonToHint + Math.floor(hintHeight / 2);

  return {
    compact,
    columns,
    rows,
    headingY,
    railY,
    railLeft: boardX,
    railRight: boardX + boardWidth,
    tagX: cx,
    tagY,
    tagScale: compact ? 1 : 1.2,
    boardRect: {
      x: boardX,
      y: boardY,
      width: boardWidth,
      height: boardHeight,
    },
    slotRects,
    statusY,
    buttonRect: {
      x: buttonX,
      y: buttonY,
      width: buttonWidth,
      height: buttonHeight,
    },
    hintY,
  };
}

/**
 * Responsive layout for the Results scene.
 */
export function computeResultsLayout(viewportWidth: number, viewportHeight: number): ResultsLayout {
  const width = Math.max(280, Math.floor(viewportWidth));
  const height = Math.max(420, Math.floor(viewportHeight));
  const compact = width < 640;
  const cx = Math.floor(width / 2);
  const outerPadX = compact ? 20 : 36;
  const outerPadY = compact ? 24 : 36;

  const titleHeight = compact ? 46 : 58;
  const tagHeight = compact ? 96 : 118;
  const statusHeight = 28;
  const buttonHeight = Math.max(MIN_TOUCH_TARGET_PX, compact ? 48 : 52);

  const gapTitleToTag = compact ? 22 : 28;
  const gapTagToStatus = compact ? 24 : 30;
  const gapStatusToButtons = compact ? 20 : 24;
  const stackedButtonsGap = 12;

  const buttonsBlockHeight = compact ? buttonHeight * 2 + stackedButtonsGap : buttonHeight;

  const totalHeight =
    titleHeight +
    gapTitleToTag +
    tagHeight +
    gapTagToStatus +
    statusHeight +
    gapStatusToButtons +
    buttonsBlockHeight;

  const startY = Math.max(outerPadY, Math.floor((height - totalHeight) / 2));
  const titleY = startY + Math.floor(titleHeight / 2);
  const tagY = startY + titleHeight + gapTitleToTag + Math.floor(tagHeight / 2);
  const statusY =
    startY + titleHeight + gapTitleToTag + tagHeight + gapTagToStatus + Math.floor(statusHeight / 2);
  const buttonsTop =
    startY + titleHeight + gapTitleToTag + tagHeight + gapTagToStatus + statusHeight + gapStatusToButtons;

  if (compact) {
    const btnWidth = Math.min(320, width - outerPadX * 2);
    const btnX = cx - Math.floor(btnWidth / 2);
    return {
      compact,
      titleY,
      tagX: cx,
      tagY,
      tagScale: 0.95,
      statusY,
      primaryButtonRect: {
        x: btnX,
        y: buttonsTop,
        width: btnWidth,
        height: buttonHeight,
      },
      secondaryButtonRect: {
        x: btnX,
        y: buttonsTop + buttonHeight + stackedButtonsGap,
        width: btnWidth,
        height: buttonHeight,
      },
    };
  }

  const gapBetween = 16;
  const primaryWidth = 220;
  const secondaryWidth = 200;
  const pairWidth = primaryWidth + gapBetween + secondaryWidth;
  const pairLeft = cx - Math.floor(pairWidth / 2);

  return {
    compact,
    titleY,
    tagX: cx,
    tagY,
    tagScale: 1.15,
    statusY,
    primaryButtonRect: {
      x: pairLeft,
      y: buttonsTop,
      width: primaryWidth,
      height: buttonHeight,
    },
    secondaryButtonRect: {
      x: pairLeft + primaryWidth + gapBetween,
      y: buttonsTop,
      width: secondaryWidth,
      height: buttonHeight,
    },
  };
}

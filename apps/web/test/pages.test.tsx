import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import HomePage from "../app/page";
import MarketPage from "../app/market/page";
import MePage from "../app/me/page";
import PlayPage from "../app/play/[room]/page";
import ResultsPage from "../app/results/[room]/page";

const params = Promise.resolve({ room: "42" });

describe("web route placeholders", () => {
  it("render the static pages", () => {
    expect(renderToStaticMarkup(<HomePage />)).toContain("Snatchers");
    expect(renderToStaticMarkup(<MarketPage />)).toContain("Market");
    expect(renderToStaticMarkup(<MePage />)).toContain("My creatures");
  });

  it("render the room pages with the room id", async () => {
    expect(renderToStaticMarkup(await PlayPage({ params }))).toContain("Room 42");
    expect(renderToStaticMarkup(await ResultsPage({ params }))).toContain("room 42");
  });
});

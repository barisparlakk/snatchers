/**
 * Films a web page that stands still: an explorer page, or the market.
 *
 *   node media/film/pages.ts <clip name> <url> [zoom] [text to wait for] [scroll y]
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sleep } from "./chain.ts";
import { film, openStage } from "./record.ts";

const [name, url, zoom = "1", text, scroll = "0"] = process.argv.slice(2);
if (!name || !url) throw new Error("Usage: pages.ts <clip name> <url> [zoom] [text] [scroll y]");
const takes = fileURLToPath(new URL("../takes/", import.meta.url));
mkdirSync(takes, { recursive: true });
const { browser, page } = await openStage();
try {
  await page.goto(url);
  if (text) await page.getByText(text).first().waitFor({ timeout: 45_000 }).catch(() => console.warn(`no "${text}"`));
  await page.evaluate((value) => (document.documentElement.style.zoom = value), zoom);
  await sleep(3_000);
  await page.evaluate((y) => window.scrollTo({ top: y }), Number(scroll));
  await sleep(1_000);
  const take = await film(page, `${takes}${name}.mkv`);
  await sleep(500);
  // A page that stands still sends no pictures of its own.
  await page.evaluate(() => (document.documentElement.style.opacity = "0.999"));
  await sleep(7_500);
  await take.stop();
  await take.finish();
  console.log((await page.locator("body").innerText()).slice(0, 1_500));
} finally {
  await browser.close();
}

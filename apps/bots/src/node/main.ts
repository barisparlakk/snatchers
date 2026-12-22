import { SnatchersClient } from "sdk";
import { loadBotKeys, setUpBotKeys } from "./keys.js";
import { watchRooms, type Log } from "./watcher.js";

const log: Log = (event, fields = {}) => {
  const line = { at: new Date().toISOString(), event, ...fields };
  console.log(
    JSON.stringify(line, (_, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
  );
};

const client = new SnatchersClient({
  l1RpcUrl: process.env.SNATCHERS_L1_RPC ?? "https://rpc.magicblock.app/devnet",
});
const keys = loadBotKeys();

if (process.argv[2] === "setup") {
  await setUpBotKeys(client, keys);
  log("setup_done", { bots: keys.map((key) => key.publicKey.toBase58()) });
} else {
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  log("watching", { bots: keys.length });
  await watchRooms(client, keys, log, stop.signal);
}
process.exit(0);

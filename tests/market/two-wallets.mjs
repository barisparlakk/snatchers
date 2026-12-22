// Runs the whole market flow with two wallets: list, see it on the market, cancel, list again,
// buy, and every refusal on the way. It reads and sends through the same code as the /market and
// /me pages. Only prints a plan unless `--send` is given. See README.md for the flags.
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import {
  connect,
  DEFAULT_RPC_URL,
  displayUrl,
  eventually,
  keypairFromNumbers,
  loadSdk,
  parseSol,
  readJsonFile,
  readKeypair,
  runMain,
  sendTransaction,
  sol,
  web3,
  writeSecretFile,
} from "./lib/common.mjs";
import { readDeployed } from "./lib/loader.mjs";
import {
  classifyChainError,
  createChainSource,
  listingAction,
  selectListings,
} from "./lib/page.mjs";

const { Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } = web3;

const USAGE = `node tests/market/two-wallets.mjs --seller <cashout.json> --funder <keypair>
    [--price <SOL>] [--rpc <url>] [--dry-run | --send]`;
/** Covers the fees of a handful of transactions on top of what is computed. */
const FEE_RESERVE = 100_000n;
/** The first listing asks this many times the price, so the funded buyer can't pay for it. */
const FIRST_PRICE_FACTOR = 100n;

const sdk = await loadSdk();

/** Reads the seller. The e2e round writes this file: `asset` and `burnerSecretKey`. */
function readSeller(path) {
  const file = readJsonFile(path, "Seller file");
  const secret = file.burnerSecretKey;
  if (!Array.isArray(secret) || typeof file.asset !== "string") {
    throw new Error("The seller file needs `asset` and `burnerSecretKey` (64 numbers)");
  }
  let asset;
  try {
    asset = new PublicKey(file.asset);
  } catch {
    throw new Error("`asset` in the seller file isn't an address");
  }
  return { seller: keypairFromNumbers(secret, "`burnerSecretKey` in the seller file"), asset };
}

const step = (text) => console.log(`\n${text}`);
const ok = (text) => console.log(`  ok  ${text}`);

runMain(async () => {
  const { values: flags } = parseArgs({
    options: {
      seller: { type: "string" },
      funder: { type: "string" },
      price: { type: "string", default: "0.01" },
      rpc: { type: "string", default: DEFAULT_RPC_URL },
      "dry-run": { type: "boolean", default: false },
      send: { type: "boolean", default: false },
    },
  });
  if (!flags.seller || !flags.funder) throw new Error(`Missing a flag.\n${USAGE}`);
  if (flags.send && flags["dry-run"]) throw new Error("Use either --dry-run or --send");

  const { seller, asset } = readSeller(flags.seller);
  const funder = readKeypair(flags.funder, "Funder");
  const price = parseSol(flags.price, "--price");
  const { connection, cluster } = await connect(flags.rpc);

  step("Setup");
  const deployed = await readDeployed(connection, sdk.SNATCHERS_MARKET_PROGRAM_ID);
  // The market has no setup of its own. It reads the collection from the game's Config.
  const [configAddress] = sdk.findMarketConfigPda();
  const configAccount = await connection.getAccountInfo(configAddress);
  assert(configAccount, "The game's Config account doesn't exist");
  const { coreCollection: collection } = sdk
    .getSnatchersCoder()
    .accounts.decode("config", configAccount.data);
  assert(!collection.equals(PublicKey.default), "The game's Config has no creature collection");
  const collectionAccount = await connection.getAccountInfo(collection);
  assert(collectionAccount?.owner.equals(sdk.MPL_CORE_PROGRAM_ID), "The collection is missing");

  const page = createChainSource({
    cluster,
    rpcUrl: flags.rpc,
    collection: collection.toBase58(),
  });
  const [listingAddress] = sdk.findListingPda(asset);
  const findOwned = async (owner) =>
    (await page.loadOwned(owner)).find((creature) => creature.address.equals(asset));
  const [walletRent, listingRent, sellerBalance, funderBalance, oldListing] = await Promise.all([
    connection.getMinimumBalanceForRentExemption(0),
    connection.getMinimumBalanceForRentExemption(sdk.LISTING_ACCOUNT_SIZE),
    connection.getBalance(seller.publicKey),
    connection.getBalance(funder.publicKey),
    sdk.fetchListing(connection, asset),
  ]);
  const sellerNeeds = BigInt(walletRent + listingRent) + FEE_RESERVE;
  const topUp = sellerNeeds > BigInt(sellerBalance) ? sellerNeeds - BigInt(sellerBalance) : 0n;
  const buyerFunds = price + BigInt(walletRent) + FEE_RESERVE;

  console.log(`  cluster       ${cluster} (${displayUrl(flags.rpc)})`);
  console.log(`  market        ${sdk.SNATCHERS_MARKET_PROGRAM_ID.toBase58()}`);
  console.log(`  deployed      ${deployed ? `yes, slot ${deployed.slot}` : "NO"}`);
  console.log(`  collection    ${collection.toBase58()}`);
  console.log(`  asset         ${asset.toBase58()}`);
  console.log(`  seller        ${seller.publicKey.toBase58()} with ${sol(sellerBalance)}`);
  console.log(`  funder        ${funder.publicKey.toBase58()} with ${sol(funderBalance)}`);
  console.log(`  price         ${sol(price)}`);
  console.log(`  funder sends  ${sol(topUp)} to the seller, ${sol(buyerFunds)} to a new buyer`);

  if (oldListing) {
    assert(oldListing.seller.equals(seller.publicKey), "Somebody else has listed this asset");
  } else {
    assert(await findOwned(seller.publicKey), "The seller doesn't own this asset");
  }
  assert(BigInt(funderBalance) > topUp + buyerFunds + FEE_RESERVE, "The funder is short of SOL");
  if (!flags.send) {
    console.log("\nDry run: nothing was sent. Add --send to do it.");
    return;
  }
  assert(deployed, "The market program isn't deployed");

  const buyer = Keypair.generate();
  const buyerFile = writeSecretFile(`buyer-${buyer.publicKey.toBase58()}.json`, {
    asset: asset.toBase58(),
    owner: buyer.publicKey.toBase58(),
    burnerSecretKey: [...buyer.secretKey],
  });
  ok(`new buyer ${buyer.publicKey.toBase58()}, key kept in ${buyerFile}`);

  /** Signs and sends through the page's code. */
  const submit = async (label, keypair, action) => {
    const outcome = await page.submit(sdk.createKeypairSigner(keypair), action, () => {});
    assert(outcome.ok, `${label} failed: ${JSON.stringify(outcome)}`);
    ok(`${label}: ${outcome.signature}`);
    return outcome.signature;
  };

  const wrongMessages = [];
  /**
   * Simulates one instruction like the page does before the wallet opens, so nothing is sent.
   * `error` is the program's own error, if it has one. `kind` picks the message the page shows. A
   * wrong one is reported at the end: it misleads a visitor, but no money depends on it.
   */
  const refuses = async (label, payer, instruction, kind, error = null) => {
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    const message = new TransactionMessage({
      payerKey: payer,
      recentBlockhash: blockhash,
      instructions: [instruction],
    }).compileToLegacyMessage();
    const { value } = await connection.simulateTransaction(new VersionedTransaction(message), {
      sigVerify: false,
      commitment: "confirmed",
    });
    assert(value.err, `${label}: the program allowed it`);
    const logs = value.logs ?? [];
    const reason = error ?? JSON.stringify(value.err);
    assert.equal(sdk.parseMarketError(value.err, { logs })?.errorName ?? null, error, label);
    const shown = classifyChainError(value.err, logs).kind;
    if (shown === kind) {
      ok(`refused, ${label}: ${reason}, page says "${kind}"`);
    } else {
      wrongMessages.push(`${label}: ${reason} shows "${shown}", should be "${kind}"`);
      console.log(`  !!  refused, ${label}: ${reason}, but the page says "${shown}"`);
    }
  };
  const buyIx = (from, expectedPriceLamports) =>
    sdk.buildBuyListingIx({
      buyer: from,
      seller: seller.publicKey,
      collection,
      asset,
      expectedPriceLamports,
    });
  const cancelIx = (by) => sdk.buildCancelListingIx({ seller: by, collection, asset });

  /** The listing as /market shows it to `viewer`, or undefined. */
  const onMarket = async (viewer) =>
    selectListings(await page.loadMarket(), {
      viewer,
      rarity: "all",
      sort: "newest",
      rarityOf: () => null,
    }).shown.find((item) => item.listing.asset.equals(asset));
  const appears = async (priceLamports) => {
    const item = await eventually("the listing never showed up on the market", async () => {
      const shown = await onMarket(buyer.publicKey);
      return shown?.listing.priceLamports === priceLamports ? shown : null;
    });
    assert(item.listing.seller.equals(seller.publicKey));
    assert(item.listing.address.equals(listingAddress));
    assert.equal(item.problem, null);
    assert.equal(listingAction(item, buyer.publicKey), "buy");
    assert.equal(listingAction(item, seller.publicKey), "cancel");
    assert.equal((await page.loadListedBy(seller.publicKey)).length > 0, true);
    ok(`on the market for ${sol(priceLamports)}: "${item.asset.name}", held by the listing`);
    return item.listing;
  };
  const isGone = async () => {
    await eventually("the listing is still there", async () => !(await onMarket(buyer.publicKey)));
    const account = await connection.getAccountInfo(listingAddress);
    assert.equal(account, null, "The listing account still exists");
    ok("off the market, listing account closed");
  };
  const list = (priceLamports) =>
    submit(`listed for ${sol(priceLamports)}`, seller, { kind: "list", asset, priceLamports });

  try {
    if (topUp > 0n) {
      await sendTransaction(
        connection,
        "Funding the seller",
        [
          SystemProgram.transfer({
            fromPubkey: funder.publicKey,
            toPubkey: seller.publicKey,
            lamports: topUp,
          }),
        ],
        [funder],
      );
      ok(`seller got ${sol(topUp)}`);
    }
    if (oldListing) {
      await submit("cancelled the listing of an earlier run", seller, {
        kind: "cancel",
        listing: oldListing,
      });
      await isGone();
    }

    const firstPrice = price * FIRST_PRICE_FACTOR;
    step("Seller lists");
    await list(firstPrice);
    const first = await appears(firstPrice);
    await refuses(
      "buying with a wallet that never held SOL",
      buyer.publicKey,
      buyIx(buyer.publicKey, firstPrice),
      "insufficient-funds",
    );
    await sendTransaction(
      connection,
      "Funding the buyer",
      [
        SystemProgram.transfer({
          fromPubkey: funder.publicKey,
          toPubkey: buyer.publicKey,
          lamports: buyerFunds,
        }),
      ],
      [funder],
    );
    ok(`buyer got ${sol(buyerFunds)}`);
    await refuses(
      "buying for more than the wallet holds",
      buyer.publicKey,
      buyIx(buyer.publicKey, firstPrice),
      "insufficient-funds",
    );
    await refuses(
      "buying your own listing",
      seller.publicKey,
      buyIx(seller.publicKey, firstPrice),
      "program",
      "BuyerIsSeller",
    );
    await refuses(
      "cancelling somebody else's listing",
      buyer.publicKey,
      cancelIx(buyer.publicKey),
      "program",
      "UnauthorizedSeller",
    );

    step("Seller cancels");
    await submit("cancelled", seller, { kind: "cancel", listing: first });
    await isGone();
    await eventually("the asset didn't come back", () => findOwned(seller.publicKey));
    ok("the creature is back in the seller's wallet");
    await refuses(
      "buying a cancelled listing",
      buyer.publicKey,
      buyIx(buyer.publicKey, firstPrice),
      "listing-gone",
    );

    step("Seller lists again");
    await list(price);
    const second = await appears(price);
    await refuses(
      "buying at the old price",
      buyer.publicKey,
      buyIx(buyer.publicKey, firstPrice),
      "price-changed",
      "PriceMismatch",
    );

    step("Buyer buys");
    const signature = await submit("bought", buyer, { kind: "buy", listing: second });
    await isGone();
    await eventually("the buyer doesn't own the asset", () => findOwned(buyer.publicKey));
    assert.equal(await findOwned(seller.publicKey), undefined);
    ok("the creature is in the buyer's wallet and shows up in My creatures");
    await refuses(
      "buying what somebody else just bought",
      funder.publicKey,
      buyIx(funder.publicKey, price),
      "listing-gone",
    );
    await refuses(
      "cancelling a listing that just sold",
      seller.publicKey,
      cancelIx(seller.publicKey),
      "listing-gone",
    );

    step("Money");
    const { meta, transaction } = await eventually("the sale isn't readable yet", () =>
      connection.getTransaction(signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      }),
    );
    const changes = new Map(
      transaction.message.staticAccountKeys.map((key, index) => [
        key.toBase58(),
        BigInt(meta.postBalances[index]) - BigInt(meta.preBalances[index]),
      ]),
    );
    const change = (key) => changes.get(key.toBase58());
    const fee = BigInt(meta.fee);
    const deposit = -change(listingAddress);
    assert.equal(change(buyer.publicKey), -(price + fee), "What the buyer paid");
    assert.equal(change(seller.publicKey), price + deposit, "What the seller got");
    const others = [...changes].filter(
      ([key, value]) =>
        value !== 0n &&
        ![buyer.publicKey, seller.publicKey, listingAddress].some((k) => k.toBase58() === key),
    );
    assert.deepEqual(others, [], "Somebody else was paid");
    ok(`buyer paid ${sol(price)} and ${sol(fee)} network fee`);
    ok(`seller got ${sol(price)} and the ${sol(deposit)} listing deposit back`);
    ok("market fee 0, royalty 0: no other account was paid, as the program is written");
  } finally {
    await sweep(connection, buyer, funder.publicKey);
  }
  if (wrongMessages.length > 0) {
    console.log("\nMessages to fix in apps/web/lib/wallet/send.ts:");
    for (const message of wrongMessages) console.log(`  ${message}`);
  }
  console.log(`\nPASSED. The buyer file works as --seller for another run:\n${buyerFile}`);
});

/** Returns what is left of the buyer's SOL to the wallet that lent it. */
async function sweep(connection, from, to) {
  try {
    const left = (await connection.getBalance(from.publicKey)) - 5_000;
    if (left <= 0) return;
    const transfer = { fromPubkey: from.publicKey, toPubkey: to, lamports: left };
    await sendTransaction(connection, "The sweep", [SystemProgram.transfer(transfer)], [from]);
    ok(`${sol(left)} of the buyer's SOL went back to the funder`);
  } catch (error) {
    console.error(`  The buyer keeps its SOL: ${error.message}`);
  }
}

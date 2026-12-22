// Deploys or upgrades the market program without the Solana CLI. Only prints a plan unless
// `--send` is given. A stopped run continues where it was. See README.md for the flags.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  connect,
  DEFAULT_RPC_URL,
  displayUrl,
  expandPath,
  loadSdk,
  readKeypair,
  runMain,
  sol,
} from "./lib/common.mjs";
import {
  closeBuffer,
  deploy,
  LOADER_ID,
  planDeploy,
  programDataAddress,
  savedBuffers,
} from "./lib/loader.mjs";
import { embedsKey, readBuildRecord, sbpfVersion, sha256, sourceDigest } from "./lib/program.mjs";

const USAGE = `node tests/market/deploy.mjs --so <file> --program <keypair> --payer <keypair>
    [--authority <keypair>] [--rpc <url>] [--close-buffers] [--dry-run | --send]`;

/** Reasons this file must not be deployed as the market program. */
function checkProgramFile(so, programId) {
  const problems = [];
  const record = readBuildRecord();
  if (sourceDigest() !== record.sourceSha256) {
    problems.push("The program source changed since the recorded build. Run build.mjs again.");
  }
  if (sha256(so) !== record.soSha256) {
    problems.push("The .so isn't the recorded build of this source. Run build.mjs again.");
  }
  if (!embedsKey(so, programId.toBuffer())) {
    problems.push(`The .so doesn't contain the program id ${programId.toBase58()}.`);
  }
  return problems;
}

function printPlan(plan, { so, programId, payer, authority, cluster, rpc }) {
  const { cost, deployed } = plan;
  const rows = [
    ["cluster", `${cluster} (${displayUrl(rpc)})`],
    ["program id", programId.toBase58()],
    ["program data", programDataAddress(programId).toBase58()],
    ["loader", LOADER_ID.toBase58()],
    ["upgrade authority", authority.toBase58()],
    ["payer", payer.toBase58()],
    [".so size", `${so.length} bytes, sBPF v${sbpfVersion(so)}`],
    [".so sha256", sha256(so)],
    [
      "onchain now",
      deployed
        ? `deployed in slot ${deployed.slot}, authority ${deployed.authority?.toBase58() ?? "none"}`
        : "no program",
    ],
    ["action", plan.action === "none" ? "none, these bytes are already deployed" : plan.action],
  ];
  if (plan.buffer) {
    rows.push([
      "unfinished buffer",
      `${plan.buffer.address.toBase58()}, ${plan.buffer.missing} chunks left`,
    ]);
  }
  if (plan.action !== "none") {
    rows.push(
      ["program rent", sol(cost.programRent)],
      ["program data rent", sol(cost.dataRent)],
      ["fees", `${sol(cost.fees)} (${cost.signatures} signatures)`],
      ["total cost", `${sol(cost.kept + cost.fees)}`],
      ["buffer rent", `${sol(cost.bufferRent)}, lent during the run and returned`],
      ["payer needs", sol(cost.needed)],
      ["payer balance", sol(cost.balance)],
      ["balance after", sol(cost.after)],
    );
  }
  for (const [label, value] of rows) console.log(`${label.padEnd(18)} ${value}`);
}

runMain(async () => {
  const { values: flags } = parseArgs({
    options: {
      so: { type: "string" },
      program: { type: "string" },
      payer: { type: "string" },
      authority: { type: "string" },
      rpc: { type: "string", default: DEFAULT_RPC_URL },
      "close-buffers": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      send: { type: "boolean", default: false },
    },
  });
  if (!flags.payer || (!flags["close-buffers"] && (!flags.so || !flags.program))) {
    throw new Error(`Missing a flag.\n${USAGE}`);
  }
  if (flags.send && flags["dry-run"]) throw new Error("Use either --dry-run or --send");

  const payer = readKeypair(flags.payer, "Payer");
  const authority = flags.authority ? readKeypair(flags.authority, "Authority") : payer;
  const { connection, genesis, cluster } = await connect(flags.rpc);

  if (flags["close-buffers"]) {
    const buffers = await savedBuffers(connection, genesis);
    if (buffers.length === 0) console.log(`No unfinished buffers on ${cluster}.`);
    for (const buffer of buffers) {
      const text = `${buffer.address.toBase58()} holding ${sol(buffer.lamports)}`;
      if (flags.send) await closeBuffer({ connection, buffer, payer, authority });
      console.log(`${flags.send ? "Closed" : "Would close"} ${text}`);
    }
    return;
  }

  const { SNATCHERS_MARKET_PROGRAM_ID } = await loadSdk();
  const program = readKeypair(flags.program, "Program");
  if (!program.publicKey.equals(SNATCHERS_MARKET_PROGRAM_ID)) {
    throw new Error(
      `The program keypair is ${program.publicKey.toBase58()}, ` +
        `but the SDK expects ${SNATCHERS_MARKET_PROGRAM_ID.toBase58()}`,
    );
  }

  const so = readFileSync(expandPath(flags.so));
  const plan = await planDeploy({
    connection,
    genesis,
    so,
    program: program.publicKey,
    payer: payer.publicKey,
    authority: authority.publicKey,
  });
  printPlan(plan, {
    so,
    programId: program.publicKey,
    payer: payer.publicKey,
    authority: authority.publicKey,
    cluster,
    rpc: flags.rpc,
  });

  const problems = [...checkProgramFile(so, program.publicKey), ...plan.blockers];
  if (problems.length > 0) throw new Error(problems.join("\n"));
  console.log("checks             source, recorded hash, program id, sBPF version and balance ok");

  if (!flags.send) {
    console.log("\nDry run: nothing was sent. Add --send to do it.");
    return;
  }
  console.log("");
  const { action, signature } = await deploy({
    connection,
    genesis,
    so,
    program,
    payer,
    authority,
    log: console.log,
  });
  if (action === "none") {
    console.log("Nothing to do.");
    return;
  }
  console.log(`\nDone (${action}) in ${signature}`);
  console.log("The bytes onchain match the .so.");
  console.log(`Payer balance ${sol(await connection.getBalance(payer.publicKey))}`);
});

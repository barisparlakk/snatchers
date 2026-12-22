// The upgradeable BPF loader (loader v3) from plain Node: accounts, instructions, plan and deploy.
import { existsSync, readdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import {
  ARTIFACTS_DIR,
  eventually,
  keypairFromNumbers,
  readJsonFile,
  sendTransaction,
  sleep,
  web3,
  writeSecretFile,
} from "./common.mjs";
import { sbpfVersion, sha256 } from "./program.mjs";

const {
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  Transaction,
  TransactionInstruction,
} = web3;

export const LOADER_ID = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const NO_OLD_SBPF_FEATURE = new PublicKey("B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g");
const RESIZE_ON_UPGRADE_FEATURE = new PublicKey("EhisBfVtGvEA8bVCVN5VMaYEaX6iTfoUrmcDi8LY7Kxy");

const PROGRAM_SIZE = 36;
const BUFFER_HEADER = 37;
const PROGRAMDATA_HEADER = 45;
/** Largest write that fits a transaction signed by one key that is also the authority. */
const CHUNK_ONE_SIGNER = 1012;
/** A separate authority adds one signature and one address. */
const CHUNK_TWO_SIGNERS = CHUNK_ONE_SIGNER - 96;

const State = { Uninitialized: 0, Buffer: 1, Program: 2, ProgramData: 3 };

const u32 = (value) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
};
const u64 = (value) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(value));
  return bytes;
};
const meta = (pubkey, flags = "") => ({
  pubkey,
  isSigner: flags.includes("s"),
  isWritable: flags.includes("w"),
});
const instruction = (keys, ...data) =>
  new TransactionInstruction({ programId: LOADER_ID, keys, data: Buffer.concat(data) });

const initializeBufferIx = (buffer, authority) =>
  instruction([meta(buffer, "w"), meta(authority)], u32(0));

const writeIx = (buffer, authority, offset, bytes) =>
  instruction(
    [meta(buffer, "w"), meta(authority, "s")],
    u32(1),
    u32(offset),
    u64(bytes.length),
    bytes,
  );

const deployIx = ({ payer, programData, program, buffer, authority, maxDataLength }) =>
  instruction(
    [
      meta(payer, "sw"),
      meta(programData, "w"),
      meta(program, "w"),
      meta(buffer, "w"),
      meta(SYSVAR_RENT_PUBKEY),
      meta(SYSVAR_CLOCK_PUBKEY),
      meta(SystemProgram.programId),
      meta(authority, "s"),
    ],
    u32(2),
    u64(maxDataLength),
  );

const upgradeIx = ({ programData, program, buffer, spill, authority }) =>
  instruction(
    [
      meta(programData, "w"),
      meta(program, "w"),
      meta(buffer, "w"),
      meta(spill, "w"),
      meta(SYSVAR_RENT_PUBKEY),
      meta(SYSVAR_CLOCK_PUBKEY),
      meta(authority, "s"),
    ],
    u32(3),
  );

const closeBufferIx = (buffer, recipient, authority) =>
  instruction([meta(buffer, "w"), meta(recipient, "w"), meta(authority, "s")], u32(5));

export function programDataAddress(program) {
  return PublicKey.findProgramAddressSync([program.toBytes()], LOADER_ID)[0];
}

const optionalKey = (data, tagAt) =>
  data[tagAt] === 1 ? new PublicKey(data.subarray(tagAt + 1, tagAt + 33)) : null;

function decodeBuffer(account) {
  if (!account.owner.equals(LOADER_ID) || account.data.readUInt32LE(0) !== State.Buffer) {
    throw new Error("The saved buffer address holds something else");
  }
  return { authority: optionalKey(account.data, 4), code: account.data.subarray(BUFFER_HEADER) };
}

/** Reads what is deployed at `program`, or null when nothing is. */
export async function readDeployed(connection, program) {
  const account = await connection.getAccountInfo(program);
  // A wallet can send SOL to the address before the program exists.
  if (!account || account.owner.equals(SystemProgram.programId)) return null;
  if (!account.owner.equals(LOADER_ID) || account.data.readUInt32LE(0) !== State.Program) {
    throw new Error(`${program.toBase58()} isn't an upgradeable program`);
  }
  const data = await connection.getAccountInfo(programDataAddress(program));
  if (!data) throw new Error("The program was closed. Its address can't be used again.");
  return {
    slot: data.data.readBigUInt64LE(4),
    authority: optionalKey(data.data, 12),
    code: data.data.subarray(PROGRAMDATA_HEADER),
    lamports: data.lamports,
  };
}

/** The deployed bytes can be followed by zeros when the account is larger than the program. */
export function isSameCode(deployed, so) {
  return (
    deployed.length >= so.length &&
    deployed.subarray(0, so.length).equals(so) &&
    deployed.subarray(so.length).every((byte) => byte === 0)
  );
}

async function isFeatureActive(connection, feature) {
  const account = await connection.getAccountInfo(feature);
  return account !== null && account.data[0] === 1;
}

const bufferFilePrefix = (genesis) => `market-buffer-${genesis.slice(0, 8)}-`;
const bufferFileName = (genesis, so) =>
  `${bufferFilePrefix(genesis)}${sha256(so).slice(0, 12)}-keypair.json`;

function readBufferKey(name) {
  const path = resolve(ARTIFACTS_DIR, name);
  if (!existsSync(path)) return null;
  return keypairFromNumbers(readJsonFile(path, "Buffer key"), "Buffer key");
}

/** Byte ranges of `so` that the buffer doesn't hold yet. */
export function missingChunks(so, written, chunkSize) {
  const chunks = [];
  for (let offset = 0; offset < so.length; offset += chunkSize) {
    const bytes = so.subarray(offset, offset + chunkSize);
    if (!written || !written.subarray(offset, offset + bytes.length).equals(bytes)) {
      chunks.push({ offset, bytes });
    }
  }
  return chunks;
}

/** Works out what a deploy would do and cost. Reads only. */
export async function planDeploy({ connection, genesis, so, program, payer, authority }) {
  const deployed = await readDeployed(connection, program);
  const blockers = [];

  if (sbpfVersion(so) < 3 && (await isFeatureActive(connection, NO_OLD_SBPF_FEATURE))) {
    blockers.push(
      `The .so is sBPF v${sbpfVersion(so)}. This cluster only accepts v3 (SIMD-0500). ` +
        "Build it with `node tests/market/build.mjs`.",
    );
  }

  const chunkSize = payer.equals(authority) ? CHUNK_ONE_SIGNER : CHUNK_TWO_SIGNERS;
  const bufferKey = readBufferKey(bufferFileName(genesis, so));
  const bufferAccount = bufferKey ? await connection.getAccountInfo(bufferKey.publicKey) : null;
  const buffer = bufferAccount ? decodeBuffer(bufferAccount) : null;
  if (buffer && !buffer.authority?.equals(authority)) {
    blockers.push("The unfinished buffer belongs to another authority. Use the same keypair.");
  }
  const chunks = missingChunks(so, buffer?.code, chunkSize);

  const [programRent, bufferRent, dataRent, walletRent, balance, feeProbe] = await Promise.all([
    connection.getMinimumBalanceForRentExemption(PROGRAM_SIZE),
    connection.getMinimumBalanceForRentExemption(BUFFER_HEADER + so.length),
    connection.getMinimumBalanceForRentExemption(PROGRAMDATA_HEADER + so.length),
    connection.getMinimumBalanceForRentExemption(0),
    connection.getBalance(payer),
    feePerSignature(connection, payer),
  ]);

  const resizes = await isFeatureActive(connection, RESIZE_ON_UPGRADE_FEATURE);
  let action = "deploy";
  if (deployed) action = isSameCode(deployed.code, so) ? "none" : "upgrade";
  if (action === "upgrade") {
    if (!deployed.authority) blockers.push("The program is final. Nobody can upgrade it.");
    else if (!deployed.authority.equals(authority)) {
      blockers.push(`Only ${deployed.authority.toBase58()} can upgrade this program.`);
    }
    const grows = so.length > deployed.code.length;
    if (grows && !resizes) {
      blockers.push("The new program is larger and this cluster doesn't resize on upgrade.");
    }
  }
  if (action === "deploy") {
    const programData = await connection.getAccountInfo(programDataAddress(program));
    if (programData) blockers.push("Somebody sent SOL to the program data address. Ask for help.");
  }

  const extraSigners = payer.equals(authority) ? 0 : 1;
  const signatures =
    action === "none"
      ? 0
      : (buffer ? 0 : 2) +
        chunks.length * (1 + extraSigners) +
        (action === "deploy" ? 2 : 1) +
        extraSigners;
  const fees = signatures * feeProbe;
  const paidForBuffer = bufferAccount?.lamports ?? 0;
  // The loader hands the buffer's SOL back while it pays for the program data account, so the
  // most this ever takes out of the wallet is the larger of the two.
  let kept = 0;
  if (action === "deploy") kept = programRent + dataRent;
  // A smaller program returns the rent it no longer needs, so this can be negative.
  if (action === "upgrade" && resizes) kept = dataRent - deployed.lamports;
  const peak =
    action === "deploy" ? kept : action === "upgrade" ? Math.max(bufferRent, kept) : 0;
  const needed = Math.max(0, peak - paidForBuffer) + fees;
  if (action !== "none" && balance < needed + walletRent) {
    blockers.push(
      `The payer is short of ${((needed + walletRent - balance) / 1e9).toFixed(9)} SOL.`,
    );
  }

  return {
    action,
    blockers,
    deployed,
    chunkSize,
    buffer: buffer && {
      address: bufferKey.publicKey,
      missing: chunks.length,
      lamports: paidForBuffer,
    },
    cost: {
      programRent: action === "deploy" ? programRent : 0,
      dataRent,
      bufferRent,
      fees,
      signatures,
      kept,
      needed,
      balance,
      after: balance + paidForBuffer - kept - fees,
    },
  };
}

async function feePerSignature(connection, payer) {
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const probe = new Transaction({ feePayer: payer, recentBlockhash: blockhash });
  probe.add(SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports: 0 }));
  const { value } = await connection.getFeeForMessage(probe.compileMessage(), "confirmed");
  return value ?? 5_000;
}

const WRITES_PER_SECOND = 15;
const MAX_WRITE_ROUNDS = 12;

/** Sends every missing chunk, waits, reads the buffer back and repeats until it is complete. */
async function fillBuffer({ connection, so, buffer, payer, authority, chunkSize, log }) {
  const signers = payer.publicKey.equals(authority.publicKey) ? [payer] : [payer, authority];
  let previous = Infinity;
  let stalled = 0;
  for (let round = 1; round <= MAX_WRITE_ROUNDS; round += 1) {
    const account = await connection.getAccountInfo(buffer);
    const chunks = missingChunks(so, account && decodeBuffer(account).code, chunkSize);
    if (chunks.length === 0) return;
    stalled = chunks.length < previous ? 0 : stalled + 1;
    if (stalled >= 3) break;
    previous = chunks.length;
    log(`Writing ${chunks.length} chunks (round ${round})`);

    const latest = await connection.getLatestBlockhash("confirmed");
    const signatures = [];
    let lastError;
    for (const { offset, bytes } of chunks) {
      const transaction = new Transaction({ feePayer: payer.publicKey, ...latest });
      transaction.add(writeIx(buffer, authority.publicKey, offset, bytes));
      transaction.sign(...signers);
      try {
        signatures.push(
          await connection.sendRawTransaction(transaction.serialize(), {
            skipPreflight: true,
            maxRetries: 5,
          }),
        );
      } catch (error) {
        // The next round sends this chunk again.
        lastError = error;
        await sleep(1_000);
      }
      if (signatures.length % 50 === 0) log(`  sent ${signatures.length} of ${chunks.length}`);
      await sleep(1_000 / WRITES_PER_SECOND);
    }
    if (signatures.length === 0 && lastError) log(`  the RPC refused: ${lastError.message}`);
    await settle(connection, signatures, latest.lastValidBlockHeight);
  }
  throw new Error("The buffer isn't complete yet. Run the same command again to continue.");
}

/** Waits until every signature has a result or can no longer land. */
async function settle(connection, signatures, lastValidBlockHeight) {
  let open = signatures;
  while (open.length > 0) {
    const waiting = [];
    for (let start = 0; start < open.length; start += 256) {
      const batch = open.slice(start, start + 256);
      const { value } = await connection.getSignatureStatuses(batch);
      batch.forEach((signature, index) => {
        const status = value[index];
        if (!status || (!status.err && status.confirmationStatus === "processed")) {
          waiting.push(signature);
        }
      });
    }
    open = waiting;
    if (open.length > 0) {
      if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) return;
      await sleep(1_000);
    }
  }
}

/** Creates the program account, also when somebody already sent SOL to its address. */
async function createProgramAccount(connection, payer, program) {
  const rent = await connection.getMinimumBalanceForRentExemption(PROGRAM_SIZE);
  const held = await connection.getBalance(program);
  if (held === 0) {
    return [
      SystemProgram.createAccount({
        fromPubkey: payer,
        newAccountPubkey: program,
        lamports: rent,
        space: PROGRAM_SIZE,
        programId: LOADER_ID,
      }),
    ];
  }
  const steps = [
    SystemProgram.allocate({ accountPubkey: program, space: PROGRAM_SIZE }),
    SystemProgram.assign({ accountPubkey: program, programId: LOADER_ID }),
  ];
  if (held < rent) {
    steps.unshift(
      SystemProgram.transfer({ fromPubkey: payer, toPubkey: program, lamports: rent - held }),
    );
  }
  return steps;
}

/**
 * Deploys or upgrades. The buffer key is saved before the buffer exists, so a run that stops
 * anywhere continues from the chunks already onchain.
 */
export async function deploy({ connection, genesis, so, program, payer, authority, log }) {
  const programId = program.publicKey;
  const plan = await planDeploy({
    connection,
    genesis,
    so,
    program: programId,
    payer: payer.publicKey,
    authority: authority.publicKey,
  });
  if (plan.blockers.length > 0) throw new Error(plan.blockers.join("\n"));
  if (plan.action === "none") return { action: "none", signature: null };

  const fileName = bufferFileName(genesis, so);
  let buffer = readBufferKey(fileName);
  if (!buffer) {
    buffer = Keypair.generate();
    writeSecretFile(fileName, [...buffer.secretKey]);
  }

  if (!plan.buffer) {
    const space = BUFFER_HEADER + so.length;
    await sendTransaction(
      connection,
      "Creating the buffer",
      [
        SystemProgram.createAccount({
          fromPubkey: payer.publicKey,
          newAccountPubkey: buffer.publicKey,
          lamports: await connection.getMinimumBalanceForRentExemption(space),
          space,
          programId: LOADER_ID,
        }),
        initializeBufferIx(buffer.publicKey, authority.publicKey),
      ],
      [payer, buffer],
    );
    log(`Buffer ${buffer.publicKey.toBase58()} created`);
  } else {
    log(`Continuing buffer ${buffer.publicKey.toBase58()}, ${plan.buffer.missing} chunks left`);
  }

  await fillBuffer({
    connection,
    so,
    buffer: buffer.publicKey,
    payer,
    authority,
    chunkSize: plan.chunkSize,
    log,
  });
  log("Buffer complete and read back");

  const accounts = {
    payer: payer.publicKey,
    spill: payer.publicKey,
    programData: programDataAddress(programId),
    program: programId,
    buffer: buffer.publicKey,
    authority: authority.publicKey,
    maxDataLength: so.length,
  };
  const isDeploy = plan.action === "deploy";
  const signature = await sendTransaction(
    connection,
    isDeploy ? "The deploy" : "The upgrade",
    isDeploy
      ? [
          ...(await createProgramAccount(connection, payer.publicKey, programId)),
          deployIx(accounts),
        ]
      : [upgradeIx(accounts)],
    [payer, ...(isDeploy ? [program] : []), authority].filter(
      (signer, index, all) =>
        all.findIndex((other) => other.publicKey.equals(signer.publicKey)) === index,
    ),
  );

  await eventually("the deployed program doesn't match the .so", async () => {
    const deployed = await readDeployed(connection, programId);
    return (
      deployed !== null &&
      isSameCode(deployed.code, so) &&
      deployed.authority?.equals(authority.publicKey)
    );
  });
  rmSync(resolve(ARTIFACTS_DIR, fileName));
  return { action: plan.action, signature };
}

/** Unfinished buffers of this cluster whose keys are saved here. */
export async function savedBuffers(connection, genesis) {
  const names = existsSync(ARTIFACTS_DIR) ? readdirSync(ARTIFACTS_DIR) : [];
  const buffers = [];
  for (const name of names.filter((entry) => entry.startsWith(bufferFilePrefix(genesis)))) {
    const address = readBufferKey(name).publicKey;
    const lamports = await connection.getBalance(address);
    buffers.push({ name, address, lamports });
  }
  return buffers;
}

/** Closes a buffer and returns its SOL to the payer. */
export async function closeBuffer({ connection, buffer, payer, authority }) {
  if (buffer.lamports > 0) {
    await sendTransaction(
      connection,
      "Closing the buffer",
      [closeBufferIx(buffer.address, payer.publicKey, authority.publicKey)],
      payer.publicKey.equals(authority.publicKey) ? [payer] : [payer, authority],
    );
  }
  rmSync(resolve(ARTIFACTS_DIR, buffer.name));
}

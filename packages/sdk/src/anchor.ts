import type * as AnchorModule from "@coral-xyz/anchor";
import * as anchorNamespace from "@coral-xyz/anchor";

/**
 * Anchor ships CommonJS for Node and an ES module without a default export for browsers, and
 * has no `exports` map. Plain Node therefore exposes the API only on `default`, while browser
 * bundlers expose it only as named exports. Resolve whichever one is present, so the same SDK
 * build loads in the bots and in the web client.
 */
function resolveAnchor(namespace: object): typeof AnchorModule {
  const fallback: unknown = Reflect.get(namespace, "default");
  return (fallback ?? namespace) as typeof AnchorModule;
}

const anchor = resolveAnchor(anchorNamespace);

export const BN = anchor.BN;
export const BorshCoder = anchor.BorshCoder;
export const Program = anchor.Program;
export const utils = anchor.utils;

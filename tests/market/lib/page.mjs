// Loads the code behind /market and /me from apps/web, so the test reads, sends and explains
// failures exactly like the pages do. The files are TypeScript without import extensions, which
// Node can't load by itself.
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REPO_ROOT } from "./common.mjs";

const PAGE_CODE = pathToFileURL(resolve(REPO_ROOT, "apps/web/lib")).href;
const ts = createRequire(resolve(REPO_ROOT, "package.json"))("typescript");

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && context.parentURL?.startsWith(PAGE_CODE)) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(PAGE_CODE) || !url.endsWith(".ts")) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

const load = (path) => import(`${PAGE_CODE}/${path}`);

export const { createChainSource } = await load("assets/source.ts");
export const { selectListings, listingAction } = await load("assets/listings.ts");
export const { classifyChainError } = await load("wallet/send.ts");

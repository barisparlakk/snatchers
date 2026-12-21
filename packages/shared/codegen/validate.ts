import type {
  JsonSchema,
  JsonSchemaType,
  RawGameConfig,
  ValidationResult,
} from "./types.ts";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matchesType(value: unknown, expected: JsonSchemaType): boolean {
  switch (expected) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainObject(value);
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => deepEqual(item, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => k in b && deepEqual(a[k], b[k]));
  }
  return false;
}

function resolveRef(ref: string, root: JsonSchema): JsonSchema | null {
  if (!ref.startsWith("#/")) {
    return null;
  }
  const parts = ref.slice(2).split("/");
  let current: unknown = root;
  for (const rawPart of parts) {
    const part = rawPart.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isPlainObject(current) || !(part in current)) {
      return null;
    }
    current = current[part];
  }
  return isPlainObject(current) ? (current as JsonSchema) : null;
}

function validateNode(
  data: unknown,
  schema: JsonSchema,
  root: JsonSchema,
  path: string,
  errors: string[],
): void {
  if (schema.$ref !== undefined) {
    const target = resolveRef(schema.$ref, root);
    if (!target) {
      errors.push(`${path}: unresolvable $ref "${schema.$ref}"`);
      return;
    }
    validateNode(data, target, root, path, errors);
    return;
  }

  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const ok = allowed.some((t) => matchesType(data, t));
    if (!ok) {
      errors.push(`${path}: expected type ${allowed.join(" | ")}`);
      return;
    }
  }

  if (schema.const !== undefined && !deepEqual(data, schema.const)) {
    errors.push(`${path}: must equal ${JSON.stringify(schema.const)}`);
  }

  if (
    schema.enum !== undefined &&
    !schema.enum.some((candidate) => deepEqual(data, candidate))
  ) {
    errors.push(
      `${path}: must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}`,
    );
  }

  if (typeof data === "string") {
    if (schema.minLength !== undefined && data.length < schema.minLength) {
      errors.push(`${path}: length must be >= ${schema.minLength}`);
    }
    if (schema.maxLength !== undefined && data.length > schema.maxLength) {
      errors.push(`${path}: length must be <= ${schema.maxLength}`);
    }
    if (schema.pattern !== undefined) {
      const regex = new RegExp(schema.pattern);
      if (!regex.test(data)) {
        errors.push(`${path}: must match pattern /${schema.pattern}/`);
      }
    }
  }

  if (typeof data === "number" && Number.isFinite(data)) {
    if (schema.minimum !== undefined && data < schema.minimum) {
      errors.push(`${path}: must be >= ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && data > schema.maximum) {
      errors.push(`${path}: must be <= ${schema.maximum}`);
    }
    if (
      schema.exclusiveMinimum !== undefined &&
      data <= schema.exclusiveMinimum
    ) {
      errors.push(`${path}: must be > ${schema.exclusiveMinimum}`);
    }
    if (
      schema.exclusiveMaximum !== undefined &&
      data >= schema.exclusiveMaximum
    ) {
      errors.push(`${path}: must be < ${schema.exclusiveMaximum}`);
    }
    if (schema.multipleOf !== undefined && schema.multipleOf > 0) {
      const ratio = data / schema.multipleOf;
      if (Math.abs(ratio - Math.round(ratio)) > 1e-9) {
        errors.push(`${path}: must be a multiple of ${schema.multipleOf}`);
      }
    }
  }

  if (Array.isArray(data)) {
    if (schema.minItems !== undefined && data.length < schema.minItems) {
      errors.push(`${path}: must have at least ${schema.minItems} items`);
    }
    if (schema.maxItems !== undefined && data.length > schema.maxItems) {
      errors.push(`${path}: must have at most ${schema.maxItems} items`);
    }
    if (schema.uniqueItems) {
      for (let i = 0; i < data.length; i += 1) {
        for (let j = i + 1; j < data.length; j += 1) {
          if (deepEqual(data[i], data[j])) {
            errors.push(`${path}[${j}]: duplicate item (matches index ${i})`);
          }
        }
      }
    }
    if (schema.items !== undefined) {
      for (let i = 0; i < data.length; i += 1) {
        validateNode(data[i], schema.items, root, `${path}[${i}]`, errors);
      }
    }
  }

  if (isPlainObject(data)) {
    if (schema.required !== undefined) {
      for (const key of schema.required) {
        if (!(key in data)) {
          errors.push(`${path}: missing required property "${key}"`);
        }
      }
    }

    const props = schema.properties ?? {};
    for (const [key, value] of Object.entries(data)) {
      const childPath = path === "$" ? `$.${key}` : `${path}.${key}`;
      const propSchema = props[key];
      if (propSchema !== undefined) {
        validateNode(value, propSchema, root, childPath, errors);
      } else if (schema.additionalProperties === false) {
        errors.push(`${childPath}: additional property "${key}" is not allowed`);
      } else if (isPlainObject(schema.additionalProperties)) {
        validateNode(
          value,
          schema.additionalProperties as JsonSchema,
          root,
          childPath,
          errors,
        );
      }
    }
  }
}

export function validateAgainstSchema(
  data: unknown,
  schema: JsonSchema,
): ValidationResult {
  const errors: string[] = [];
  validateNode(data, schema, schema, "$", errors);
  return { valid: errors.length === 0, errors };
}

function validateIndexedTable(
  tableName: string,
  items: ReadonlyArray<{ id: number; key: string }>,
  errors: string[],
): void {
  const seenKeys = new Set<string>();
  items.forEach((item, index) => {
    if (item.id !== index) {
      errors.push(
        `$.${tableName}[${index}].id: expected contiguous id ${index}, got ${item.id}`,
      );
    }
    if (seenKeys.has(item.key)) {
      errors.push(`$.${tableName}[${index}].key: duplicate key "${item.key}"`);
    }
    seenKeys.add(item.key);
  });
}

function validateChanceDistribution(
  tableName: string,
  items: ReadonlyArray<{ chancePct: number }>,
  errors: string[],
): void {
  let pctSum = 0;
  let bpsSum = 0;
  items.forEach((item, index) => {
    const bps = item.chancePct * 100;
    if (Math.abs(bps - Math.round(bps)) > 1e-6) {
      errors.push(
        `$.${tableName}[${index}].chancePct: ${item.chancePct} cannot be represented as integer basis points`,
      );
    }
    pctSum += item.chancePct;
    bpsSum += Math.round(bps);
  });

  if (Math.abs(pctSum - 100) > 1e-6 || bpsSum !== 10000) {
    errors.push(
      `$.${tableName}: chancePct values must sum to 100 (got ${pctSum}, ${bpsSum} bps)`,
    );
  }
}

function assertExactMilli(
  path: string,
  wholeValue: number,
  cashScale: number,
  errors: string[],
): void {
  const scaled = wholeValue * cashScale;
  if (!Number.isSafeInteger(Math.round(scaled)) || Math.abs(scaled - Math.round(scaled)) > 1e-6) {
    errors.push(
      `${path}: value ${wholeValue} * cashScale (${cashScale}) must be an exact safe integer`,
    );
  }
}

export function validateGameConfigSemantics(
  config: RawGameConfig,
): ValidationResult {
  const errors: string[] = [];

  if (config.session.minPlayers > config.session.maxPlayers) {
    errors.push(
      `$.session: minPlayers (${config.session.minPlayers}) must be <= maxPlayers (${config.session.maxPlayers})`,
    );
  }

  if (config.session.maxPlayers > config.map.baseSlotCount) {
    errors.push(
      `$.session.maxPlayers (${config.session.maxPlayers}) must be <= $.map.baseSlotCount (${config.map.baseSlotCount})`,
    );
  }

  if (config.map.worldWidthPx !== config.map.gridWidthTiles * config.map.tileSizePx) {
    errors.push(
      `$.map: worldWidthPx (${config.map.worldWidthPx}) must equal gridWidthTiles * tileSizePx (${config.map.gridWidthTiles * config.map.tileSizePx})`,
    );
  }

  if (config.map.worldHeightPx !== config.map.gridHeightTiles * config.map.tileSizePx) {
    errors.push(
      `$.map: worldHeightPx (${config.map.worldHeightPx}) must equal gridHeightTiles * tileSizePx (${config.map.gridHeightTiles * config.map.tileSizePx})`,
    );
  }

  if (config.map.baseTopCount + config.map.baseBottomCount !== config.map.baseSlotCount) {
    errors.push(
      `$.map: baseTopCount (${config.map.baseTopCount}) + baseBottomCount (${config.map.baseBottomCount}) must equal baseSlotCount (${config.map.baseSlotCount})`,
    );
  }

  const maxDoorWidth =
    config.map.baseWidthTiles - 2 * config.map.baseWallThicknessTiles;
  if (config.map.doorWidthTiles > maxDoorWidth) {
    errors.push(
      `$.map.doorWidthTiles (${config.map.doorWidthTiles}) must be <= base interior width (${maxDoorWidth})`,
    );
  }

  const expectedCarrySpeed =
    config.movement.baseSpeedPxPerSec * config.movement.carryingSpeedRatio;
  if (Math.abs(expectedCarrySpeed - config.movement.carryingSpeedPxPerSec) > 1e-6) {
    errors.push(
      `$.movement: carryingSpeedPxPerSec (${config.movement.carryingSpeedPxPerSec}) must equal baseSpeedPxPerSec * carryingSpeedRatio (${expectedCarrySpeed})`,
    );
  }

  const sendProduct =
    config.movement.clientSendRateHz * config.movement.clientSendIntervalMs;
  if (Math.abs(sendProduct - 1000) > 1e-6) {
    errors.push(
      `$.movement: clientSendRateHz (${config.movement.clientSendRateHz}) * clientSendIntervalMs (${config.movement.clientSendIntervalMs}) must equal 1000`,
    );
  }

  if (config.conveyor.rideDurationMs < config.conveyor.spawnIntervalMs) {
    errors.push(
      `$.conveyor: rideDurationMs (${config.conveyor.rideDurationMs}) must be >= spawnIntervalMs (${config.conveyor.spawnIntervalMs})`,
    );
  }

  if (config.economy.incomeSettleIntervalMs % config.timing.crankIntervalMs !== 0) {
    errors.push(
      `$.economy.incomeSettleIntervalMs (${config.economy.incomeSettleIntervalMs}) must be a multiple of $.timing.crankIntervalMs (${config.timing.crankIntervalMs})`,
    );
  }

  const cashScale = config.economy.cashScale;
  assertExactMilli(
    "$.economy.startingCash",
    config.economy.startingCash,
    cashScale,
    errors,
  );
  assertExactMilli(
    "$.insurance.cost",
    config.insurance.cost,
    cashScale,
    errors,
  );

  validateIndexedTable("rarities", config.rarities, errors);
  validateChanceDistribution("rarities", config.rarities, errors);

  validateIndexedTable("mutations", config.mutations, errors);
  validateChanceDistribution("mutations", config.mutations, errors);

  validateIndexedTable("species", config.species, errors);
  let totalSpawnWeight = 0;
  config.species.forEach((entry, index) => {
    totalSpawnWeight += entry.spawnWeight;
    assertExactMilli(
      `$.species[${index}].basePrice`,
      entry.basePrice,
      cashScale,
      errors,
    );
    assertExactMilli(
      `$.species[${index}].baseIncomePerSec`,
      entry.baseIncomePerSec,
      cashScale,
      errors,
    );
  });
  if (totalSpawnWeight <= 0) {
    errors.push("$.species: total spawnWeight must be > 0");
  }

  if (!config.bots.difficulties.includes(config.bots.defaultDifficulty)) {
    errors.push(
      `$.bots.defaultDifficulty ("${config.bots.defaultDifficulty}") must be one of $.bots.difficulties`,
    );
  }

  return { valid: errors.length === 0, errors };
}

export function validateGameConfig(
  data: unknown,
  schema: JsonSchema,
): ValidationResult {
  const schemaResult = validateAgainstSchema(data, schema);
  if (!schemaResult.valid) {
    return schemaResult;
  }
  return validateGameConfigSemantics(data as RawGameConfig);
}

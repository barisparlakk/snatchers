import type {
  JsonSchema,
  JsonSchemaType,
  RawArenaData,
  RawGameConfig,
  RawPoint,
  RawRect,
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

  if (schema.enum !== undefined && !schema.enum.some((candidate) => deepEqual(data, candidate))) {
    errors.push(`${path}: must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}`);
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
    if (schema.exclusiveMinimum !== undefined && data <= schema.exclusiveMinimum) {
      errors.push(`${path}: must be > ${schema.exclusiveMinimum}`);
    }
    if (schema.exclusiveMaximum !== undefined && data >= schema.exclusiveMaximum) {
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
        validateNode(value, schema.additionalProperties as JsonSchema, root, childPath, errors);
      }
    }
  }
}

export function validateAgainstSchema(data: unknown, schema: JsonSchema): ValidationResult {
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
      errors.push(`$.${tableName}[${index}].id: expected contiguous id ${index}, got ${item.id}`);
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
    errors.push(`$.${tableName}: chancePct values must sum to 100 (got ${pctSum}, ${bpsSum} bps)`);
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

export function validateGameConfigSemantics(config: RawGameConfig): ValidationResult {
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

  const maxDoorWidth = config.map.baseWidthTiles - 2 * config.map.baseWallThicknessTiles;
  if (config.map.doorWidthTiles > maxDoorWidth) {
    errors.push(
      `$.map.doorWidthTiles (${config.map.doorWidthTiles}) must be <= base interior width (${maxDoorWidth})`,
    );
  }

  const expectedCarrySpeed = config.movement.baseSpeedPxPerSec * config.movement.carryingSpeedRatio;
  if (Math.abs(expectedCarrySpeed - config.movement.carryingSpeedPxPerSec) > 1e-6) {
    errors.push(
      `$.movement: carryingSpeedPxPerSec (${config.movement.carryingSpeedPxPerSec}) must equal baseSpeedPxPerSec * carryingSpeedRatio (${expectedCarrySpeed})`,
    );
  }

  const sendProduct = config.movement.clientSendRateHz * config.movement.clientSendIntervalMs;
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
  assertExactMilli("$.economy.startingCash", config.economy.startingCash, cashScale, errors);
  assertExactMilli("$.insurance.cost", config.insurance.cost, cashScale, errors);

  validateIndexedTable("rarities", config.rarities, errors);
  validateChanceDistribution("rarities", config.rarities, errors);

  validateIndexedTable("mutations", config.mutations, errors);
  validateChanceDistribution("mutations", config.mutations, errors);

  validateIndexedTable("species", config.species, errors);
  let totalSpawnWeight = 0;
  config.species.forEach((entry, index) => {
    totalSpawnWeight += entry.spawnWeight;
    assertExactMilli(`$.species[${index}].basePrice`, entry.basePrice, cashScale, errors);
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

export function validateGameConfig(data: unknown, schema: JsonSchema): ValidationResult {
  const schemaResult = validateAgainstSchema(data, schema);
  if (!schemaResult.valid) {
    return schemaResult;
  }
  return validateGameConfigSemantics(data as RawGameConfig);
}

function assertU16(path: string, value: unknown, errors: string[]): void {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xffff) {
    errors.push(`${path}: expected u16 integer (0..65535), got ${String(value)}`);
  }
}

function assertPointU16(path: string, point: RawPoint | undefined, errors: string[]): void {
  if (!isPlainObject(point)) {
    errors.push(`${path}: expected point object`);
    return;
  }
  assertU16(`${path}.x`, point.x, errors);
  assertU16(`${path}.y`, point.y, errors);
}

function assertRectU16(path: string, rect: RawRect | undefined, errors: string[]): void {
  if (!isPlainObject(rect)) {
    errors.push(`${path}: expected rect object`);
    return;
  }
  assertU16(`${path}.x`, rect.x, errors);
  assertU16(`${path}.y`, rect.y, errors);
  assertU16(`${path}.w`, rect.w, errors);
  assertU16(`${path}.h`, rect.h, errors);
}

export function validateArenaAgainstConfig(
  arena: RawArenaData,
  config: RawGameConfig,
): ValidationResult {
  const errors: string[] = [];

  if (arena.tileSize !== config.map.tileSizePx) {
    errors.push(
      `$.arena.tileSize (${arena.tileSize}) must equal game-config map.tileSizePx (${config.map.tileSizePx})`,
    );
  }
  if (arena.widthTiles !== config.map.gridWidthTiles) {
    errors.push(
      `$.arena.widthTiles (${arena.widthTiles}) must equal game-config map.gridWidthTiles (${config.map.gridWidthTiles})`,
    );
  }
  if (arena.heightTiles !== config.map.gridHeightTiles) {
    errors.push(
      `$.arena.heightTiles (${arena.heightTiles}) must equal game-config map.gridHeightTiles (${config.map.gridHeightTiles})`,
    );
  }
  if (arena.widthPx !== config.map.worldWidthPx) {
    errors.push(
      `$.arena.widthPx (${arena.widthPx}) must equal game-config map.worldWidthPx (${config.map.worldWidthPx})`,
    );
  }
  if (arena.heightPx !== config.map.worldHeightPx) {
    errors.push(
      `$.arena.heightPx (${arena.heightPx}) must equal game-config map.worldHeightPx (${config.map.worldHeightPx})`,
    );
  }

  const expectedBitCount = arena.widthTiles * arena.heightTiles;
  const expectedByteCount = Math.ceil(expectedBitCount / 8);

  if (arena.wallBitmap.encoding !== "packed-lsb-first") {
    errors.push(
      `$.arena.wallBitmap.encoding: expected "packed-lsb-first", got ${JSON.stringify(arena.wallBitmap.encoding)}`,
    );
  }
  if (arena.wallBitmap.order !== "row-major") {
    errors.push(
      `$.arena.wallBitmap.order: expected "row-major", got ${JSON.stringify(arena.wallBitmap.order)}`,
    );
  }
  if (arena.wallBitmap.bitCount !== expectedBitCount) {
    errors.push(
      `$.arena.wallBitmap.bitCount (${arena.wallBitmap.bitCount}) must equal ${expectedBitCount}`,
    );
  }
  if (arena.wallBitmap.byteCount !== expectedByteCount) {
    errors.push(
      `$.arena.wallBitmap.byteCount (${arena.wallBitmap.byteCount}) must equal ${expectedByteCount}`,
    );
  }
  if (!Array.isArray(arena.wallBitmap.bytes)) {
    errors.push("$.arena.wallBitmap.bytes: expected array");
  } else {
    if (arena.wallBitmap.bytes.length !== expectedByteCount) {
      errors.push(
        `$.arena.wallBitmap.bytes.length (${arena.wallBitmap.bytes.length}) must equal ${expectedByteCount}`,
      );
    }
    arena.wallBitmap.bytes.forEach((b, idx) => {
      if (typeof b !== "number" || !Number.isInteger(b) || b < 0 || b > 255) {
        errors.push(`$.arena.wallBitmap.bytes[${idx}]: expected u8 (0..255), got ${String(b)}`);
      }
    });
  }

  assertRectU16("$.arena.plaza.tileRect", arena.plaza?.tileRect, errors);
  assertRectU16("$.arena.plaza.pxRect", arena.plaza?.pxRect, errors);

  assertRectU16("$.arena.belt.tileRect", arena.belt?.tileRect, errors);
  assertRectU16("$.arena.belt.pxRect", arena.belt?.pxRect, errors);
  assertPointU16("$.arena.belt.startPx", arena.belt?.startPx, errors);
  assertPointU16("$.arena.belt.endPx", arena.belt?.endPx, errors);
  assertPointU16("$.arena.belt.spawnPx", arena.belt?.spawnPx, errors);
  assertU16("$.arena.belt.lengthPx", arena.belt?.lengthPx, errors);

  if (!Array.isArray(arena.bases)) {
    errors.push("$.arena.bases: expected array");
  } else {
    if (arena.bases.length !== config.map.baseSlotCount) {
      errors.push(
        `$.arena.bases.length (${arena.bases.length}) must equal game-config map.baseSlotCount (${config.map.baseSlotCount})`,
      );
    }

    let topCount = 0;
    let bottomCount = 0;
    arena.bases.forEach((base, i) => {
      const prefix = `$.arena.bases[${i}]`;
      if (base.index !== i) {
        errors.push(`${prefix}.index: expected ${i}, got ${base.index}`);
      }
      if (base.side === "top") {
        topCount += 1;
      } else if (base.side === "bottom") {
        bottomCount += 1;
      } else {
        errors.push(`${prefix}.side: expected "top" or "bottom", got ${String(base.side)}`);
      }

      assertRectU16(`${prefix}.tileRect`, base.tileRect, errors);
      assertRectU16(`${prefix}.pxRect`, base.pxRect, errors);
      assertRectU16(`${prefix}.interiorTileRect`, base.interiorTileRect, errors);
      assertRectU16(`${prefix}.interiorPxRect`, base.interiorPxRect, errors);
      assertPointU16(`${prefix}.spawn`, base.spawn, errors);
      assertPointU16(`${prefix}.kiosk`, base.kiosk, errors);

      if (base.tileRect.w !== config.map.baseWidthTiles) {
        errors.push(
          `${prefix}.tileRect.w (${base.tileRect.w}) must equal baseWidthTiles (${config.map.baseWidthTiles})`,
        );
      }
      if (base.tileRect.h !== config.map.baseHeightTiles) {
        errors.push(
          `${prefix}.tileRect.h (${base.tileRect.h}) must equal baseHeightTiles (${config.map.baseHeightTiles})`,
        );
      }

      assertRectU16(`${prefix}.door.tileRect`, base.door.tileRect, errors);
      assertRectU16(`${prefix}.door.pxRect`, base.door.pxRect, errors);
      assertU16(`${prefix}.door.line.x1`, base.door.line.x1, errors);
      assertU16(`${prefix}.door.line.y1`, base.door.line.y1, errors);
      assertU16(`${prefix}.door.line.x2`, base.door.line.x2, errors);
      assertU16(`${prefix}.door.line.y2`, base.door.line.y2, errors);

      if (base.door.tiles.length !== config.map.doorWidthTiles) {
        errors.push(
          `${prefix}.door.tiles.length (${base.door.tiles.length}) must equal doorWidthTiles (${config.map.doorWidthTiles})`,
        );
      }
      base.door.tiles.forEach((t, ti) => {
        assertPointU16(`${prefix}.door.tiles[${ti}]`, t, errors);
      });

      const expectedNy = base.side === "top" ? -1 : 1;
      if (base.door.inwardNormal.x !== 0 || base.door.inwardNormal.y !== expectedNy) {
        errors.push(
          `${prefix}.door.inwardNormal: expected (0, ${expectedNy}), got (${base.door.inwardNormal.x}, ${base.door.inwardNormal.y})`,
        );
      }

      if (base.pedestals.length !== config.map.pedestalsPerBase) {
        errors.push(
          `${prefix}.pedestals.length (${base.pedestals.length}) must equal pedestalsPerBase (${config.map.pedestalsPerBase})`,
        );
      }
      base.pedestals.forEach((ped, pi) => {
        const pedPrefix = `${prefix}.pedestals[${pi}]`;
        if (ped.index !== pi) {
          errors.push(`${pedPrefix}.index: expected ${pi}, got ${ped.index}`);
        }
        assertPointU16(`${pedPrefix}.tile`, ped.tile, errors);
        assertPointU16(`${pedPrefix}.px`, ped.px, errors);
      });
    });

    if (topCount !== config.map.baseTopCount) {
      errors.push(
        `$.arena.bases: top base count (${topCount}) must equal baseTopCount (${config.map.baseTopCount})`,
      );
    }
    if (bottomCount !== config.map.baseBottomCount) {
      errors.push(
        `$.arena.bases: bottom base count (${bottomCount}) must equal baseBottomCount (${config.map.baseBottomCount})`,
      );
    }
  }

  return { valid: errors.length === 0, errors };
}

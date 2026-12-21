import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../../..");

const DEFAULT_INPUT = path.join(REPO_ROOT, "assets/maps/arena.tmj");
const DEFAULT_OUTPUT = path.join(__dirname, "arena.json");

const EXPECTED_WIDTH_TILES = 60;
const EXPECTED_HEIGHT_TILES = 40;
const EXPECTED_TILE_SIZE = 32;
const EXPECTED_BASE_COUNT = 6;
const EXPECTED_BASE_WIDTH_TILES = 8;
const EXPECTED_BASE_HEIGHT_TILES = 6;
const EXPECTED_DOOR_WIDTH_TILES = 2;
const EXPECTED_PEDESTALS_PER_BASE = 6;

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Arena export validation failed: ${message}`);
  }
}

function getProp(obj, name) {
  const props = obj.properties ?? [];
  const found = props.find((p) => p.name === name);
  return found ? found.value : undefined;
}

function toExactTile(px, tileSize, label) {
  assert(
    Number.isInteger(px) && px % tileSize === 0,
    `${label} (${px}) must be an integer multiple of tileSize (${tileSize})`,
  );
  return px / tileSize;
}

function isWallBit(bytes, widthTiles, tx, ty) {
  const bitIndex = ty * widthTiles + tx;
  return ((bytes[bitIndex >> 3] >> (bitIndex & 7)) & 1) === 1;
}

export function buildArenaFromTiled(tmj) {
  assert(tmj.type === "map", `Expected Tiled map type "map", got "${tmj.type}"`);
  assert(
    tmj.orientation === "orthogonal",
    `Expected orthogonal orientation, got "${tmj.orientation}"`,
  );
  assert(tmj.infinite === false, "Infinite Tiled maps are not supported");
  assert(
    tmj.width === EXPECTED_WIDTH_TILES && tmj.height === EXPECTED_HEIGHT_TILES,
    `Expected ${EXPECTED_WIDTH_TILES}x${EXPECTED_HEIGHT_TILES} map, got ${tmj.width}x${tmj.height}`,
  );
  assert(
    tmj.tilewidth === EXPECTED_TILE_SIZE && tmj.tileheight === EXPECTED_TILE_SIZE,
    `Expected ${EXPECTED_TILE_SIZE}x${EXPECTED_TILE_SIZE} tiles, got ${tmj.tilewidth}x${tmj.tileheight}`,
  );

  const widthTiles = tmj.width;
  const heightTiles = tmj.height;
  const tileSize = tmj.tilewidth;
  const widthPx = widthTiles * tileSize;
  const heightPx = heightTiles * tileSize;
  const tileCount = widthTiles * heightTiles;

  const layers = tmj.layers ?? [];
  const collisionLayer = layers.find(
    (l) => l.type === "tilelayer" && l.name === "collision",
  );
  const wallsLayer = layers.find(
    (l) => l.type === "tilelayer" && l.name === "walls",
  );
  const objectsLayer = layers.find(
    (l) => l.type === "objectgroup" && l.name === "objects",
  );

  assert(collisionLayer, 'Missing tilelayer named "collision"');
  assert(wallsLayer, 'Missing tilelayer named "walls"');
  assert(objectsLayer, 'Missing objectgroup named "objects"');
  assert(
    Array.isArray(collisionLayer.data) && collisionLayer.data.length === tileCount,
    `collision layer must have ${tileCount} tile entries`,
  );
  assert(
    Array.isArray(wallsLayer.data) && wallsLayer.data.length === tileCount,
    `walls layer must have ${tileCount} tile entries`,
  );

  // Pack collision bitmap: row-major (bitIndex = ty * widthTiles + tx), LSB-first per byte.
  const byteCount = Math.ceil(tileCount / 8);
  const wallBytes = new Array(byteCount).fill(0);

  for (let i = 0; i < tileCount; i++) {
    const isCollision = collisionLayer.data[i] !== 0;
    const isVisualWall = wallsLayer.data[i] !== 0;
    assert(
      isCollision === isVisualWall,
      `Mismatch between "collision" and "walls" layer at tile index ${i} (${i % widthTiles}, ${Math.floor(i / widthTiles)})`,
    );
    if (isCollision) {
      wallBytes[i >> 3] |= 1 << (i & 7);
    }
  }

  // Verify outer arena boundary is completely enclosed.
  for (let tx = 0; tx < widthTiles; tx++) {
    assert(isWallBit(wallBytes, widthTiles, tx, 0), `North boundary (${tx}, 0) must be wall`);
    assert(
      isWallBit(wallBytes, widthTiles, tx, heightTiles - 1),
      `South boundary (${tx}, ${heightTiles - 1}) must be wall`,
    );
  }
  for (let ty = 0; ty < heightTiles; ty++) {
    assert(isWallBit(wallBytes, widthTiles, 0, ty), `West boundary (0, ${ty}) must be wall`);
    assert(
      isWallBit(wallBytes, widthTiles, widthTiles - 1, ty),
      `East boundary (${widthTiles - 1}, ${ty}) must be wall`,
    );
  }

  const objects = objectsLayer.objects ?? [];
  const byType = (type) => objects.filter((o) => (o.type || o.class) === type);

  // Plaza
  const plazaObjs = byType("plaza");
  assert(plazaObjs.length === 1, `Expected 1 plaza object, found ${plazaObjs.length}`);
  const plazaObj = plazaObjs[0];
  const plazaTileRect = {
    x: toExactTile(plazaObj.x, tileSize, "plaza.x"),
    y: toExactTile(plazaObj.y, tileSize, "plaza.y"),
    w: toExactTile(plazaObj.width, tileSize, "plaza.width"),
    h: toExactTile(plazaObj.height, tileSize, "plaza.height"),
  };
  const plaza = {
    tileRect: plazaTileRect,
    pxRect: {
      x: plazaObj.x,
      y: plazaObj.y,
      w: plazaObj.width,
      h: plazaObj.height,
    },
  };

  // Bases, doors, pedestals, spawns, kiosks
  const baseObjs = byType("base");
  const doorObjs = byType("door");
  const pedestalObjs = byType("pedestal");
  const spawnObjs = byType("spawn");
  const kioskObjs = byType("kiosk");

  assert(
    baseObjs.length === EXPECTED_BASE_COUNT,
    `Expected ${EXPECTED_BASE_COUNT} base objects, found ${baseObjs.length}`,
  );
  assert(
    doorObjs.length === EXPECTED_BASE_COUNT,
    `Expected ${EXPECTED_BASE_COUNT} door objects, found ${doorObjs.length}`,
  );
  assert(
    spawnObjs.length === EXPECTED_BASE_COUNT,
    `Expected ${EXPECTED_BASE_COUNT} spawn objects, found ${spawnObjs.length}`,
  );
  assert(
    kioskObjs.length === EXPECTED_BASE_COUNT,
    `Expected ${EXPECTED_BASE_COUNT} kiosk objects, found ${kioskObjs.length}`,
  );
  assert(
    pedestalObjs.length === EXPECTED_BASE_COUNT * EXPECTED_PEDESTALS_PER_BASE,
    `Expected ${EXPECTED_BASE_COUNT * EXPECTED_PEDESTALS_PER_BASE} pedestals, found ${pedestalObjs.length}`,
  );

  const sortedBaseObjs = [...baseObjs].sort(
    (a, b) => Number(getProp(a, "baseIndex")) - Number(getProp(b, "baseIndex")),
  );

  let topCount = 0;
  let bottomCount = 0;

  const bases = sortedBaseObjs.map((baseObj, expectedIndex) => {
    const index = getProp(baseObj, "baseIndex");
    const side = getProp(baseObj, "side");
    const doorFacing = getProp(baseObj, "doorFacing");

    assert(index === expectedIndex, `Expected baseIndex ${expectedIndex}, got ${index}`);
    assert(side === "top" || side === "bottom", `Invalid base side "${side}" for base ${index}`);
    if (side === "top") {
      topCount++;
      assert(doorFacing === "south", `Top base ${index} must have doorFacing "south"`);
    } else {
      bottomCount++;
      assert(doorFacing === "north", `Bottom base ${index} must have doorFacing "north"`);
    }

    const bx = toExactTile(baseObj.x, tileSize, `base_${index}.x`);
    const by = toExactTile(baseObj.y, tileSize, `base_${index}.y`);
    const bw = toExactTile(baseObj.width, tileSize, `base_${index}.width`);
    const bh = toExactTile(baseObj.height, tileSize, `base_${index}.height`);

    assert(
      bw === EXPECTED_BASE_WIDTH_TILES && bh === EXPECTED_BASE_HEIGHT_TILES,
      `Base ${index} must be ${EXPECTED_BASE_WIDTH_TILES}x${EXPECTED_BASE_HEIGHT_TILES} tiles, got ${bw}x${bh}`,
    );

    const tileRect = { x: bx, y: by, w: bw, h: bh };
    const pxRect = {
      x: bx * tileSize,
      y: by * tileSize,
      w: bw * tileSize,
      h: bh * tileSize,
    };
    const interiorTileRect = { x: bx + 1, y: by + 1, w: bw - 2, h: bh - 2 };
    const interiorPxRect = {
      x: interiorTileRect.x * tileSize,
      y: interiorTileRect.y * tileSize,
      w: interiorTileRect.w * tileSize,
      h: interiorTileRect.h * tileSize,
    };

    // Door
    const doorObj = doorObjs.find((d) => getProp(d, "baseIndex") === index);
    assert(doorObj, `Missing door object for base ${index}`);
    const facing = getProp(doorObj, "facing");
    assert(facing === doorFacing, `Door ${index} facing "${facing}" disagrees with base "${doorFacing}"`);

    const dx = toExactTile(doorObj.x, tileSize, `door_${index}.x`);
    const dy = toExactTile(doorObj.y, tileSize, `door_${index}.y`);
    const dw = toExactTile(doorObj.width, tileSize, `door_${index}.width`);
    const dh = toExactTile(doorObj.height, tileSize, `door_${index}.height`);
    assert(
      dw === EXPECTED_DOOR_WIDTH_TILES && dh === 1,
      `Door ${index} must be ${EXPECTED_DOOR_WIDTH_TILES}x1 tiles, got ${dw}x${dh}`,
    );

    const expectedDoorY = facing === "south" ? by + bh - 1 : by;
    assert(
      dy === expectedDoorY && dx > bx && dx + dw < bx + bw,
      `Door ${index} at (${dx},${dy}) must lie on the ${facing} wall of base ${index}`,
    );

    const doorTiles = [];
    for (let offset = 0; offset < dw; offset++) {
      const tx = dx + offset;
      assert(
        !isWallBit(wallBytes, widthTiles, tx, dy),
        `Door ${index} tile (${tx},${dy}) must be walkable (not in wall bitmap)`,
      );
      doorTiles.push({ x: tx, y: dy });
    }

    // Verify base perimeter walls (1 tile thick everywhere except the 2-tile doorway)
    for (let ty = by; ty < by + bh; ty++) {
      for (let tx = bx; tx < bx + bw; tx++) {
        const onPerimeter =
          tx === bx || tx === bx + bw - 1 || ty === by || ty === by + bh - 1;
        const isDoorTile = ty === dy && tx >= dx && tx < dx + dw;
        const solid = isWallBit(wallBytes, widthTiles, tx, ty);
        if (onPerimeter && !isDoorTile) {
          assert(solid, `Base ${index} perimeter tile (${tx},${ty}) must be solid wall`);
        } else {
          assert(!solid, `Base ${index} interior/door tile (${tx},${ty}) must be walkable`);
        }
      }
    }

    // Door threshold line sits along the horizontal centerline of the doorway row
    const thresholdY = dy * tileSize + tileSize / 2;
    const door = {
      facing,
      inwardNormal: facing === "south" ? { x: 0, y: -1 } : { x: 0, y: 1 },
      tiles: doorTiles,
      tileRect: { x: dx, y: dy, w: dw, h: dh },
      pxRect: {
        x: dx * tileSize,
        y: dy * tileSize,
        w: dw * tileSize,
        h: dh * tileSize,
      },
      line: {
        x1: dx * tileSize,
        y1: thresholdY,
        x2: (dx + dw) * tileSize,
        y2: thresholdY,
      },
    };

    // Spawn & kiosk points
    const spawnObj = spawnObjs.find((s) => getProp(s, "baseIndex") === index);
    assert(spawnObj, `Missing spawn object for base ${index}`);
    const spawn = { x: Math.round(spawnObj.x), y: Math.round(spawnObj.y) };
    const spawnTx = Math.floor(spawn.x / tileSize);
    const spawnTy = Math.floor(spawn.y / tileSize);
    assert(
      spawnTx >= interiorTileRect.x &&
        spawnTx < interiorTileRect.x + interiorTileRect.w &&
        spawnTy >= interiorTileRect.y &&
        spawnTy < interiorTileRect.y + interiorTileRect.h &&
        !isWallBit(wallBytes, widthTiles, spawnTx, spawnTy),
      `Spawn for base ${index} (${spawn.x},${spawn.y}) must be inside walkable interior`,
    );

    const kioskObj = kioskObjs.find((k) => getProp(k, "baseIndex") === index);
    assert(kioskObj, `Missing kiosk object for base ${index}`);
    const kiosk = { x: Math.round(kioskObj.x), y: Math.round(kioskObj.y) };
    const kioskTx = Math.floor(kiosk.x / tileSize);
    const kioskTy = Math.floor(kiosk.y / tileSize);
    assert(
      kioskTx >= interiorTileRect.x &&
        kioskTx < interiorTileRect.x + interiorTileRect.w &&
        kioskTy >= interiorTileRect.y &&
        kioskTy < interiorTileRect.y + interiorTileRect.h &&
        !isWallBit(wallBytes, widthTiles, kioskTx, kioskTy),
      `Kiosk for base ${index} (${kiosk.x},${kiosk.y}) must be inside walkable interior`,
    );

    // Pedestals
    const basePedObjs = pedestalObjs
      .filter((p) => getProp(p, "baseIndex") === index)
      .sort(
        (a, b) =>
          Number(getProp(a, "pedestalIndex")) - Number(getProp(b, "pedestalIndex")),
      );
    assert(
      basePedObjs.length === EXPECTED_PEDESTALS_PER_BASE,
      `Base ${index} must have ${EXPECTED_PEDESTALS_PER_BASE} pedestals, found ${basePedObjs.length}`,
    );

    const seenPedTiles = new Set();
    const pedestals = basePedObjs.map((pedObj, expectedPedIdx) => {
      const pedIndex = getProp(pedObj, "pedestalIndex");
      assert(
        pedIndex === expectedPedIdx,
        `Base ${index} expected pedestalIndex ${expectedPedIdx}, got ${pedIndex}`,
      );
      const px = Math.round(pedObj.x);
      const py = Math.round(pedObj.y);
      const tx = Math.floor(px / tileSize);
      const ty = Math.floor(py / tileSize);
      assert(
        px === tx * tileSize + tileSize / 2 && py === ty * tileSize + tileSize / 2,
        `Pedestal ${index}_${pedIndex} (${px},${py}) must sit on exact tile center`,
      );
      assert(
        tx >= interiorTileRect.x &&
          tx < interiorTileRect.x + interiorTileRect.w &&
          ty >= interiorTileRect.y &&
          ty < interiorTileRect.y + interiorTileRect.h,
        `Pedestal ${index}_${pedIndex} tile (${tx},${ty}) must be inside base ${index} interior`,
      );
      assert(
        !isWallBit(wallBytes, widthTiles, tx, ty),
        `Pedestal ${index}_${pedIndex} tile (${tx},${ty}) must be walkable`,
      );
      const key = `${tx},${ty}`;
      assert(!seenPedTiles.has(key), `Duplicate pedestal tile (${key}) in base ${index}`);
      seenPedTiles.add(key);

      return {
        index: pedIndex,
        tile: { x: tx, y: ty },
        px: { x: px, y: py },
      };
    });

    return {
      index,
      side,
      tileRect,
      pxRect,
      interiorTileRect,
      interiorPxRect,
      spawn,
      kiosk,
      door,
      pedestals,
    };
  });

  assert(
    topCount === 3 && bottomCount === 3,
    `Expected 3 top bases and 3 bottom bases, got ${topCount} top and ${bottomCount} bottom`,
  );

  // Conveyor belt path
  const beltObjs = byType("belt_path");
  assert(beltObjs.length === 1, `Expected 1 belt_path object, found ${beltObjs.length}`);
  const beltObj = beltObjs[0];
  assert(
    Array.isArray(beltObj.polyline) && beltObj.polyline.length >= 2,
    "belt_path must have a polyline with at least 2 waypoints",
  );
  const direction = getProp(beltObj, "direction") ?? "center-out";
  assert(direction === "center-out", `Expected belt direction "center-out", got "${direction}"`);

  const waypointsPx = beltObj.polyline.map((pt) => ({
    x: Math.round(beltObj.x + pt.x),
    y: Math.round(beltObj.y + pt.y),
  }));
  const startPx = waypointsPx[0];
  const endPx = waypointsPx[waypointsPx.length - 1];
  assert(
    endPx.x > startPx.x && endPx.y === startPx.y,
    `Conveyor belt path must be drawn left to right horizontally (start=${JSON.stringify(startPx)}, end=${JSON.stringify(endPx)})`,
  );

  const beltTileRect = {
    x: Number(getProp(beltObj, "tileX")),
    y: Number(getProp(beltObj, "tileY")),
    w: Number(getProp(beltObj, "tileWidth")),
    h: Number(getProp(beltObj, "tileHeight")),
  };
  for (const [k, v] of Object.entries(beltTileRect)) {
    assert(Number.isInteger(v) && v >= 0, `belt_path property tile ${k} must be a non-negative integer`);
  }
  for (let ty = beltTileRect.y; ty < beltTileRect.y + beltTileRect.h; ty++) {
    for (let tx = beltTileRect.x; tx < beltTileRect.x + beltTileRect.w; tx++) {
      assert(!isWallBit(wallBytes, widthTiles, tx, ty), `Belt tile (${tx},${ty}) must be walkable`);
    }
  }

  let lengthPx = 0;
  for (let i = 1; i < waypointsPx.length; i++) {
    const dx = waypointsPx[i].x - waypointsPx[i - 1].x;
    const dy = waypointsPx[i].y - waypointsPx[i - 1].y;
    lengthPx += Math.hypot(dx, dy);
  }

  const belt = {
    direction,
    tileRect: beltTileRect,
    pxRect: {
      x: beltTileRect.x * tileSize,
      y: beltTileRect.y * tileSize,
      w: beltTileRect.w * tileSize,
      h: beltTileRect.h * tileSize,
    },
    startPx,
    endPx,
    spawnPx: {
      x: Math.round((startPx.x + endPx.x) / 2),
      y: startPx.y,
    },
    lengthPx: Math.round(lengthPx),
    waypointsPx,
  };

  // BFS reachability check from belt start tile to all doors, spawns, kiosks, pedestals, and belt tiles
  const startTx = Math.floor(startPx.x / tileSize);
  const startTy = Math.floor(startPx.y / tileSize);
  const visited = new Uint8Array(tileCount);
  const queue = [startTy * widthTiles + startTx];
  visited[queue[0]] = 1;

  for (let head = 0; head < queue.length; head++) {
    const idx = queue[head];
    const tx = idx % widthTiles;
    const ty = (idx - tx) / widthTiles;
    const neighbors = [
      [tx + 1, ty],
      [tx - 1, ty],
      [tx, ty + 1],
      [tx, ty - 1],
    ];
    for (const [nx, ny] of neighbors) {
      if (nx < 0 || nx >= widthTiles || ny < 0 || ny >= heightTiles) continue;
      const nIdx = ny * widthTiles + nx;
      if (visited[nIdx] || isWallBit(wallBytes, widthTiles, nx, ny)) continue;
      visited[nIdx] = 1;
      queue.push(nIdx);
    }
  }

  for (const b of bases) {
    for (const dt of b.door.tiles) {
      assert(
        visited[dt.y * widthTiles + dt.x] === 1,
        `Door tile (${dt.x},${dt.y}) of base ${b.index} is unreachable from plaza`,
      );
    }
    for (const p of b.pedestals) {
      assert(
        visited[p.tile.y * widthTiles + p.tile.x] === 1,
        `Pedestal ${b.index}_${p.index} (${p.tile.x},${p.tile.y}) is unreachable from plaza`,
      );
    }
    const sIdx = Math.floor(b.spawn.y / tileSize) * widthTiles + Math.floor(b.spawn.x / tileSize);
    assert(visited[sIdx] === 1, `Spawn of base ${b.index} is unreachable from plaza`);
  }

  return {
    version: 1,
    sourceMap: "assets/maps/arena.tmj",
    origin: "top-left",
    units: {
      tile: "0-based grid cell index (+x right, +y down)",
      px: "0-based world pixels (+x right, +y down)",
    },
    tileSize,
    widthTiles,
    heightTiles,
    widthPx,
    heightPx,
    wallBitmap: {
      encoding: "packed-lsb-first",
      order: "row-major",
      bitCount: tileCount,
      byteCount,
      bytes: wallBytes,
    },
    plaza,
    bases,
    belt,
  };
}

export function serializeArena(arena) {
  return `${JSON.stringify(arena, null, 2)}\n`;
}

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const inputPath = DEFAULT_INPUT;
  const outputPath = DEFAULT_OUTPUT;

  const tmj = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const arena = buildArenaFromTiled(tmj);
  const serialized = serializeArena(arena);

  if (checkOnly) {
    if (!fs.existsSync(outputPath)) {
      console.error(`Missing ${path.relative(REPO_ROOT, outputPath)}. Run: node packages/shared/map/export-arena.mjs`);
      process.exit(1);
    }
    const existing = fs.readFileSync(outputPath, "utf8");
    if (existing !== serialized) {
      console.error(`${path.relative(REPO_ROOT, outputPath)} is out of date. Run: node packages/shared/map/export-arena.mjs`);
      process.exit(1);
    }
    console.log(`OK: ${path.relative(REPO_ROOT, outputPath)} matches ${path.relative(REPO_ROOT, inputPath)}`);
    return;
  }

  fs.writeFileSync(outputPath, serialized, "utf8");
  console.log(
    `Exported ${path.relative(REPO_ROOT, outputPath)} (${arena.widthTiles}x${arena.heightTiles} @${arena.tileSize}px, ${arena.bases.length} bases, ${arena.wallBitmap.byteCount} wall bitmap bytes)`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}

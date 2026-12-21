import { deflateSync, inflateSync } from "node:zlib";

export const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface PngHeaderInfo {
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colorType: number;
  readonly interlace: number;
}

export interface EncodePngOptions {
  /** Zlib compression level 0..9 (default 6 for deterministic fast compact output). */
  readonly level?: number;
}

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = (CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function toBuffer(input: Uint8Array): Buffer {
  return Buffer.isBuffer(input)
    ? input
    : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}

/**
 * Validates the PNG signature and IHDR chunk and returns basic image header info.
 */
export function readPngHeader(input: Uint8Array): PngHeaderInfo {
  const buffer = toBuffer(input);
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature.");
  }

  const ihdrLen = buffer.readUInt32BE(8);
  const ihdrType = buffer.subarray(12, 16).toString("ascii");
  if (ihdrType !== "IHDR" || ihdrLen !== 13) {
    throw new Error("PNG missing valid leading IHDR chunk.");
  }

  const ihdrData = buffer.subarray(16, 29);
  const expectedCrc = buffer.readUInt32BE(29);
  const actualCrc = crc32(buffer.subarray(12, 29));
  if (expectedCrc !== actualCrc) {
    throw new Error("PNG IHDR CRC mismatch.");
  }

  return {
    width: ihdrData.readUInt32BE(0),
    height: ihdrData.readUInt32BE(4),
    bitDepth: ihdrData[8]!,
    colorType: ihdrData[9]!,
    interlace: ihdrData[12]!,
  };
}

/**
 * Decodes an 8-bit non-interlaced PNG buffer into RGBA8888 pixels.
 * Ported from assets/pipeline/png-codec.mjs with strict TypeScript types.
 */
export function decodePng(input: Uint8Array): DecodedPng {
  const buffer = toBuffer(input);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature.");
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks: Buffer[] = [];
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkData = buffer.subarray(dataStart, dataEnd);
    offset = dataEnd + 4; // skip CRC

    if (type === "IHDR") {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8] ?? 0;
      colorType = chunkData[9] ?? 0;
      interlace = chunkData[12] ?? 0;
    } else if (type === "PLTE") {
      palette = chunkData;
    } else if (type === "tRNS") {
      trns = chunkData;
    } else if (type === "IDAT") {
      idatChunks.push(chunkData);
    } else if (type === "IEND") {
      break;
    }
  }

  if (width <= 0 || height <= 0) {
    throw new Error("PNG missing valid IHDR.");
  }
  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
  }
  if (interlace !== 0) {
    throw new Error("Interlaced PNG is not supported.");
  }

  const channelsByColorType: Readonly<Record<number, number | undefined>> = {
    0: 1,
    2: 3,
    3: 1,
    4: 2,
    6: 4,
  };
  const bpp = channelsByColorType[colorType];
  if (!bpp) {
    throw new Error(`Unsupported PNG color type: ${colorType}`);
  }

  const inflated = inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const raw = new Uint8Array(height * stride);

  let inPos = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[inPos]!;
    inPos += 1;
    const rowStart = y * stride;
    const prevRowStart = (y - 1) * stride;

    for (let x = 0; x < stride; x += 1) {
      const val = inflated[inPos + x]!;
      const left = x >= bpp ? raw[rowStart + x - bpp]! : 0;
      const up = y > 0 ? raw[prevRowStart + x]! : 0;
      const upLeft = y > 0 && x >= bpp ? raw[prevRowStart + x - bpp]! : 0;

      let recon = val;
      if (filter === 1) {
        recon = (val + left) & 0xff;
      } else if (filter === 2) {
        recon = (val + up) & 0xff;
      } else if (filter === 3) {
        recon = (val + ((left + up) >>> 1)) & 0xff;
      } else if (filter === 4) {
        recon = (val + paethPredictor(left, up, upLeft)) & 0xff;
      } else if (filter !== 0) {
        throw new Error(`Unsupported PNG filter type: ${filter}`);
      }
      raw[rowStart + x] = recon;
    }
    inPos += stride;
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const dst = i * 4;
    if (colorType === 6) {
      rgba[dst] = raw[dst]!;
      rgba[dst + 1] = raw[dst + 1]!;
      rgba[dst + 2] = raw[dst + 2]!;
      rgba[dst + 3] = raw[dst + 3]!;
    } else if (colorType === 2) {
      const src = i * 3;
      rgba[dst] = raw[src]!;
      rgba[dst + 1] = raw[src + 1]!;
      rgba[dst + 2] = raw[src + 2]!;
      rgba[dst + 3] = 255;
    } else if (colorType === 0) {
      const g = raw[i]!;
      rgba[dst] = g;
      rgba[dst + 1] = g;
      rgba[dst + 2] = g;
      rgba[dst + 3] = 255;
    } else if (colorType === 4) {
      const src = i * 2;
      const g = raw[src]!;
      rgba[dst] = g;
      rgba[dst + 1] = g;
      rgba[dst + 2] = g;
      rgba[dst + 3] = raw[src + 1]!;
    } else if (colorType === 3) {
      if (!palette) {
        throw new Error("Indexed PNG missing PLTE chunk.");
      }
      const idx = raw[i]!;
      rgba[dst] = palette[idx * 3] ?? 0;
      rgba[dst + 1] = palette[idx * 3 + 1] ?? 0;
      rgba[dst + 2] = palette[idx * 3 + 2] ?? 0;
      rgba[dst + 3] = trns && idx < trns.length ? (trns[idx] ?? 255) : 255;
    }
  }

  return { width, height, data: rgba };
}

/**
 * Encodes RGBA8888 pixel data into a deterministic 8-bit RGBA PNG buffer.
 * Uses PNG Sub filtering (filter type 1) on every row so flat areas and
 * integer-scaled pixel runs compress compactly and identically every run.
 */
export function encodePng(
  width: number,
  height: number,
  rgba: Uint8Array,
  options: EncodePngOptions = {},
): Buffer {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(`Invalid PNG dimensions: ${width}x${height}.`);
  }
  const expectedLength = width * height * 4;
  if (rgba.length !== expectedLength) {
    throw new Error(`Expected ${expectedLength} RGBA bytes, got ${rgba.length}.`);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // standard filter set
  ihdr[12] = 0; // non-interlaced

  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (stride + 1));

  for (let y = 0; y < height; y += 1) {
    const srcRow = y * stride;
    const outRow = y * (stride + 1);
    raw[outRow] = 1; // Filter Sub (deterministic, compact for flat/integer-scaled art)

    raw[outRow + 1] = rgba[srcRow]!;
    raw[outRow + 2] = rgba[srcRow + 1]!;
    raw[outRow + 3] = rgba[srcRow + 2]!;
    raw[outRow + 4] = rgba[srcRow + 3]!;

    for (let x = 4; x < stride; x += 1) {
      raw[outRow + 1 + x] = (rgba[srcRow + x]! - rgba[srcRow + x - 4]!) & 0xff;
    }
  }

  const compressed = deflateSync(raw, { level: options.level ?? 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

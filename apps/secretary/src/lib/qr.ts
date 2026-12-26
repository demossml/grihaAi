/** Minimal QR Code encoder (byte mode, error correction M, versions 1-10). */
// Based on the public QR Code specification, implemented locally to avoid external services.

type BlockSpec = { data: number; ecc: number; count: number };

const VERSION_SPECS: Record<number, { total: number; blocks: BlockSpec[] }> = {
  1: { total: 26, blocks: [{ data: 16, ecc: 10, count: 1 }] },
  2: { total: 44, blocks: [{ data: 28, ecc: 16, count: 1 }] },
  3: { total: 70, blocks: [{ data: 44, ecc: 26, count: 1 }] },
  4: { total: 100, blocks: [{ data: 32, ecc: 18, count: 2 }] },
  5: { total: 134, blocks: [{ data: 43, ecc: 24, count: 2 }] },
  6: { total: 172, blocks: [{ data: 27, ecc: 16, count: 4 }] },
  7: { total: 196, blocks: [{ data: 31, ecc: 18, count: 4 }] },
  8: { total: 242, blocks: [{ data: 38, ecc: 22, count: 2 }, { data: 39, ecc: 22, count: 2 }] },
  9: { total: 292, blocks: [{ data: 36, ecc: 22, count: 3 }, { data: 37, ecc: 22, count: 2 }] },
  10: { total: 346, blocks: [{ data: 43, ecc: 26, count: 4 }, { data: 44, ecc: 26, count: 1 }] },
};

const ALIGNMENT: Record<number, number[]> = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
  7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

function gfPow(base: number, exp: number): number {
  let result = 1;
  while (exp > 0) {
    if ((exp & 1) !== 0) result = gfMul(result, base);
    base = gfMul(base, base);
    exp >>= 1;
  }
  return result;
}

function rsGenerator(degree: number): number[] {
  let gen = [1];
  for (let i = 0; i < degree; i++) {
    const factor = gfPow(2, i);
    const next = new Array<number>(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gfMul(gen[j]!, factor);
      next[j + 1] ^= gen[j]!;
    }
    gen = next;
  }
  return gen;
}

function rsRemainder(data: number[], generator: number[]): number[] {
  const degree = generator.length - 1;
  const out = [...data, ...new Array<number>(degree).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const factor = out[i]!;
    if (factor === 0) continue;
    for (let j = 0; j <= degree; j++) out[i + j] ^= gfMul(generator[degree - j]!, factor);
  }
  return out.slice(data.length);
}

function specFor(version: number): { total: number; blocks: BlockSpec[] } {
  return VERSION_SPECS[version]!;
}

function dataCapacity(version: number): number {
  const spec = specFor(version);
  return spec.blocks.reduce((sum, block) => sum + block.data * block.count, 0);
}

function encodeData(bytes: number[], version: number): number[] {
  const capacity = dataCapacity(version);
  const bits: number[] = [];
  const push = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(4, 4);
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  const maxBits = capacity * 8;
  if (bits.length > maxBits) throw new Error("qr_data_too_long");
  push(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const bytesOut: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j++) value = (value << 1) | bits[i + j]!;
    bytesOut.push(value);
  }
  const pads = [0xec, 0x11];
  let padIndex = 0;
  while (bytesOut.length < capacity) {
    bytesOut.push(pads[padIndex % 2]!);
    padIndex++;
  }
  return bytesOut;
}

function buildCodewords(bytes: number[], version: number): number[] {
  const data = encodeData(bytes, version);
  const spec = specFor(version);
  const blocks: Array<{ data: number[]; ecc: number[] }> = [];
  let offset = 0;
  for (const group of spec.blocks) {
    for (let i = 0; i < group.count; i++) {
      const chunk = data.slice(offset, offset + group.data);
      offset += group.data;
      blocks.push({ data: chunk, ecc: rsRemainder(chunk, rsGenerator(group.ecc)) });
    }
  }
  const maxData = Math.max(...blocks.map((block) => block.data.length));
  const maxEcc = Math.max(...blocks.map((block) => block.ecc.length));
  const out: number[] = [];
  for (let i = 0; i < maxData; i++) {
    for (const block of blocks) if (i < block.data.length) out.push(block.data[i]!);
  }
  for (let i = 0; i < maxEcc; i++) {
    for (const block of blocks) if (i < block.ecc.length) out.push(block.ecc[i]!);
  }
  return out;
}

function formatBits(mask: number): number {
  const data = mask & 7;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem & 0x200) !== 0 ? 0x537 : 0);
  return ((data << 10) | (rem & 0x3ff)) ^ 0x5412;
}

function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem & 0x800) !== 0 ? 0x1f25 : 0);
  return (version << 12) | (rem & 0xfff);
}

function maskBit(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

export function qrMatrix(text: string): boolean[][] {
  const bytes = [...new TextEncoder().encode(text)];
  let version = 0;
  for (let candidate = 1; candidate <= 10; candidate++) {
    const capacity = dataCapacity(candidate);
    const headerBits = candidate <= 9 ? 12 : 20;
    if (headerBits + bytes.length * 8 <= capacity * 8) {
      version = candidate;
      break;
    }
  }
  if (!version) throw new Error("qr_data_too_long");
  const size = version * 4 + 17;
  const modules: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

  const setFunction = (x: number, y: number, dark: boolean): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    modules[y]![x] = dark;
    isFunction[y]![x] = true;
  };
  const drawFinder = (left: number, top: number): void => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const x = left + dx;
        const y = top + dy;
        const inside = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
        const dark = inside && (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
        setFunction(x, y, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(size - 7, 0);
  drawFinder(0, size - 7);

  for (let i = 0; i < size; i++) {
    if (!isFunction[6]![i]) setFunction(i, 6, i % 2 === 0);
    if (!isFunction[i]![6]) setFunction(6, i, i % 2 === 0);
  }

  const positions = ALIGNMENT[version] ?? [];
  for (const y of positions) {
    for (const x of positions) {
      if ((x === 6 && (y === 6 || y === positions[positions.length - 1])) || (x === positions[positions.length - 1] && y === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dark = Math.max(Math.abs(dx), Math.abs(dy)) !== 1;
          setFunction(x + dx, y + dy, dark);
        }
      }
    }
  }

  const markFormat = (x: number, y: number): void => {
    if (x >= 0 && y >= 0 && x < size && y < size) isFunction[y]![x] = true;
  };
  for (let i = 0; i <= 5; i++) markFormat(8, i);
  markFormat(8, 7);
  markFormat(8, 8);
  markFormat(7, 8);
  for (let i = 9; i < 15; i++) markFormat(14 - i, 8);
  for (let i = 0; i < 8; i++) markFormat(size - 1 - i, 8);
  for (let i = 8; i < 15; i++) markFormat(8, size - 15 + i);
  setFunction(8, size - 8, true);

  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunction(a, b, dark);
      setFunction(b, a, dark);
    }
  }

  const codewords = buildCodewords(bytes, version);
  const dataBits: number[] = [];
  for (const codeword of codewords) {
    for (let i = 7; i >= 0; i--) dataBits.push((codeword >>> i) & 1);
  }
  let bitIndex = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const y = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (isFunction[y]![x]) continue;
        const bit = bitIndex < dataBits.length ? dataBits[bitIndex++] : 0;
        modules[y]![x] = bit === 1;
      }
    }
    upward = !upward;
  }

  const mask = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!isFunction[y]![x] && maskBit(mask, y, x)) modules[y]![x] = !modules[y]![x];
    }
  }

  const bits = formatBits(mask);
  for (let i = 0; i <= 5; i++) modules[i]![8] = ((bits >>> i) & 1) !== 0;
  modules[7]![8] = ((bits >>> 6) & 1) !== 0;
  modules[8]![8] = ((bits >>> 7) & 1) !== 0;
  modules[8]![7] = ((bits >>> 8) & 1) !== 0;
  for (let i = 9; i < 15; i++) modules[8]![14 - i] = ((bits >>> i) & 1) !== 0;
  for (let i = 0; i < 8; i++) modules[8]![size - 1 - i] = ((bits >>> i) & 1) !== 0;
  for (let i = 8; i < 15; i++) modules[size - 15 + i]![8] = ((bits >>> i) & 1) !== 0;
  modules[size - 8]![8] = true;
  return modules;
}

export function qrSvg(text: string, errorLabel = "QR-код приглашения"): string {
  let matrix: boolean[][];
  try {
    matrix = qrMatrix(text);
  } catch {
    return "";
  }
  const size = matrix.length;
  const margin = 4;
  const cells: string[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (matrix[y]![x]) cells.push(`M${x + margin},${y + margin}h1v1h-1z`);
    }
  }
  return `<svg class="invite-qr-svg" viewBox="0 0 ${size + margin * 2} ${size + margin * 2}" role="img" aria-label="${escapeAttr(errorLabel)}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${cells.join("")}" fill="#111"/></svg>`;
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}


// Pure ISO/IEC 18004 QR Code Generator (Byte Mode, Error Correction Level M, Versions 1..14)
// Zero external dependencies — generates scannable Solana Pay QR SVGs directly in browser

// [version]: { totalCodewords, ecPerBlock, blocks: [[count, dataCodewords], ...] } for ECC Level M
const QR_VERSIONS_M = {
  1:  { total: 26,  ec: 10, blocks: [[1, 16]] },
  2:  { total: 44,  ec: 16, blocks: [[1, 28]] },
  3:  { total: 70,  ec: 26, blocks: [[1, 44]] },
  4:  { total: 100, ec: 18, blocks: [[2, 32]] },
  5:  { total: 134, ec: 24, blocks: [[2, 43]] },
  6:  { total: 172, ec: 16, blocks: [[4, 27]] },
  7:  { total: 196, ec: 18, blocks: [[4, 31]] },
  8:  { total: 242, ec: 22, blocks: [[2, 38], [2, 39]] },
  9:  { total: 292, ec: 22, blocks: [[3, 36], [2, 37]] },
  10: { total: 346, ec: 26, blocks: [[4, 43], [1, 44]] },
  11: { total: 404, ec: 30, blocks: [[1, 50], [4, 51]] },
  12: { total: 466, ec: 22, blocks: [[6, 36], [2, 37]] },
  13: { total: 532, ec: 22, blocks: [[8, 37], [1, 38]] },
  14: { total: 581, ec: 24, blocks: [[4, 40], [5, 41]] },
};

const ALIGNMENT_CENTERS = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
  13: [6, 34, 62],
  14: [6, 26, 46, 66],
};

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    for (let j = 0; j < ecCount - 1; j++) res[j] = res[j + 1];
    res[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j++) {
      res[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return res;
}

function totalDataCodewords(verSpec) {
  return verSpec.blocks.reduce((sum, [cnt, dc]) => sum + cnt * dc, 0);
}

function pickVersion(byteLength) {
  for (let v = 1; v <= 14; v++) {
    const spec = QR_VERSIONS_M[v];
    const capBytes = totalDataCodewords(spec);
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    const requiredBits = headerBits + byteLength * 8;
    if (requiredBits <= capBytes * 8) return v;
  }
  throw new Error('Input too long for QR Version 14 (max ~408 UTF-8 bytes)');
}

function buildCodewords(bytes, version) {
  const spec = QR_VERSIONS_M[version];
  const dataCapacity = totalDataCodewords(spec);
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Byte mode indicator: 0100
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  // Terminator (up to 4 zeros)
  const capBits = dataCapacity * 8;
  const termLen = Math.min(4, capBits - bits.length);
  for (let i = 0; i < termLen; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    data.push(val);
  }

  const pads = [0xec, 0x11];
  let padIdx = 0;
  while (data.length < dataCapacity) {
    data.push(pads[padIdx++ & 1]);
  }

  // Split into RS blocks & interleave
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, dc] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const slice = data.slice(offset, offset + dc);
      offset += dc;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ec));
    }
  }

  const out = [];
  const maxDc = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDc; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ec; i++) {
    for (const blk of ecBlocks) out.push(blk[i]);
  }
  return out;
}

function formatBits(maskPattern) {
  // Error correction level M = 00 (2 bits) + 3-bit maskPattern
  const data = (0b00 << 3) | (maskPattern & 0b111);
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function versionBits(version) {
  let rem = version << 12;
  const poly = 0b1111100100101;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 12);
  }
  return (version << 12) | rem;
}

function createMatrix(version) {
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => new Int8Array(size)); // 0/1
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setFixed = (r, c, dark) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      grid[r][c] = dark ? 1 : 0;
      reserved[r][c] = 1;
    }
  };

  // Finder patterns + separators
  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const dark =
          r >= 0 && r <= 6 && c >= 0 && c <= 6 &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setFixed(top + r, left + c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }

  // Alignment patterns (skip only the 3 finder corners; timing lines overlap cleanly)
  const centers = ALIGNMENT_CENTERS[version] || [];
  for (const r0 of centers) {
    for (const c0 of centers) {
      const inTopLeft = r0 <= 8 && c0 <= 8;
      const inTopRight = r0 <= 8 && c0 >= size - 9;
      const inBottomLeft = r0 >= size - 9 && c0 <= 8;
      if (inTopLeft || inTopRight || inBottomLeft) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFixed(r0 + dr, c0 + dc, dark);
        }
      }
    }
  }

  // Reserve format info areas + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = size - 8; i < size; i++) {
    reserved[8][i] = 1;
    reserved[i][8] = 1;
  }
  setFixed(size - 8, 8, true);

  // Reserve & write version info for v >= 7
  if (version >= 7) {
    const vBits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >>> i) & 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFixed(a, b, bit === 1);
      setFixed(b, a, bit === 1);
    }
  }

  return { size, grid, reserved };
}

function placeDataBits(matrix, codewords) {
  const { size, grid, reserved } = matrix;
  const bits = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) bits.push((cw >>> i) & 1);
  }

  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (!reserved[r][c]) {
          grid[r][c] = bitIdx < bits.length ? bits[bitIdx++] : 0;
        }
      }
    }
    upward = !upward;
  }
}

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function applyMaskAndFormat(baseMatrix, maskId) {
  const { size, reserved } = baseMatrix;
  const grid = baseMatrix.grid.map((row) => new Int8Array(row));
  const fn = MASK_FNS[maskId];

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c] && fn(r, c)) {
        grid[r][c] ^= 1;
      }
    }
  }

  const fmt = formatBits(maskId);
  const coordsA = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const coordsB = [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
  ];

  for (let i = 0; i < 15; i++) {
    const bit = (fmt >>> (14 - i)) & 1;
    grid[coordsA[i][0]][coordsA[i][1]] = bit;
    grid[coordsB[i][0]][coordsB[i][1]] = bit;
  }

  return grid;
}

function penaltyScore(grid) {
  const n = grid.length;
  let score = 0;

  // Rule 1: 5+ consecutive same-color modules
  for (let r = 0; r < n; r++) {
    let runH = 1;
    let runV = 1;
    for (let c = 1; c < n; c++) {
      if (grid[r][c] === grid[r][c - 1]) {
        runH++;
        if (runH === 5) score += 3;
        else if (runH > 5) score += 1;
      } else runH = 1;

      if (grid[c][r] === grid[c - 1][r]) {
        runV++;
        if (runV === 5) score += 3;
        else if (runV > 5) score += 1;
      } else runV = 1;
    }
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 4: dark ratio balance
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) dark += grid[r][c];
  }
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;

  return score;
}

export function generateQrMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  const version = pickVersion(bytes.length);
  const codewords = buildCodewords(bytes, version);
  const base = createMatrix(version);
  placeDataBits(base, codewords);

  let bestGrid = null;
  let bestMask = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMaskAndFormat(base, mask);
    const s = penaltyScore(candidate);
    if (s < bestScore) {
      bestScore = s;
      bestGrid = candidate;
      bestMask = mask;
    }
  }

  return { version, mask: bestMask, size: base.size, modules: bestGrid };
}

export function renderQrSvg(text, opts = {}) {
  const { modules, size, version } = generateQrMatrix(text);
  const quiet = opts.quietZone ?? 4;
  const darkColor = opts.darkColor ?? '#07090D';
  const lightColor = opts.lightColor ?? '#FFFFFF';
  const full = size + quiet * 2;

  let path = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) {
        path += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
  }

  return {
    version,
    size,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges" role="img" aria-label="Solana Pay QR Code"><rect width="${full}" height="${full}" fill="${lightColor}"/><path d="${path}" fill="${darkColor}"/></svg>`,
  };
}

export function buildSolanaPayUrl({ recipient, amount, splToken, label, message, memo }) {
  const cleanRecipient = (recipient || '').trim();
  const params = new URLSearchParams();
  if (amount !== undefined && amount !== null && String(amount).trim() !== '') {
    const num = Number(amount);
    if (!Number.isNaN(num) && num > 0) {
      params.set('amount', String(num));
    }
  }
  if (splToken && splToken.trim()) params.set('spl-token', splToken.trim());
  if (label && label.trim()) params.set('label', label.trim());
  if (message && message.trim()) params.set('message', message.trim());
  if (memo && memo.trim()) params.set('memo', memo.trim());

  const qs = params.toString();
  return qs ? `solana:${cleanRecipient}?${qs}` : `solana:${cleanRecipient}`;
}

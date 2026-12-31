// Pure browser & Node.js Base58 / Base64 / Solana address utilities (zero dependencies)

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ALPHABET_MAP = new Uint8Array(128).fill(255);
for (let i = 0; i < ALPHABET.length; i++) {
  ALPHABET_MAP[ALPHABET.charCodeAt(i)] = i;
}

export function encodeBase58(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    bytes = new Uint8Array(bytes);
  }
  if (bytes.length === 0) return '';

  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;

  const size = Math.ceil((bytes.length - zeros) * 1.38) + 1;
  const b58 = new Uint8Array(size);
  let length = 0;

  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
      carry += 256 * b58[k];
      b58[k] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    length = j;
  }

  let it = size - length;
  while (it < size && b58[it] === 0) it++;

  let out = '1'.repeat(zeros);
  for (; it < size; it++) {
    out += ALPHABET[b58[it]];
  }
  return out;
}

export function decodeBase58(str) {
  if (typeof str !== 'string' || str.length === 0) {
    throw new Error('Empty Base58 string');
  }
  const clean = str.trim();
  let zeros = 0;
  while (zeros < clean.length && clean[zeros] === '1') zeros++;

  const size = Math.ceil((clean.length - zeros) * 0.733) + 1;
  const b256 = new Uint8Array(size);
  let length = 0;

  for (let i = zeros; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    if (code >= 128 || ALPHABET_MAP[code] === 255) {
      throw new Error(`Invalid Base58 character "${clean[i]}" at index ${i}`);
    }
    let carry = ALPHABET_MAP[code];
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
      carry += 58 * b256[k];
      b256[k] = carry % 256;
      carry = Math.floor(carry / 256);
    }
    length = j;
  }

  let it = size - length;
  while (it < size && b256[it] === 0) it++;

  const out = new Uint8Array(zeros + (size - it));
  out.fill(0, 0, zeros);
  let pos = zeros;
  while (it < size) {
    out[pos++] = b256[it++];
  }
  return out;
}

export function isValidSolanaAddress(str) {
  if (typeof str !== 'string') return false;
  const trimmed = str.trim();
  if (trimmed.length < 32 || trimmed.length > 44) return false;
  try {
    return decodeBase58(trimmed).length === 32;
  } catch {
    return false;
  }
}

export function isValidSignature(str) {
  if (typeof str !== 'string') return false;
  const trimmed = str.trim();
  if (trimmed.length < 64 || trimmed.length > 96) return false;
  try {
    return decodeBase58(trimmed).length === 64;
  } catch {
    return false;
  }
}

export function isZeroBytes(bytes) {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}

export function readOptionalNonZeroPubkey(bytes, offset = 0) {
  const slice = bytes.subarray(offset, offset + 32);
  if (slice.length < 32 || isZeroBytes(slice)) return null;
  return encodeBase58(slice);
}

export function decodeBase64(b64) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function shortAddr(addr, head = 4, tail = 4) {
  if (!addr || addr.length <= head + tail + 3) return addr || '';
  return `${addr.slice(0, head)}...${addr.slice(-tail)}`;
}

export function formatTokenAmount(rawBigInt, decimals, maxFraction = 4) {
  const neg = rawBigInt < 0n;
  const abs = neg ? -rawBigInt : rawBigInt;
  if (decimals === 0) {
    return `${neg ? '-' : ''}${abs.toLocaleString('en-US')}`;
  }
  const factor = 10n ** BigInt(decimals);
  const whole = abs / factor;
  const frac = abs % factor;
  const wholeStr = whole.toLocaleString('en-US');
  if (frac === 0n || maxFraction === 0) return `${neg ? '-' : ''}${wholeStr}`;
  const fracPadded = frac.toString().padStart(decimals, '0').slice(0, maxFraction).replace(/0+$/, '');
  return fracPadded ? `${neg ? '-' : ''}${wholeStr}.${fracPadded}` : `${neg ? '-' : ''}${wholeStr}`;
}

// Zero-dependency binary parser for Solana Classic SPL Mint & Token-2022 TLV Extensions
// Spec: spl-token-2022 state.rs & extension/mod.rs (82-byte base Mint, 165-byte alignment, TLV region)

import {
  decodeBase64,
  encodeBase58,
  formatTokenAmount,
  readOptionalNonZeroPubkey,
} from './base58.js';
import { PROGRAM_IDS } from './rpc.js';

export const EXTENSION_TYPES = {
  0: { key: 'Uninitialized', risk: 'info' },
  1: { key: 'TransferFeeConfig', risk: 'medium' },
  2: { key: 'TransferFeeAmount', risk: 'info' },
  3: { key: 'MintCloseAuthority', risk: 'low' },
  4: { key: 'ConfidentialTransferMint', risk: 'info' },
  5: { key: 'ConfidentialTransferAccount', risk: 'info' },
  6: { key: 'DefaultAccountState', risk: 'high' },
  7: { key: 'ImmutableOwner', risk: 'safe' },
  8: { key: 'MemoTransfer', risk: 'info' },
  9: { key: 'NonTransferable', risk: 'info' },
  10: { key: 'InterestBearingConfig', risk: 'info' },
  11: { key: 'CpiGuard', risk: 'safe' },
  12: { key: 'PermanentDelegate', risk: 'critical' },
  13: { key: 'NonTransferableAccount', risk: 'info' },
  14: { key: 'TransferHook', risk: 'medium' },
  15: { key: 'TransferHookAccount', risk: 'info' },
  16: { key: 'ConfidentialTransferFeeConfig', risk: 'medium' },
  17: { key: 'ConfidentialTransferFeeAmount', risk: 'info' },
  18: { key: 'MetadataPointer', risk: 'safe' },
  19: { key: 'TokenMetadata', risk: 'safe' },
  20: { key: 'GroupPointer', risk: 'info' },
  21: { key: 'TokenGroup', risk: 'info' },
  22: { key: 'GroupMemberPointer', risk: 'info' },
  23: { key: 'TokenGroupMember', risk: 'info' },
  24: { key: 'ConfidentialMintBurn', risk: 'medium' },
  25: { key: 'ScaledUiAmount', risk: 'info' },
  26: { key: 'Pausable', risk: 'medium' },
  27: { key: 'PausableAccount', risk: 'info' },
};

const WELL_KNOWN_REGULATED = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', // Devnet USDC
]);

const textDecoder = new TextDecoder('utf-8', { fatal: false });

function readU16LE(view, offset) {
  return view.getUint16(offset, true);
}

function readI16LE(view, offset) {
  return view.getInt16(offset, true);
}

function readU32LE(view, offset) {
  return view.getUint32(offset, true);
}

function readU64LE(view, offset) {
  return view.getBigUint64(offset, true);
}

function readI64LE(view, offset) {
  return view.getBigInt64(offset, true);
}

function readBorshString(bytes, view, cursor) {
  if (cursor.offset + 4 > bytes.length) return '';
  const len = readU32LE(view, cursor.offset);
  cursor.offset += 4;
  if (cursor.offset + len > bytes.length) {
    const partial = textDecoder.decode(bytes.subarray(cursor.offset));
    cursor.offset = bytes.length;
    return partial;
  }
  const str = textDecoder.decode(bytes.subarray(cursor.offset, cursor.offset + len));
  cursor.offset += len;
  return str;
}

function decodeExtensionPayload(typeId, payload) {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);

  switch (typeId) {
    case 1: {
      // TransferFeeConfig (108 bytes)
      if (payload.length < 108) return { rawLength: payload.length };
      const configAuthority = readOptionalNonZeroPubkey(payload, 0);
      const withdrawAuthority = readOptionalNonZeroPubkey(payload, 32);
      const withheldAmount = readU64LE(view, 64);
      const olderEpoch = readU64LE(view, 72);
      const olderMaxFee = readU64LE(view, 80);
      const olderBps = readU16LE(view, 88);
      const newerEpoch = readU64LE(view, 90);
      const newerMaxFee = readU64LE(view, 98);
      const newerBps = readU16LE(view, 106);
      return {
        configAuthority,
        withdrawAuthority,
        withheldAmount: withheldAmount.toString(),
        olderTransferFee: {
          epoch: olderEpoch.toString(),
          maximumFee: olderMaxFee.toString(),
          basisPoints: olderBps,
        },
        newerTransferFee: {
          epoch: newerEpoch.toString(),
          maximumFee: newerMaxFee.toString(),
          basisPoints: newerBps,
        },
      };
    }

    case 3: {
      // MintCloseAuthority (32 bytes)
      return { closeAuthority: readOptionalNonZeroPubkey(payload, 0) };
    }

    case 6: {
      // DefaultAccountState (1 byte)
      const stateCode = payload.length >= 1 ? payload[0] : 0;
      const stateMap = { 0: 'Uninitialized', 1: 'Initialized', 2: 'Frozen' };
      return { stateCode, state: stateMap[stateCode] || `Unknown(${stateCode})` };
    }

    case 9: {
      // NonTransferable (0 bytes)
      return { soulbound: true };
    }

    case 10: {
      // InterestBearingConfig (52 bytes)
      if (payload.length < 52) return { rawLength: payload.length };
      return {
        rateAuthority: readOptionalNonZeroPubkey(payload, 0),
        initializationTimestamp: Number(readI64LE(view, 32)),
        preUpdateAverageRateBps: readI16LE(view, 40),
        lastUpdateTimestamp: Number(readI64LE(view, 42)),
        currentRateBps: readI16LE(view, 50),
      };
    }

    case 12: {
      // PermanentDelegate (32 bytes)
      return { delegate: readOptionalNonZeroPubkey(payload, 0) };
    }

    case 14: {
      // TransferHook (64 bytes)
      if (payload.length < 64) return { rawLength: payload.length };
      return {
        authority: readOptionalNonZeroPubkey(payload, 0),
        programId: readOptionalNonZeroPubkey(payload, 32),
      };
    }

    case 18: {
      // MetadataPointer (64 bytes)
      if (payload.length < 64) return { rawLength: payload.length };
      return {
        authority: readOptionalNonZeroPubkey(payload, 0),
        metadataAddress: readOptionalNonZeroPubkey(payload, 32),
      };
    }

    case 19: {
      // TokenMetadata (variable Borsh)
      if (payload.length < 68) return { rawLength: payload.length };
      const updateAuthority = readOptionalNonZeroPubkey(payload, 0);
      const mint = encodeBase58(payload.subarray(32, 64));
      const cursor = { offset: 64 };
      const name = readBorshString(payload, view, cursor);
      const symbol = readBorshString(payload, view, cursor);
      const uri = readBorshString(payload, view, cursor);
      const additionalMetadata = [];
      if (cursor.offset + 4 <= payload.length) {
        const count = readU32LE(view, cursor.offset);
        cursor.offset += 4;
        const safeCount = Math.min(count, 24);
        for (let i = 0; i < safeCount && cursor.offset < payload.length; i++) {
          const k = readBorshString(payload, view, cursor);
          const v = readBorshString(payload, view, cursor);
          additionalMetadata.push([k, v]);
        }
      }
      return { updateAuthority, mint, name, symbol, uri, additionalMetadata };
    }

    case 26: {
      // Pausable (33 bytes)
      if (payload.length < 33) return { rawLength: payload.length };
      return {
        authority: readOptionalNonZeroPubkey(payload, 0),
        paused: payload[32] === 1,
      };
    }

    default:
      return { rawLength: payload.length };
  }
}

export function parseMintAccountBytes(bytes, ownerProgram = PROGRAM_IDS.SPL_TOKEN) {
  if (!(bytes instanceof Uint8Array)) {
    bytes = decodeBase64(bytes);
  }
  if (bytes.length < 82) {
    throw new Error(`Account data too short (${bytes.length} bytes); expected at least 82 bytes for SPL Mint`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const mintAuthorityOption = readU32LE(view, 0);
  const mintAuthority = mintAuthorityOption === 1 ? encodeBase58(bytes.subarray(4, 36)) : null;
  const supplyRaw = readU64LE(view, 36);
  const decimals = bytes[44];
  const isInitialized = bytes[45] === 1;
  const freezeAuthorityOption = readU32LE(view, 46);
  const freezeAuthority = freezeAuthorityOption === 1 ? encodeBase58(bytes.subarray(50, 82)) : null;

  const isToken2022 = ownerProgram === PROGRAM_IDS.TOKEN_2022;
  let accountType = null;
  const extensions = [];

  if (bytes.length > 165) {
    accountType = bytes[165]; // 1 = Mint, 2 = Account
    let offset = 166;
    while (offset + 4 <= bytes.length) {
      const typeId = readU16LE(view, offset);
      if (typeId === 0) break; // Uninitialized trailing padding
      const length = readU16LE(view, offset + 2);
      const valueStart = offset + 4;
      const valueEnd = valueStart + length;
      if (valueEnd > bytes.length) break;

      const payload = bytes.subarray(valueStart, valueEnd);
      const meta = EXTENSION_TYPES[typeId] || { key: `Extension#${typeId}`, risk: 'info' };
      extensions.push({
        typeId,
        name: meta.key,
        riskTier: meta.risk,
        byteOffset: offset,
        byteLength: length,
        decoded: decodeExtensionPayload(typeId, payload),
      });
      offset = valueEnd;
    }
  }

  const metadataExt = extensions.find((e) => e.typeId === 19)?.decoded || null;

  return {
    ownerProgram,
    standard: isToken2022 ? 'Token-2022' : 'SPL Token (Legacy)',
    isToken2022,
    rawByteLength: bytes.length,
    accountType,
    isInitialized,
    decimals,
    supplyRaw: supplyRaw.toString(),
    supplyFormatted: formatTokenAmount(supplyRaw, decimals, 4),
    mintAuthority,
    freezeAuthority,
    metadata: metadataExt,
    extensions,
  };
}

export function evaluateMintRisk(parsedMint, largestAccounts = [], mintAddress = '') {
  let score = 100;
  const findings = [];
  const isRegulated = WELL_KNOWN_REGULATED.has(mintAddress);

  // 1. Mint Authority
  if (parsedMint.mintAuthority) {
    score -= 18;
    findings.push({
      id: 'mint-authority',
      severity: 'high',
      delta: -18,
      titleVi: 'Mint Authority đang bật (có thể in thêm cung)',
      titleEn: 'Active Mint Authority (uncapped supply)',
      detailVi: `Địa chỉ ${parsedMint.mintAuthority} vẫn có quyền mint thêm token bất kỳ lúc nào.`,
      detailEn: `Authority ${parsedMint.mintAuthority} can mint additional supply at any time.`,
      lessonVi: 'Với token cộng đồng/DeFi không cần in thêm, nên thu hồi (setAuthority --disable) để tránh rủi ro pha loãng.',
      lessonEn: 'For fixed-supply DeFi/community tokens, disable mint authority to eliminate supply dilution risk.',
    });
  } else {
    findings.push({
      id: 'mint-authority-revoked',
      severity: 'safe',
      delta: 0,
      titleVi: 'Mint Authority đã khóa vĩnh viễn',
      titleEn: 'Mint Authority permanently revoked',
      detailVi: 'Tổng cung cố định, không ai có thể mint thêm token.',
      detailEn: 'Supply is hard-capped; no address can mint new tokens.',
    });
  }

  // 2. Freeze Authority
  if (parsedMint.freezeAuthority) {
    score -= 14;
    findings.push({
      id: 'freeze-authority',
      severity: 'medium',
      delta: -14,
      titleVi: 'Freeze Authority đang bật (có thể đóng băng ví giữ token)',
      titleEn: 'Active Freeze Authority (holder accounts can be frozen)',
      detailVi: `Địa chỉ ${parsedMint.freezeAuthority} có thể khóa quyền chuyển token của từng tài khoản.`,
      detailEn: `Authority ${parsedMint.freezeAuthority} can freeze individual holder token accounts.`,
      lessonVi: 'Nhiều DEX (như OpenBook/Raydium pool công khai) từ chối hoặc cảnh báo các token còn Freeze Authority.',
      lessonEn: 'Many Solana DEX pools reject or warn on non-regulated tokens with active Freeze Authority.',
    });
  } else {
    findings.push({
      id: 'freeze-authority-revoked',
      severity: 'safe',
      delta: 0,
      titleVi: 'Freeze Authority đã khóa',
      titleEn: 'Freeze Authority revoked',
      detailVi: 'Không ai có thể đóng băng tài khoản chứa token này.',
      detailEn: 'No entity can freeze user token accounts.',
    });
  }

  // 3. Token-2022 Extensions Audit
  for (const ext of parsedMint.extensions) {
    if (ext.typeId === 12 && ext.decoded?.delegate) {
      score -= 28;
      findings.push({
        id: 'permanent-delegate',
        severity: 'critical',
        delta: -28,
        titleVi: 'Token-2022: PermanentDelegate đang hoạt động',
        titleEn: 'Token-2022: Active PermanentDelegate',
        detailVi: `Delegate ${ext.decoded.delegate} có toàn quyền chuyển hoặc đốt token từ MỌI ví người dùng mà không cần chữ ký!`,
        detailEn: `Delegate ${ext.decoded.delegate} can transfer or burn tokens from ANY holder account without approval!`,
        lessonVi: 'Bắt buộc kiểm tra TLV Type 12 trước khi tích hợp Token-2022 vào Vault/Escrow — kẻ xấu có thể rút cạn pool nếu không lọc.',
        lessonEn: 'Always parse TLV Type 12 before integrating Token-2022 into DeFi vaults—malicious mints can drain pools.',
      });
    }

    if (ext.typeId === 1) {
      const bps = Math.max(
        ext.decoded?.olderTransferFee?.basisPoints || 0,
        ext.decoded?.newerTransferFee?.basisPoints || 0
      );
      const hasConfigAuth = Boolean(ext.decoded?.configAuthority);
      if (bps >= 500) {
        score -= 20;
        findings.push({
          id: 'transfer-fee-high',
          severity: 'high',
          delta: -20,
          titleVi: `Token-2022: Phí chuyển cao (${(bps / 100).toFixed(2)}%)`,
          titleEn: `Token-2022: High Transfer Fee (${(bps / 100).toFixed(2)}%)`,
          detailVi: `Mỗi giao dịch chuyển bị khấu trừ ${bps} bps (${(bps / 100).toFixed(2)}%).`,
          detailEn: `Every token transfer deducts ${bps} bps (${(bps / 100).toFixed(2)}%).`,
          lessonVi: 'Khi viết smart contract Anchor dùng Token-2022, phải dùng transfer_checked và tính số tiền thực nhận sau phí.',
          lessonEn: 'Anchor programs handling Token-2022 must account for post-fee net amounts to prevent accounting bugs.',
        });
      } else if (bps > 0 || hasConfigAuth) {
        const penalty = bps > 0 ? -8 : -6;
        score += penalty;
        findings.push({
          id: 'transfer-fee-config',
          severity: 'medium',
          delta: penalty,
          titleVi: bps > 0
            ? `Token-2022: Có TransferFeeConfig (${(bps / 100).toFixed(2)}%)`
            : 'Token-2022: TransferFeeConfig = 0% nhưng quyền chỉnh phí còn mở',
          titleEn: bps > 0
            ? `Token-2022: TransferFeeConfig active (${(bps / 100).toFixed(2)}%)`
            : 'Token-2022: TransferFeeConfig is 0% but configAuthority is mutable',
          detailVi: hasConfigAuth
            ? `Config Authority (${ext.decoded.configAuthority}) có thể tăng phí chuyển trong tương lai.`
            : 'Phí chuyển được giữ cố định (configAuthority đã khóa).',
          detailEn: hasConfigAuth
            ? `Config Authority (${ext.decoded.configAuthority}) can raise transfer fees in future epochs.`
            : 'Transfer fee config authority is revoked (immutable fee).',
        });
      }
    }

    if (ext.typeId === 6 && ext.decoded?.state === 'Frozen') {
      score -= 16;
      findings.push({
        id: 'default-frozen',
        severity: 'high',
        delta: -16,
        titleVi: 'Token-2022: DefaultAccountState = Frozen',
        titleEn: 'Token-2022: DefaultAccountState = Frozen',
        detailVi: 'Mọi ví mới tạo sẽ ở trạng thái ĐÓNG BĂNG mặc định cho tới khi bên phát hành mở khóa.',
        detailEn: 'All newly created token accounts start FROZEN until explicitly thawed by the issuer.',
      });
    }

    if (ext.typeId === 14 && ext.decoded?.programId) {
      score -= 12;
      findings.push({
        id: 'transfer-hook',
        severity: 'medium',
        delta: -12,
        titleVi: 'Token-2022: Có TransferHook thực thi mã tùy chỉnh',
        titleEn: 'Token-2022: Custom TransferHook Program active',
        detailVi: `Program ${ext.decoded.programId} chạy tự động trên mỗi lệnh chuyển (có thể chặn giao dịch hoặc tăng Compute Units).`,
        detailEn: `Program ${ext.decoded.programId} runs via CPI on every transfer (can block transfers or spike CU usage).`,
      });
    }

    if (ext.typeId === 26 && ext.decoded?.authority) {
      score -= 12;
      findings.push({
        id: 'pausable',
        severity: 'medium',
        delta: -12,
        titleVi: ext.decoded.paused
          ? 'Token-2022: Token đang bị TẠM DỪNG (Paused)'
          : 'Token-2022: Có quyền tạm dừng toàn mạng (Pausable)',
        titleEn: ext.decoded.paused
          ? 'Token-2022: Token transfers are currently PAUSED'
          : 'Token-2022: Global Pausable authority enabled',
        detailVi: `Authority ${ext.decoded.authority} có thể bật/tắt tạm dừng toàn bộ lệnh chuyển.`,
        detailEn: `Authority ${ext.decoded.authority} can pause or resume all transfers globally.`,
      });
    }

    if (ext.typeId === 3 && ext.decoded?.closeAuthority) {
      score -= 6;
      findings.push({
        id: 'mint-close-authority',
        severity: 'low',
        delta: -6,
        titleVi: 'Token-2022: Có MintCloseAuthority',
        titleEn: 'Token-2022: MintCloseAuthority present',
        detailVi: `Authority ${ext.decoded.closeAuthority} có thể đóng tài khoản Mint khi nguồn cung về 0.`,
        detailEn: `Authority ${ext.decoded.closeAuthority} can close the mint account once supply reaches 0.`,
      });
    }

    if (ext.typeId === 9) {
      findings.push({
        id: 'non-transferable',
        severity: 'info',
        delta: 0,
        titleVi: 'Token-2022: NonTransferable (Soulbound)',
        titleEn: 'Token-2022: NonTransferable (Soulbound)',
        detailVi: 'Token gắn chết với ví nhận (thường dùng cho chứng chỉ, KYC, vé sự kiện).',
        detailEn: 'Token cannot be transferred between wallets (standard for badges, credentials, or KYC).',
      });
    }
  }

  // 4. Top Holder Concentration
  let top1Pct = 0;
  let top5Pct = 0;
  let top10Pct = 0;
  const supplyNum = Number(BigInt(parsedMint.supplyRaw));
  const topHolders = [];

  if (supplyNum > 0 && Array.isArray(largestAccounts) && largestAccounts.length > 0) {
    largestAccounts.slice(0, 10).forEach((acc, idx) => {
      const amt = Number(BigInt(acc.amount || '0'));
      const pct = (amt / supplyNum) * 100;
      if (idx === 0) top1Pct = pct;
      if (idx < 5) top5Pct += pct;
      top10Pct += pct;
      topHolders.push({
        rank: idx + 1,
        address: acc.address,
        uiAmountString: acc.uiAmountString || formatTokenAmount(BigInt(acc.amount || '0'), parsedMint.decimals),
        pct,
      });
    });

    if (top10Pct > 80) {
      score -= 18;
      findings.push({
        id: 'holder-conc-high',
        severity: 'high',
        delta: -18,
        titleVi: `Tập trung nguồn cung rất cao (Top 10 giữ ${top10Pct.toFixed(1)}%)`,
        titleEn: `Extreme Holder Concentration (Top 10 hold ${top10Pct.toFixed(1)}%)`,
        detailVi: `Top 1 tài khoản đang giữ ${top1Pct.toFixed(1)}% tổng cung. Lưu ý: có thể bao gồm ví kho sàn CEX/Pool thanh khoản.`,
        detailEn: `Top 1 account holds ${top1Pct.toFixed(1)}% of total supply (note: may include CEX vaults or LP pools).`,
      });
    } else if (top10Pct > 50) {
      score -= 10;
      findings.push({
        id: 'holder-conc-med',
        severity: 'medium',
        delta: -10,
        titleVi: `Tập trung nguồn cung khá cao (Top 10 giữ ${top10Pct.toFixed(1)}%)`,
        titleEn: `Elevated Holder Concentration (Top 10 hold ${top10Pct.toFixed(1)}%)`,
        detailVi: `Top 5 giữ ${top5Pct.toFixed(1)}%, Top 10 giữ ${top10Pct.toFixed(1)}%.`,
        detailEn: `Top 5 hold ${top5Pct.toFixed(1)}%, Top 10 hold ${top10Pct.toFixed(1)}%.`,
      });
    } else {
      findings.push({
        id: 'holder-conc-ok',
        severity: 'safe',
        delta: 0,
        titleVi: `Phân bổ nguồn cung lành mạnh (Top 10 giữ ${top10Pct.toFixed(1)}%)`,
        titleEn: `Healthy Supply Distribution (Top 10 hold ${top10Pct.toFixed(1)}%)`,
        detailVi: `Top 1 giữ ${top1Pct.toFixed(1)}%, Top 5 giữ ${top5Pct.toFixed(1)}%.`,
        detailEn: `Top 1 holds ${top1Pct.toFixed(1)}%, Top 5 hold ${top5Pct.toFixed(1)}%.`,
      });
    }
  }

  if (isRegulated) {
    findings.push({
      id: 'regulated-issuer-note',
      severity: 'info',
      delta: 0,
      titleVi: 'Ghi chú ngữ cảnh: Tài sản do tổ chức pháp lý phát hành (Stablecoin)',
      titleEn: 'Context Note: Regulated Institutional Stablecoin',
      detailVi: 'Các stablecoin pháp định (USDC, PYUSD, USDT) cố tình giữ Mint/Freeze hoặc PermanentDelegate để tuân thủ pháp lý — khác với memecoin/DeFi ẩn danh.',
      detailEn: 'Regulated stablecoins (USDC, PYUSD, USDT) intentionally retain Mint/Freeze or PermanentDelegate for regulatory compliance—unlike anonymous tokens.',
    });
  }

  score = Math.max(0, Math.min(100, score));
  let grade = 'SAFE';
  if (score < 45) grade = 'CRITICAL';
  else if (score < 70) grade = 'CAUTION';
  else if (score < 88) grade = 'MODERATE';

  return {
    score,
    grade,
    isRegulated,
    concentration: { top1Pct, top5Pct, top10Pct },
    topHolders,
    findings,
  };
}

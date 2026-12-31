import test from 'node:test';
import assert from 'node:assert/strict';

import {
  decodeBase58,
  encodeBase58,
  formatTokenAmount,
  isValidSignature,
  isValidSolanaAddress,
} from '../src/solana/base58.js';
import { PROGRAM_IDS } from '../src/solana/rpc.js';
import { evaluateMintRisk, parseMintAccountBytes } from '../src/solana/token2022.js';
import { analyzeWalletAccounts } from '../src/solana/walletAudit.js';
import { decodeTransaction } from '../src/solana/txDecoder.js';
import { buildSolanaPayUrl, generateQrMatrix, renderQrSvg } from '../src/solana/qr.js';

function writeBorshString(str) {
  const utf8 = new TextEncoder().encode(str);
  const out = new Uint8Array(4 + utf8.length);
  new DataView(out.buffer).setUint32(0, utf8.length, true);
  out.set(utf8, 4);
  return out;
}

function concatBytes(chunks) {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function makeTlv(typeId, payload) {
  const header = new Uint8Array(4);
  const view = new DataView(header.buffer);
  view.setUint16(0, typeId, true);
  view.setUint16(2, payload.length, true);
  return concatBytes([header, payload]);
}

test('Base58 roundtrip & Solana pubkey/signature validation', () => {
  const usdcMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  assert.equal(isValidSolanaAddress(usdcMint), true);
  assert.equal(encodeBase58(decodeBase58(usdcMint)), usdcMint);

  const systemProg = '11111111111111111111111111111111';
  const sysBytes = decodeBase58(systemProg);
  assert.equal(sysBytes.length, 32);
  assert.equal(sysBytes.every((b) => b === 0), true);
  assert.equal(encodeBase58(sysBytes), systemProg);

  assert.equal(isValidSolanaAddress('not-a-valid-address-0OIl'), false);
  assert.equal(isValidSolanaAddress('12345'), false);

  const sigBytes = new Uint8Array(64).fill(7);
  const sigStr = encodeBase58(sigBytes);
  assert.equal(isValidSignature(sigStr), true);
  assert.equal(isValidSignature(usdcMint), false);

  assert.equal(formatTokenAmount(1_234_567_890n, 6, 4), '1,234.5678');
});

test('Token-2022 binary TLV parser decodes Mint + PermanentDelegate + TransferFee + TokenMetadata', () => {
  const base = new Uint8Array(166); // 0..82 Mint + 82..165 zero pad + 165 AccountType
  const view = new DataView(base.buffer);

  const mintAuth = decodeBase58('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
  const freezeAuth = decodeBase58('2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo');
  const permDelegate = decodeBase58('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN');

  view.setUint32(0, 1, true); // mintAuthority = Some
  base.set(mintAuth, 4);
  view.setBigUint64(36, 500_000_000_000n, true); // 500,000.000000
  base[44] = 6; // decimals
  base[45] = 1; // isInitialized
  view.setUint32(46, 1, true); // freezeAuthority = Some
  base.set(freezeAuth, 50);
  base[165] = 1; // AccountType::Mint

  // Extension 1: TransferFeeConfig (108 bytes, 250 bps = 2.5%)
  const feePayload = new Uint8Array(108);
  const feeView = new DataView(feePayload.buffer);
  feePayload.set(mintAuth, 0);
  feeView.setBigUint64(72, 650n, true);
  feeView.setBigUint64(80, 1_000_000n, true);
  feeView.setUint16(88, 250, true);
  feeView.setBigUint64(90, 651n, true);
  feeView.setBigUint64(98, 1_000_000n, true);
  feeView.setUint16(106, 250, true);

  // Extension 12: PermanentDelegate (32 bytes)
  const delPayload = permDelegate;

  // Extension 19: TokenMetadata (Borsh)
  const metaPayload = concatBytes([
    mintAuth,
    freezeAuth,
    writeBorshString('Vietnam Test USD'),
    writeBorshString('VNUSD'),
    writeBorshString('https://example.org/vnusd.json'),
    new Uint8Array([0, 0, 0, 0]),
  ]);

  const fullBytes = concatBytes([
    base,
    makeTlv(1, feePayload),
    makeTlv(12, delPayload),
    makeTlv(19, metaPayload),
  ]);

  const parsed = parseMintAccountBytes(fullBytes, PROGRAM_IDS.TOKEN_2022);
  assert.equal(parsed.isToken2022, true);
  assert.equal(parsed.decimals, 6);
  assert.equal(parsed.supplyFormatted, '500,000');
  assert.equal(parsed.mintAuthority, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
  assert.equal(parsed.freezeAuthority, '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo');
  assert.equal(parsed.extensions.length, 3);
  assert.equal(parsed.extensions[0].name, 'TransferFeeConfig');
  assert.equal(parsed.extensions[0].decoded.newerTransferFee.basisPoints, 250);
  assert.equal(parsed.extensions[1].name, 'PermanentDelegate');
  assert.equal(parsed.extensions[1].decoded.delegate, 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN');
  assert.equal(parsed.metadata.name, 'Vietnam Test USD');
  assert.equal(parsed.metadata.symbol, 'VNUSD');

  const risk = evaluateMintRisk(parsed, [{ address: 'Holder1', amount: '450000000000', uiAmountString: '450000' }]);
  assert.equal(risk.grade, 'CRITICAL');
  assert.ok(risk.findings.some((f) => f.id === 'permanent-delegate'));
  assert.ok(risk.findings.some((f) => f.id === 'transfer-fee-config'));
  assert.ok(risk.findings.some((f) => f.id === 'holder-conc-high'));
});

test('Wallet hygiene analyzer flags active delegates and computes exact reclaimable rent', () => {
  const legacy = [
    {
      pubkey: 'AtaEmpty11111111111111111111111111111111111',
      account: {
        lamports: 2_039_280,
        data: { parsed: { info: { mint: 'MintA', state: 'initialized', tokenAmount: { amount: '0', uiAmount: 0, uiAmountString: '0', decimals: 6 } } } },
      },
    },
    {
      pubkey: 'AtaDelegated1111111111111111111111111111111',
      account: {
        lamports: 2_039_280,
        data: {
          parsed: {
            info: {
              mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
              state: 'initialized',
              delegate: 'EvilSpender11111111111111111111111111111111',
              delegatedAmount: { uiAmountString: '500' },
              tokenAmount: { amount: '100000000', uiAmount: 100, uiAmountString: '100', decimals: 6 },
            },
          },
        },
      },
    },
  ];
  const t22 = [
    {
      pubkey: 'AtaT22Empty11111111111111111111111111111111',
      account: {
        lamports: 2_157_600,
        data: { parsed: { info: { mint: 'MintB', state: 'initialized', tokenAmount: { amount: '0', uiAmount: 0, uiAmountString: '0', decimals: 9 } } } },
      },
    },
  ];

  const report = analyzeWalletAccounts('Wallet111', 2_500_000_000, legacy, t22);
  assert.equal(report.solBalance, 2.5);
  assert.equal(report.emptyCount, 2);
  assert.equal(report.delegatedCount, 1);
  assert.equal(report.reclaimableLamports, 2_039_280 + 2_157_600);
  assert.ok(report.cleanupCommands.some((c) => c.includes('spl-token revoke AtaDelegated1111111111111111111111111111111')));
  assert.ok(report.cleanupCommands.some((c) => c.includes('--program-id TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')));
});

test('Transaction decoder handles Versioned v0 ALT loadedAddresses + ComputeBudget + diffs', () => {
  // ComputeBudget SetComputeUnitLimit(250_000) -> [0x02, u32 LE]
  const limitBytes = new Uint8Array(5);
  limitBytes[0] = 2;
  new DataView(limitBytes.buffer).setUint32(1, 250_000, true);

  // ComputeBudget SetComputeUnitPrice(50_000 microLamports) -> [0x03, u64 LE]
  const priceBytes = new Uint8Array(9);
  priceBytes[0] = 3;
  new DataView(priceBytes.buffer).setBigUint64(1, 50_000n, true);

  const mockTx = {
    slot: 312345678,
    blockTime: 1798730000,
    version: 0,
    transaction: {
      signatures: ['MockSig111'],
      message: {
        accountKeys: [
          { pubkey: 'Payer111', signer: true, writable: true },
          { pubkey: 'ComputeBudget111111111111111111111111111111', signer: false, writable: false },
        ],
        instructions: [
          { programId: 'ComputeBudget111111111111111111111111111111', data: encodeBase58(limitBytes) },
          { programId: 'ComputeBudget111111111111111111111111111111', data: encodeBase58(priceBytes) },
          { programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4', parsed: { type: 'route' } },
        ],
      },
    },
    meta: {
      err: null,
      fee: 17_500,
      computeUnitsConsumed: 142_300,
      preBalances: [5_000_000_000, 1, 1_000_000_000],
      postBalances: [4_999_982_500, 1, 1_500_000_000],
      loadedAddresses: {
        writable: ['AltReceiver222'],
        readonly: ['AltMint333'],
      },
      preTokenBalances: [
        { accountIndex: 2, owner: 'Payer111', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', uiTokenAmount: { amount: '10000000', decimals: 6 } },
      ],
      postTokenBalances: [
        { accountIndex: 2, owner: 'Payer111', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', uiTokenAmount: { amount: '45000000', decimals: 6 } },
      ],
      innerInstructions: [
        { index: 2, instructions: [{ programId: PROGRAM_IDS.SPL_TOKEN, parsed: { type: 'transferChecked' } }] },
      ],
      logMessages: ['Program JUP6... invoke [1]', 'Program JUP6... success'],
    },
  };

  const decoded = decodeTransaction(mockTx);
  assert.equal(decoded.success, true);
  assert.equal(decoded.version, 'v0');
  assert.equal(decoded.cuLimit, 250_000);
  assert.equal(decoded.cuPriceMicroLamports, 50_000);
  assert.equal(decoded.priorityFeeLamports, 12_500);
  assert.equal(decoded.altAccountsLoaded, 2);
  assert.equal(decoded.solDiffs.find((d) => d.pubkey === 'AltReceiver222')?.deltaSol, 0.5);
  assert.equal(decoded.tokenDiffs[0].deltaUi, 35);
  assert.equal(decoded.instructions[2].inner[0].action, 'transferChecked');
});

test('ISO/IEC 18004 QR generator builds valid short & long (v7+) Solana Pay QR SVGs', () => {
  const shortUri = buildSolanaPayUrl({
    recipient: '86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY',
    amount: 5.5,
  });
  assert.equal(shortUri, 'solana:86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY?amount=5.5');

  const mShort = generateQrMatrix(shortUri);
  assert.ok(mShort.version >= 3 && mShort.version <= 6);
  assert.equal(mShort.modules.length, mShort.size);
  // Check top-left finder center is dark (1)
  assert.equal(mShort.modules[3][3], 1);
  // Check dark module at (size - 8, 8) is always 1
  assert.equal(mShort.modules[mShort.size - 8][8], 1);

  // Force Version >= 7 (>120 bytes) to verify alignment patterns on timing lines
  const longUri = buildSolanaPayUrl({
    recipient: '86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY',
    amount: 12.3456,
    splToken: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
    label: 'Superteam Vietnam Build Station',
    message: 'Winter Challenge Coffee Split Bill - Group 4 Builders',
  });
  const mLong = generateQrMatrix(longUri);
  assert.ok(mLong.version >= 7);
  // Alignment pattern center on row 6 (e.g., [6, center]) must be dark (1) with light ring around it
  const mid = Math.floor((mLong.size - 1) / 2);
  assert.equal(mLong.modules[6][mid], 1);
  assert.equal(mLong.modules[5][mid], 0);

  const svgRes = renderQrSvg(longUri);
  assert.ok(svgRes.svg.startsWith('<svg '));
  assert.ok(svgRes.svg.includes('</svg>'));
});

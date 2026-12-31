# SolShield VN — Solana Token-2022, Wallet & Tx Pre-Flight Auditor

**Built for [Superteam Vietnam — Build Station: Winter Challenge](https://vn.superteam.fun/winter-challenge/)**

> **Live Demo:** https://giapquang2007-ctrl.github.io/solshield-vn/

**SolShield VN** is a zero-dependency, browser-native Solana security telemetry & developer toolkit (bilingual **Vietnamese / English**) that connects directly to live **Solana Mainnet-Beta & Devnet JSON-RPC** with automatic multi-node failover.

---

## Key Capabilities

1. **Binary SPL & Token-2022 TLV X-Ray (`src/solana/token2022.js`)**
   - Decodes raw on-chain account bytes directly with `DataView` (82-byte base Mint + 165-byte alignment + `AccountType` discriminator + packed `(u16 Type, u16 Length, Payload)` TLV stream).
   - Surfaces **PermanentDelegate (Type 12)**, **TransferFeeConfig (Type 1)**, **DefaultAccountState (Type 6)**, **TransferHook (Type 14)**, **Pausable (Type 26)**, **MetadataPointer (Type 18)**, and **TokenMetadata (Type 19)** alongside Top-10 Holder Concentration and a transparent 0–100 safety score.
2. **Wallet Hygiene & Rent-Lock Reclaim Auditor (`src/solana/walletAudit.js`)**
   - Scans both **Classic SPL Token** and **Token-2022** accounts in parallel (connect Phantom/Solflare or paste any address).
   - Flags active external token **delegates** (`CRITICAL` drain vector) and calculates exact **reclaimable rent SOL** trapped in empty zero-balance ATAs (`~0.00203928 SOL` each), outputting ready-to-run `spl-token revoke` and `spl-token gc` commands.
3. **Versioned v0 Transaction, Compute Budget & CPI Decoder (`src/solana/txDecoder.js`)**
   - Properly merges Address Lookup Table (`meta.loadedAddresses.writable` & `readonly`) accounts so balance diffs never misalign on Jupiter/Raydium v0 swaps.
   - Decodes `ComputeBudget` instructions (`SetComputeUnitLimit`, `SetComputeUnitPrice` in `microLamports/CU`), SOL/SPL net balance diffs, and nested inner CPI call trees.
4. **Vietnam Bill-Split Solana Pay QR & Devnet Sandbox (`src/solana/qr.js`)**
   - Pure client-side ISO/IEC 18004 QR code encoder (Byte mode, ECC Level M, Versions 1–14) with VND ↔ USDC/SOL split calculator and a live Solana Devnet Faucet & balance watcher.
5. **Multi-RPC Failover Telemetry (`src/solana/rpc.js`)**
   - Automatically fails over `PublicNode → Solana Official → dRPC Public` on `403`/`429`/timeout errors and supports BYO Custom RPC (Helius, QuickNode, Triton) stored locally in `localStorage`.

---

## Run Locally & Test

Requires **Node.js 20+** (zero `npm install` needed):

```bash
# Run automated unit tests (Base58, Token-2022 TLV binary parser, Wallet Audit, v0 Tx Decoder, ISO QR)
node --test

# Start local static server at http://127.0.0.1:4173
node server.mjs
```

---

## License

MIT License — built openly by `giapquang2007-ctrl` for the Solana Vietnam builder community.

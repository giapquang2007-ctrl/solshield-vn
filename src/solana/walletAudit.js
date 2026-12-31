// Solana Wallet Hygiene, Active Delegate Exposure & Rent-Lock Reclaim Analyzer

import { PROGRAM_IDS } from './rpc.js';

export const LAMPORTS_PER_SOL = 1_000_000_000;
export const STANDARD_ATA_RENT_LAMPORTS = 2_039_280; // 0.00203928 SOL for 165-byte SPL Token Account

export const KNOWN_MINT_LABELS = {
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': 'USDC',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': 'USDT',
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': 'PYUSD',
  'So11111111111111111111111111111111111111112': 'WSOL',
  'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN': 'JUP',
  'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263': 'BONK',
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So': 'mSOL',
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn': 'JitoSOL',
  '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU': 'USDC-Dev',
};

export function analyzeWalletAccounts(walletAddress, solLamports, legacyAccounts = [], token2022Accounts = []) {
  const normalized = [];

  const ingest = (items, programLabel, programId) => {
    for (const item of items) {
      const pubkey = item.pubkey;
      const lamports = Number(item.account?.lamports ?? STANDARD_ATA_RENT_LAMPORTS);
      const info = item.account?.data?.parsed?.info;
      if (!info) continue;

      const rawAmount = BigInt(info.tokenAmount?.amount || '0');
      const uiAmount = info.tokenAmount?.uiAmount ?? 0;
      const uiAmountString = info.tokenAmount?.uiAmountString ?? '0';
      const decimals = info.tokenAmount?.decimals ?? 0;
      const isEmpty = rawAmount === 0n;
      const isFrozen = info.state === 'frozen';
      const delegate = info.delegate || null;
      const delegatedAmount = info.delegatedAmount?.uiAmountString || null;
      const hasDelegate = Boolean(delegate);

      normalized.push({
        pubkey,
        mint: info.mint,
        label: KNOWN_MINT_LABELS[info.mint] || null,
        programLabel,
        programId,
        decimals,
        rawAmount: rawAmount.toString(),
        uiAmount,
        uiAmountString,
        lamports,
        rentSol: lamports / LAMPORTS_PER_SOL,
        state: info.state || 'initialized',
        isEmpty,
        isFrozen,
        hasDelegate,
        delegate,
        delegatedAmount,
        closeAuthority: info.closeAuthority || null,
      });
    }
  };

  ingest(legacyAccounts, 'SPL Token', PROGRAM_IDS.SPL_TOKEN);
  ingest(token2022Accounts, 'Token-2022', PROGRAM_IDS.TOKEN_2022);

  const emptyAccounts = normalized.filter((a) => a.isEmpty && !a.isFrozen);
  const delegatedAccounts = normalized.filter((a) => a.hasDelegate);
  const frozenAccounts = normalized.filter((a) => a.isFrozen);
  const activeAccounts = normalized.filter((a) => !a.isEmpty);

  const reclaimableLamports = emptyAccounts.reduce((sum, a) => sum + a.lamports, 0);
  const totalLockedRentLamports = normalized.reduce((sum, a) => sum + a.lamports, 0);

  // Hygiene Score (0-100)
  let hygieneScore = 100;
  if (delegatedAccounts.length > 0) {
    hygieneScore -= Math.min(50, delegatedAccounts.length * 25);
  }
  if (emptyAccounts.length > 0) {
    hygieneScore -= Math.min(25, emptyAccounts.length * 2);
  }
  if (frozenAccounts.length > 0) {
    hygieneScore -= Math.min(15, frozenAccounts.length * 5);
  }
  hygieneScore = Math.max(0, Math.min(100, hygieneScore));

  // Ready-to-run Solana CLI cleanup commands
  const cleanupCommands = [];
  if (delegatedAccounts.length > 0) {
    cleanupCommands.push('# 1. Revoke risky external token delegates immediately:');
    delegatedAccounts.slice(0, 10).forEach((acc) => {
      cleanupCommands.push(`spl-token revoke ${acc.pubkey}`);
    });
  }
  if (emptyAccounts.length > 0) {
    cleanupCommands.push('# 2. Reclaim rent SOL from zero-balance empty accounts:');
    cleanupCommands.push('spl-token gc');
    emptyAccounts.slice(0, 6).forEach((acc) => {
      const flag = acc.programId === PROGRAM_IDS.TOKEN_2022 ? ` --program-id ${PROGRAM_IDS.TOKEN_2022}` : '';
      cleanupCommands.push(`spl-token close --address ${acc.pubkey}${flag}`);
    });
  }

  // Sort accounts: delegated first, then active by balance desc, then empty
  const sortedAccounts = [...normalized].sort((a, b) => {
    if (a.hasDelegate !== b.hasDelegate) return a.hasDelegate ? -1 : 1;
    if (a.isEmpty !== b.isEmpty) return a.isEmpty ? 1 : -1;
    return b.uiAmount - a.uiAmount;
  });

  return {
    walletAddress,
    solLamports,
    solBalance: solLamports / LAMPORTS_PER_SOL,
    totalTokenAccounts: normalized.length,
    legacyCount: legacyAccounts.length,
    token2022Count: token2022Accounts.length,
    activeCount: activeAccounts.length,
    emptyCount: emptyAccounts.length,
    delegatedCount: delegatedAccounts.length,
    frozenCount: frozenAccounts.length,
    reclaimableLamports,
    reclaimableSol: reclaimableLamports / LAMPORTS_PER_SOL,
    totalLockedRentSol: totalLockedRentLamports / LAMPORTS_PER_SOL,
    hygieneScore,
    delegatedAccounts,
    emptyAccounts,
    frozenAccounts,
    accounts: sortedAccounts,
    cleanupCommands,
  };
}

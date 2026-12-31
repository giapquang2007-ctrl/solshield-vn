// Solana Versioned (v0 + Legacy) Transaction, Balance Diff, Compute Budget & CPI Decoder

import { decodeBase58 } from './base58.js';
import { KNOWN_MINT_LABELS, LAMPORTS_PER_SOL } from './walletAudit.js';

export const PROGRAM_REGISTRY = {
  '11111111111111111111111111111111': { name: 'System Program', category: 'Core' },
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA': { name: 'SPL Token', category: 'Token' },
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb': { name: 'Token-2022', category: 'Token' },
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL': { name: 'Associated Token', category: 'Token' },
  'ComputeBudget111111111111111111111111111111': { name: 'Compute Budget', category: 'Core' },
  'AddressLookupTab1e1111111111111111111111111': { name: 'Address Lookup Table', category: 'Core' },
  'Stake11111111111111111111111111111111111111': { name: 'Stake Program', category: 'Core' },
  'Vote111111111111111111111111111111111111111': { name: 'Vote Program', category: 'Core' },
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr': { name: 'SPL Memo v2', category: 'Utility' },
  'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo': { name: 'SPL Memo v1', category: 'Utility' },
  'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4': { name: 'Jupiter Aggregator v6', category: 'DeFi' },
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': { name: 'Raydium AMM v4', category: 'DeFi' },
  'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK': { name: 'Raydium CLMM', category: 'DeFi' },
  'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C': { name: 'Raydium CPMM', category: 'DeFi' },
  'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc': { name: 'Orca Whirlpool', category: 'DeFi' },
  'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo': { name: 'Meteora DLMM', category: 'DeFi' },
  '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P': { name: 'Pump.fun', category: 'Launchpad' },
  'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s': { name: 'Metaplex Metadata', category: 'NFT' },
  'BGUMAp9Gq7iTEuizy4pqaxsTyUCBK68MDfK752saRPUY': { name: 'Bubblegum cNFT', category: 'NFT' },
  'PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY': { name: 'Phoenix DEX', category: 'DeFi' },
};

export function labelProgram(programId) {
  return PROGRAM_REGISTRY[programId] || { name: 'Custom Program', category: 'Unknown' };
}

function parseComputeBudgetInstruction(ix) {
  if (ix.programId !== 'ComputeBudget111111111111111111111111111111' || !ix.data) return null;
  try {
    const raw = decodeBase58(ix.data);
    if (raw.length === 0) return null;
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const disc = raw[0];
    if (disc === 2 && raw.length >= 5) {
      return { type: 'SetComputeUnitLimit', units: view.getUint32(1, true) };
    }
    if (disc === 3 && raw.length >= 9) {
      return { type: 'SetComputeUnitPrice', microLamports: Number(view.getBigUint64(1, true)) };
    }
    if (disc === 4 && raw.length >= 5) {
      return { type: 'SetLoadedAccountsDataSizeLimit', bytes: view.getUint32(1, true) };
    }
  } catch {
    return null;
  }
  return null;
}

export function decodeTransaction(txResult, signature = '') {
  if (!txResult || !txResult.transaction || !txResult.meta) {
    throw new Error('Transaction not found or missing metadata');
  }

  const { transaction, meta, slot, blockTime, version } = txResult;
  const message = transaction.message || {};

  // Build complete account key list including Versioned v0 ALT loadedAddresses
  const staticKeys = (message.accountKeys || []).map((k) =>
    typeof k === 'string'
      ? { pubkey: k, signer: false, writable: false, source: 'static' }
      : { pubkey: k.pubkey, signer: Boolean(k.signer), writable: Boolean(k.writable), source: 'static' }
  );
  const altWritable = (meta.loadedAddresses?.writable || []).map((pubkey) => ({
    pubkey,
    signer: false,
    writable: true,
    source: 'ALT-writable',
  }));
  const altReadonly = (meta.loadedAddresses?.readonly || []).map((pubkey) => ({
    pubkey,
    signer: false,
    writable: false,
    source: 'ALT-readonly',
  }));
  const allAccounts = [...staticKeys, ...altWritable, ...altReadonly];

  // 1. SOL Balance Diffs
  const preBalances = meta.preBalances || [];
  const postBalances = meta.postBalances || [];
  const solDiffs = [];
  const len = Math.min(allAccounts.length, preBalances.length, postBalances.length);
  for (let i = 0; i < len; i++) {
    const deltaLamports = postBalances[i] - preBalances[i];
    if (deltaLamports !== 0) {
      solDiffs.push({
        index: i,
        pubkey: allAccounts[i].pubkey,
        signer: allAccounts[i].signer,
        source: allAccounts[i].source,
        preSol: preBalances[i] / LAMPORTS_PER_SOL,
        postSol: postBalances[i] / LAMPORTS_PER_SOL,
        deltaLamports,
        deltaSol: deltaLamports / LAMPORTS_PER_SOL,
      });
    }
  }

  // 2. SPL Token Balance Diffs
  const tokenMap = new Map();
  const keyOf = (entry) => `${entry.accountIndex}:${entry.mint}`;

  for (const pre of meta.preTokenBalances || []) {
    tokenMap.set(keyOf(pre), {
      accountIndex: pre.accountIndex,
      accountPubkey: allAccounts[pre.accountIndex]?.pubkey || `Index#${pre.accountIndex}`,
      owner: pre.owner || null,
      mint: pre.mint,
      label: KNOWN_MINT_LABELS[pre.mint] || null,
      decimals: pre.uiTokenAmount?.decimals ?? 0,
      preRaw: BigInt(pre.uiTokenAmount?.amount || '0'),
      postRaw: 0n,
    });
  }

  for (const post of meta.postTokenBalances || []) {
    const k = keyOf(post);
    const existing = tokenMap.get(k);
    if (existing) {
      existing.postRaw = BigInt(post.uiTokenAmount?.amount || '0');
      if (!existing.owner && post.owner) existing.owner = post.owner;
    } else {
      tokenMap.set(k, {
        accountIndex: post.accountIndex,
        accountPubkey: allAccounts[post.accountIndex]?.pubkey || `Index#${post.accountIndex}`,
        owner: post.owner || null,
        mint: post.mint,
        label: KNOWN_MINT_LABELS[post.mint] || null,
        decimals: post.uiTokenAmount?.decimals ?? 0,
        preRaw: 0n,
        postRaw: BigInt(post.uiTokenAmount?.amount || '0'),
      });
    }
  }

  const tokenDiffs = [];
  for (const entry of tokenMap.values()) {
    const deltaRaw = entry.postRaw - entry.preRaw;
    if (deltaRaw === 0n) continue;
    const scale = 10 ** entry.decimals;
    tokenDiffs.push({
      ...entry,
      deltaRaw: deltaRaw.toString(),
      preUi: Number(entry.preRaw) / scale,
      postUi: Number(entry.postRaw) / scale,
      deltaUi: Number(deltaRaw) / scale,
    });
  }

  // 3. Instructions, Compute Budget & Inner CPI Tree
  let cuLimit = null;
  let cuPriceMicroLamports = null;
  const innerByIndex = new Map();
  for (const innerGroup of meta.innerInstructions || []) {
    innerByIndex.set(innerGroup.index, innerGroup.instructions || []);
  }

  const instructions = (message.instructions || []).map((ix, idx) => {
    const prog = labelProgram(ix.programId);
    const cb = parseComputeBudgetInstruction(ix);
    if (cb?.type === 'SetComputeUnitLimit') cuLimit = cb.units;
    if (cb?.type === 'SetComputeUnitPrice') cuPriceMicroLamports = cb.microLamports;

    const action = cb
      ? `${cb.type}(${cb.units ?? cb.microLamports ?? cb.bytes})`
      : ix.parsed?.type || 'raw_instruction';

    const innerList = (innerByIndex.get(idx) || []).map((innerIx) => {
      const innerProg = labelProgram(innerIx.programId);
      return {
        programId: innerIx.programId,
        programName: innerProg.name,
        category: innerProg.category,
        action: innerIx.parsed?.type || 'cpi_call',
        info: innerIx.parsed?.info || null,
      };
    });

    return {
      index: idx + 1,
      programId: ix.programId,
      programName: prog.name,
      category: prog.category,
      action,
      info: ix.parsed?.info || null,
      inner: innerList,
    };
  });

  const feeLamports = meta.fee || 0;
  const sigCount = (transaction.signatures || []).length || 1;
  const baseFeeLamports = sigCount * 5000;
  const priorityFeeLamports = Math.max(0, feeLamports - baseFeeLamports);
  const cuConsumed = meta.computeUnitsConsumed ?? null;

  return {
    signature: signature || transaction.signatures?.[0] || '',
    success: meta.err === null,
    error: meta.err,
    slot,
    blockTime: blockTime ? new Date(blockTime * 1000).toISOString() : null,
    version: version === undefined ? 'legacy' : `v${version}`,
    feeLamports,
    feeSol: feeLamports / LAMPORTS_PER_SOL,
    baseFeeLamports,
    priorityFeeLamports,
    cuConsumed,
    cuLimit,
    cuPriceMicroLamports,
    totalAccounts: allAccounts.length,
    altAccountsLoaded: altWritable.length + altReadonly.length,
    feePayer: allAccounts[0]?.pubkey || null,
    solDiffs,
    tokenDiffs,
    instructions,
    logMessages: meta.logMessages || [],
  };
}

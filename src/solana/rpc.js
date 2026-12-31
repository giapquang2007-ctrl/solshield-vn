// Multi-RPC Solana JSON-RPC client with live health failover & latency telemetry

export const PROGRAM_IDS = {
  SYSTEM: '11111111111111111111111111111111',
  SPL_TOKEN: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  TOKEN_2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  ASSOCIATED_TOKEN: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  COMPUTE_BUDGET: 'ComputeBudget111111111111111111111111111111',
  JUPITER_V6: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
};

export const NETWORK_POOLS = {
  'mainnet-beta': [
    { name: 'PublicNode', url: 'https://solana-rpc.publicnode.com' },
    { name: 'Solana Official', url: 'https://api.mainnet-beta.solana.com' },
    { name: 'dRPC Public', url: 'https://solana.drpc.org' },
  ],
  devnet: [
    { name: 'Solana Devnet', url: 'https://api.devnet.solana.com' },
    { name: 'PublicNode Devnet', url: 'https://solana-devnet-rpc.publicnode.com' },
  ],
};

export const SAMPLE_MINTS = {
  'mainnet-beta': [
    {
      symbol: 'PYUSD',
      name: 'PayPal USD',
      badge: 'Token-2022',
      mint: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
      hintVi: 'Token-2022 có PermanentDelegate & TransferFee',
      hintEn: 'Token-2022 with PermanentDelegate & TransferFee',
    },
    {
      symbol: 'USDC',
      name: 'USD Coin',
      badge: 'SPL Classic',
      mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      hintVi: 'Stablecoin chuẩn SPL có Mint & Freeze Authority',
      hintEn: 'Classic SPL stablecoin with Mint & Freeze Authority',
    },
    {
      symbol: 'JUP',
      name: 'Jupiter',
      badge: 'Revoked',
      mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      hintVi: 'Đã khóa Mint & Freeze Authority (tham chiếu an toàn)',
      hintEn: 'Mint & Freeze authorities revoked (clean reference)',
    },
    {
      symbol: 'BONK',
      name: 'Bonk',
      badge: 'Community',
      mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      hintVi: 'SPL token cộng đồng nguồn cung cố định',
      hintEn: 'Fixed-supply community SPL token',
    },
  ],
  devnet: [
    {
      symbol: 'USDC-Dev',
      name: 'Circle Devnet USDC',
      badge: 'Devnet SPL',
      mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
      hintVi: 'USDC thử nghiệm chính thức của Circle trên Devnet',
      hintEn: 'Official Circle test USDC on Solana Devnet',
    },
    {
      symbol: 'WSOL',
      name: 'Wrapped SOL',
      badge: 'Native Wrap',
      mint: 'So11111111111111111111111111111111111111112',
      hintVi: 'Wrapped SOL chuẩn trên mọi cụm mạng Solana',
      hintEn: 'Canonical Wrapped SOL across Solana clusters',
    },
  ],
};

export const SAMPLE_WALLETS = {
  'mainnet-beta': [
    {
      label: 'Toly (Solana Co-founder)',
      address: 'toly.sol',
      resolved: '86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY',
    },
    {
      label: 'Jupiter Fee Vault',
      address: 'JUP Vault',
      resolved: '45ruCyfdRkWpRNGEqWzjCiXRHkZs8WXCLQ67Pnpye7Hp',
    },
  ],
  devnet: [
    {
      label: 'Solana Devnet Test Wallet',
      address: 'Devnet Sample',
      resolved: 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36ZPTg3',
    },
  ],
};

export class SolanaRpcClient {
  constructor(network = 'mainnet-beta', customRpcUrl = '') {
    this.network = network;
    this.customRpcUrl = customRpcUrl.trim();
    this.activeEndpoint = null;
    this.lastLatencyMs = null;
    this.failoverLog = [];
    this._reqId = 1;
    this._listeners = new Set();
  }

  onTelemetry(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit() {
    const snap = this.getTelemetry();
    for (const fn of this._listeners) {
      try {
        fn(snap);
      } catch {
        // ignore listener errors
      }
    }
  }

  setNetwork(network) {
    if (this.network !== network) {
      this.network = network;
      this.activeEndpoint = null;
      this.lastLatencyMs = null;
      this._emit();
    }
  }

  setCustomRpc(url) {
    this.customRpcUrl = (url || '').trim();
    this.activeEndpoint = null;
    this._emit();
  }

  getEndpoints() {
    const pool = NETWORK_POOLS[this.network] || NETWORK_POOLS['mainnet-beta'];
    if (this.customRpcUrl) {
      return [{ name: 'Custom RPC', url: this.customRpcUrl }, ...pool];
    }
    return pool;
  }

  getTelemetry() {
    return {
      network: this.network,
      activeEndpoint: this.activeEndpoint || this.getEndpoints()[0],
      lastLatencyMs: this.lastLatencyMs,
      failoverLog: this.failoverLog.slice(0, 6),
      hasCustomRpc: Boolean(this.customRpcUrl),
    };
  }

  async call(method, params = [], opts = {}) {
    const timeoutMs = opts.timeoutMs ?? 12000;
    const endpoints = this.getEndpoints();

    // Put last known healthy endpoint first for snappier UX
    const ordered = this.activeEndpoint
      ? [
          this.activeEndpoint,
          ...endpoints.filter((ep) => ep.url !== this.activeEndpoint.url),
        ]
      : endpoints;

    const errors = [];
    for (const ep of ordered) {
      const started = performance.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const res = await fetch(ep.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: this._reqId++,
            method,
            params,
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);

        const elapsed = Math.round(performance.now() - started);

        if (!res.ok) {
          const reason = `HTTP ${res.status}`;
          errors.push(`${ep.name}: ${reason}`);
          this._recordFailover(ep.name, method, reason);
          continue;
        }

        const payload = await res.json();
        if (payload.error) {
          const code = payload.error.code;
          const msg = payload.error.message || 'RPC Error';
          // Rate limit / forbidden / node unavailable -> failover to next node
          if (code === 429 || code === -32005 || code === -32004 || /rate|limit|forbidden|api key|too many/i.test(msg)) {
            errors.push(`${ep.name}: ${msg}`);
            this._recordFailover(ep.name, method, msg);
            continue;
          }
          // Deterministic RPC error (e.g., invalid params, airdrop limit)
          this.activeEndpoint = ep;
          this.lastLatencyMs = elapsed;
          this._emit();
          const err = new Error(msg);
          err.rpcCode = code;
          err.endpoint = ep.name;
          throw err;
        }

        this.activeEndpoint = ep;
        this.lastLatencyMs = elapsed;
        this._emit();
        return payload.result;
      } catch (err) {
        clearTimeout(timer);
        if (err && err.rpcCode !== undefined) {
          throw err;
        }
        const reason = err?.name === 'AbortError' ? 'Timeout' : (err?.message || 'Network/CORS');
        errors.push(`${ep.name}: ${reason}`);
        this._recordFailover(ep.name, method, reason);
      }
    }

    this._emit();
    throw new Error(`All ${this.network} RPC nodes failed (${errors.join(' | ')})`);
  }

  _recordFailover(nodeName, method, reason) {
    this.failoverLog.unshift({
      ts: new Date().toLocaleTimeString('en-GB', { hour12: false }),
      nodeName,
      method,
      reason,
    });
    if (this.failoverLog.length > 12) this.failoverLog.pop();
  }

  async ping() {
    const slot = await this.call('getSlot', [{ commitment: 'confirmed' }]);
    return { slot, latencyMs: this.lastLatencyMs, endpoint: this.activeEndpoint };
  }

  async getAccountInfoBase64(pubkey) {
    return this.call('getAccountInfo', [
      pubkey,
      { encoding: 'base64', commitment: 'confirmed' },
    ]);
  }

  async getTokenLargestAccounts(mint) {
    return this.call('getTokenLargestAccounts', [mint, { commitment: 'confirmed' }]);
  }

  async getBalance(pubkey) {
    return this.call('getBalance', [pubkey, { commitment: 'confirmed' }]);
  }

  async getParsedTokenAccountsByOwner(owner, programId) {
    return this.call('getTokenAccountsByOwner', [
      owner,
      { programId },
      { encoding: 'jsonParsed', commitment: 'confirmed' },
    ]);
  }

  async getSignaturesForAddress(address, limit = 8) {
    return this.call('getSignaturesForAddress', [
      address,
      { limit, commitment: 'confirmed' },
    ]);
  }

  async getTransaction(signature) {
    return this.call('getTransaction', [
      signature,
      {
        encoding: 'jsonParsed',
        commitment: 'confirmed',
        maxSupportedTransactionVersion: 0,
      },
    ]);
  }

  async requestAirdrop(pubkey, lamports = 1_000_000_000) {
    return this.call('requestAirdrop', [pubkey, lamports]);
  }
}

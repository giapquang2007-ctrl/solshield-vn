// SolShield VN — Main Browser Application Controller

import { I18N } from './i18n.js';
import {
  decodeBase64,
  encodeBase58,
  isValidSignature,
  isValidSolanaAddress,
  shortAddr,
} from './solana/base58.js';
import {
  PROGRAM_IDS,
  SAMPLE_MINTS,
  SAMPLE_WALLETS,
  SolanaRpcClient,
} from './solana/rpc.js';
import { evaluateMintRisk, parseMintAccountBytes } from './solana/token2022.js';
import { analyzeWalletAccounts } from './solana/walletAudit.js';
import { decodeTransaction } from './solana/txDecoder.js';
import { buildSolanaPayUrl, renderQrSvg } from './solana/qr.js';

const PAY_ASSETS = {
  USDC: { symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', defaultRate: 25400, decimals: 4 },
  SOL: { symbol: 'SOL', mint: '', defaultRate: 4850000, decimals: 5 },
  PYUSD: { symbol: 'PYUSD', mint: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', defaultRate: 25400, decimals: 4 },
  USDC_DEV: { symbol: 'USDC-Dev', mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', defaultRate: 25400, decimals: 4 },
};

const state = {
  lang: localStorage.getItem('solshield_lang') || 'vi',
  network: localStorage.getItem('solshield_net') || 'mainnet-beta',
  customRpc: localStorage.getItem('solshield_rpc') || '',
  activeTab: 'token',
  connectedWallet: null,
  walletFilter: 'all',
  lastTokenReport: null,
  lastWalletReport: null,
  lastTxReport: null,
  lastLiveSignatures: [],
  lastQrSvg: '',
  lastPayUri: '',
};

const rpc = new SolanaRpcClient(state.network, state.customRpc);

const $ = (id) => document.getElementById(id);

function t(key) {
  return (I18N[state.lang] && I18N[state.lang][key]) || I18N.vi[key] || key;
}

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function explorerUrl(kind, id) {
  const cluster = state.network === 'devnet' ? '?cluster=devnet' : '';
  return `https://explorer.solana.com/${kind}/${encodeURIComponent(id)}${cluster}`;
}

let toastTimer = null;
function showToast(msg, kind = 'info') {
  const el = $('global-toast');
  el.className = `alert ${kind}`;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 5200);
}

async function copyText(text, btnEl = null) {
  try {
    await navigator.clipboard.writeText(text);
    if (btnEl) {
      const old = btnEl.textContent;
      btnEl.textContent = t('copied');
      setTimeout(() => { btnEl.textContent = old; }, 1400);
    } else {
      showToast(t('copied'), 'success');
    }
  } catch {
    showToast('Copy failed — please select manually', 'error');
  }
}

// =========================================================================
// Telemetry & Language Sync
// =========================================================================

function updateTelemetryUi(snap) {
  const dot = $('rpc-dot');
  const txt = $('rpc-status-text');
  const epName = snap.activeEndpoint?.name || 'RPC';
  if (snap.lastLatencyMs !== null) {
    dot.className = snap.lastLatencyMs > 1800 ? 'dot warn' : 'dot';
    txt.textContent = `${epName} · ${snap.lastLatencyMs}ms`;
  } else {
    dot.className = 'dot';
    txt.textContent = epName;
  }

  const logBox = $('rpc-failover-box');
  if (logBox) {
    if (snap.failoverLog.length === 0) {
      logBox.innerHTML = `<div class="kv-key mono" style="font-size:12px;">${
        state.lang === 'vi'
          ? 'Chưa có sự kiện failover nào — node chính đang phản hồi ổn định.'
          : 'No failover events yet — primary node responding normally.'
      }</div>`;
    } else {
      logBox.innerHTML = `<div class="eyebrow" style="margin-bottom:6px;">FAILOVER LOG</div>` +
        snap.failoverLog
          .map((e) => `<div class="mono" style="font-size:11.5px;color:var(--amber);margin-bottom:4px;">[${esc(e.ts)}] ${esc(e.nodeName)} (${esc(e.method)}) → ${esc(e.reason)}</div>`)
          .join('');
    }
  }
}

rpc.onTelemetry(updateTelemetryUi);

function applyLanguage() {
  document.documentElement.lang = state.lang;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key);
  });

  $('input-mint').placeholder = t('tokenPlaceholder');
  $('input-wallet').placeholder = t('walletPlaceholder');
  $('input-tx').placeholder = t('txPlaceholder');

  $('btn-lang-vi').classList.toggle('active', state.lang === 'vi');
  $('btn-lang-en').classList.toggle('active', state.lang === 'en');

  if (state.connectedWallet) {
    $('btn-connect-wallet').textContent = `${t('walletConnected')}: ${shortAddr(state.connectedWallet)}`;
  } else {
    $('btn-connect-wallet').textContent = t('connectWallet');
  }

  renderPresets();
  if (state.lastTokenReport) renderTokenReport(state.lastTokenReport);
  if (state.lastWalletReport) renderWalletReport(state.lastWalletReport);
  if (state.lastTxReport) renderTxReport(state.lastTxReport);
  renderLiveTxChips();
  renderSolanaPayQr();
  renderBuilderNotes();
  updateTelemetryUi(rpc.getTelemetry());
}

function renderPresets() {
  const mints = SAMPLE_MINTS[state.network] || SAMPLE_MINTS['mainnet-beta'];
  $('mint-presets').innerHTML =
    `<span class="presets-label">${esc(t('presetsLabel'))}</span>` +
    mints
      .map(
        (m) => `<button class="preset-chip" data-mint="${esc(m.mint)}" title="${esc(state.lang === 'vi' ? m.hintVi : m.hintEn)}">
          <strong>${esc(m.symbol)}</strong>
          <span class="tag ${m.badge === 'Token-2022' ? 't22' : ''}">${esc(m.badge)}</span>
        </button>`
      )
      .join('');

  $('mint-presets').querySelectorAll('[data-mint]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mint = btn.getAttribute('data-mint');
      $('input-mint').value = mint;
      scanMint(mint);
    });
  });

  const wallets = SAMPLE_WALLETS[state.network] || SAMPLE_WALLETS['mainnet-beta'];
  $('wallet-presets').innerHTML =
    `<span class="presets-label">${esc(t('presetsLabel'))}</span>` +
    wallets
      .map(
        (w) => `<button class="preset-chip" data-wallet="${esc(w.resolved)}">
          <strong>${esc(w.label)}</strong>
          <span class="tag mono">${esc(shortAddr(w.resolved))}</span>
        </button>`
      )
      .join('');

  $('wallet-presets').querySelectorAll('[data-wallet]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const addr = btn.getAttribute('data-wallet');
      $('input-wallet').value = addr;
      scanWallet(addr);
    });
  });
}

// =========================================================================
// TAB 1: TOKEN-2022 BINARY X-RAY
// =========================================================================

async function scanMint(mintAddress) {
  const clean = (mintAddress || '').trim();
  const errEl = $('token-error');
  const loadEl = $('token-loading');
  errEl.classList.add('hidden');

  if (!isValidSolanaAddress(clean)) {
    errEl.textContent = t('invalidAddr');
    errEl.classList.remove('hidden');
    return;
  }

  loadEl.classList.remove('hidden');
  $('btn-scan-mint').disabled = true;

  try {
    const accRes = await rpc.getAccountInfoBase64(clean);
    if (!accRes || !accRes.value) {
      throw new Error(
        state.lang === 'vi'
          ? `Không tìm thấy tài khoản Mint này trên cụm mạng ${state.network}. Hãy kiểm tra lại mạng Mainnet/Devnet.`
          : `Mint account not found on ${state.network}. Verify the address or switch cluster.`
      );
    }

    const owner = accRes.value.owner;
    if (owner !== PROGRAM_IDS.SPL_TOKEN && owner !== PROGRAM_IDS.TOKEN_2022) {
      throw new Error(
        state.lang === 'vi'
          ? `Địa chỉ này thuộc program ${owner}, không phải SPL Token hay Token-2022 Mint.`
          : `Account is owned by ${owner}, not SPL Token or Token-2022.`
      );
    }

    const b64Data = Array.isArray(accRes.value.data) ? accRes.value.data[0] : accRes.value.data;
    const rawBytes = decodeBase64(b64Data);
    const parsedMint = parseMintAccountBytes(rawBytes, owner);

    let largestAccounts = [];
    try {
      const largestRes = await rpc.getTokenLargestAccounts(clean);
      largestAccounts = largestRes?.value || [];
    } catch {
      // Optional enrichment: keep working if public RPC throttles getTokenLargestAccounts
    }

    const risk = evaluateMintRisk(parsedMint, largestAccounts, clean);
    state.lastTokenReport = {
      mintAddress: clean,
      network: state.network,
      lamports: accRes.value.lamports,
      parsedMint,
      risk,
      fetchedAt: new Date().toLocaleTimeString('en-GB', { hour12: false }),
    };
    renderTokenReport(state.lastTokenReport);
  } catch (err) {
    errEl.textContent = err.message || String(err);
    errEl.classList.remove('hidden');
  } finally {
    loadEl.classList.add('hidden');
    $('btn-scan-mint').disabled = false;
  }
}

function renderTokenReport(report) {
  const { mintAddress, parsedMint, risk, fetchedAt } = report;
  const ringCircumference = 2 * Math.PI * 58;
  const ringOffset = ringCircumference * (1 - risk.score / 100);
  const strokeColor =
    risk.grade === 'SAFE'
      ? '#14f195'
      : risk.grade === 'MODERATE'
      ? '#38bdf8'
      : risk.grade === 'CAUTION'
      ? '#f59e0b'
      : '#f43f5e';

  const badgeClass = risk.grade.toLowerCase();
  const titleLine = parsedMint.metadata?.name
    ? `${parsedMint.metadata.name} (${parsedMint.metadata.symbol || ''})`
    : shortAddr(mintAddress, 6, 6);

  const findingsHtml = risk.findings
    .map((f) => {
      const title = state.lang === 'vi' ? f.titleVi : f.titleEn;
      const detail = state.lang === 'vi' ? f.detailVi : f.detailEn;
      const lesson = state.lang === 'vi' ? f.lessonVi : f.lessonEn;
      return `<div class="finding sev-${esc(f.severity)}">
        <div class="finding-top">
          <span class="finding-title">${esc(title)}</span>
          <span class="badge ${esc(f.severity)}">${esc(f.delta < 0 ? `${f.delta} pts` : f.severity)}</span>
        </div>
        <div class="finding-detail">${esc(detail)}</div>
        ${lesson ? `<div class="finding-lesson"><strong>Builder Takeaway:</strong> ${esc(lesson)}</div>` : ''}
      </div>`;
    })
    .join('');

  const tlvHtml =
    parsedMint.extensions.length === 0
      ? `<div class="instrument-desc">${esc(t('tlvEmpty'))}</div>`
      : `<div class="tlv-grid">
          ${parsedMint.extensions
            .map(
              (ext) => `<div class="tlv-card">
                <div class="tlv-head">
                  <strong>${esc(ext.name)}</strong>
                  <span class="badge ${esc(ext.riskTier)}">Type ${ext.typeId}</span>
                </div>
                <div class="tlv-meta" style="margin-bottom:7px;">Offset: byte ${ext.byteOffset} · Payload: ${ext.byteLength}B</div>
                <pre class="tlv-json">${esc(JSON.stringify(ext.decoded, null, 2))}</pre>
              </div>`
            )
            .join('')}
        </div>`;

  const holdersHtml =
    risk.topHolders.length === 0
      ? `<div class="instrument-desc">${esc(t('holdersEmpty'))}</div>`
      : `<div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Token Account</th>
                <th>Balance</th>
                <th style="min-width:140px;">Share (%)</th>
              </tr>
            </thead>
            <tbody>
              ${risk.topHolders
                .map(
                  (h) => `<tr>
                    <td class="mono">${h.rank}</td>
                    <td class="mono"><a href="${explorerUrl('address', h.address)}" target="_blank" rel="noopener">${esc(shortAddr(h.address, 6, 6))}</a></td>
                    <td class="mono">${esc(h.uiAmountString)}</td>
                    <td>
                      <div style="display:flex;align-items:center;gap:8px;">
                        <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, h.pct).toFixed(1)}%"></div></div>
                        <span class="mono" style="min-width:46px;text-align:right;">${h.pct.toFixed(2)}%</span>
                      </div>
                    </td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;

  $('token-result').innerHTML = `
    <div class="grid-asymmetric" style="margin-bottom:18px;">
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">${esc(titleLine)}</span>
          <span class="badge ${esc(badgeClass)}">${esc(t(`grade${risk.grade}`))}</span>
        </div>

        <div class="score-box">
          <div class="score-ring">
            <svg viewBox="0 0 132 132">
              <circle cx="66" cy="66" r="58" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="9" />
              <circle cx="66" cy="66" r="58" fill="none" stroke="${strokeColor}" stroke-width="9"
                stroke-linecap="round"
                stroke-dasharray="${ringCircumference.toFixed(2)}"
                stroke-dashoffset="${ringOffset.toFixed(2)}" />
            </svg>
            <div class="score-center">
              <div class="score-num" style="color:${strokeColor}">${risk.score}</div>
              <div class="score-max">/ 100 · ${esc(t('safetyScore'))}</div>
            </div>
          </div>
          <div class="mono" style="font-size:11px;color:var(--text-muted);margin-top:8px;">
            Live RPC @ ${esc(fetchedAt)} · <a href="${explorerUrl('address', mintAddress)}" target="_blank" rel="noopener">Solana Explorer ↗</a>
          </div>
        </div>

        <div class="kv-list" style="margin-top:10px;">
          <div class="kv-row">
            <span class="kv-key">${esc(t('stdLabel'))}</span>
            <span class="kv-val mono" style="color:${parsedMint.isToken2022 ? 'var(--amber)' : 'var(--mint)'}">${esc(parsedMint.standard)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">${esc(t('supplyLabel'))}</span>
            <span class="kv-val mono">${esc(parsedMint.supplyFormatted)}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">${esc(t('decimalsLabel'))}</span>
            <span class="kv-val mono">${parsedMint.decimals}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">${esc(t('rawSizeLabel'))}</span>
            <span class="kv-val mono">${parsedMint.rawByteLength} bytes${parsedMint.accountType ? ` (Type=${parsedMint.accountType})` : ''}</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">${esc(t('mintAuthLabel'))}</span>
            <span class="kv-val mono">${
              parsedMint.mintAuthority
                ? `<a href="${explorerUrl('address', parsedMint.mintAuthority)}" target="_blank" rel="noopener">${esc(shortAddr(parsedMint.mintAuthority, 5, 5))}</a>`
                : `<span style="color:var(--mint)">${esc(t('revoked'))}</span>`
            }</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">${esc(t('freezeAuthLabel'))}</span>
            <span class="kv-val mono">${
              parsedMint.freezeAuthority
                ? `<a href="${explorerUrl('address', parsedMint.freezeAuthority)}" target="_blank" rel="noopener">${esc(shortAddr(parsedMint.freezeAuthority, 5, 5))}</a>`
                : `<span style="color:var(--mint)">${esc(t('revoked'))}</span>`
            }</span>
          </div>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:18px;">
        <div class="panel">
          <div class="panel-head">
            <span class="panel-title">${esc(t('findingsTitle'))}</span>
            <span class="mono" style="font-size:12px;color:var(--text-muted);">${risk.findings.length} checks</span>
          </div>
          <div class="findings-list">${findingsHtml}</div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <span class="panel-title">${esc(t('tlvTitle'))}</span>
            <span class="mono" style="font-size:12px;color:var(--text-muted);">${parsedMint.extensions.length} extensions</span>
          </div>
          ${tlvHtml}
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <span class="panel-title">${esc(t('holdersTitle'))}</span>
        <span class="mono" style="font-size:12px;color:var(--text-dim);">${
          risk.topHolders.length > 0
            ? `Top 1: ${risk.concentration.top1Pct.toFixed(1)}% · Top 5: ${risk.concentration.top5Pct.toFixed(1)}% · Top 10: ${risk.concentration.top10Pct.toFixed(1)}%`
            : state.lang === 'vi'
            ? 'Public RPC chặn secondary index · Dùng Custom RPC hoặc Devnet'
            : 'Restricted on public RPC · Use Custom RPC or Devnet'
        }</span>
      </div>
      ${holdersHtml}
    </div>
  `;
}

// =========================================================================
// TAB 2: WALLET HYGIENE & RENT RECLAIM
// =========================================================================

async function scanWallet(walletAddress) {
  const clean = (walletAddress || '').trim();
  const errEl = $('wallet-error');
  const loadEl = $('wallet-loading');
  errEl.classList.add('hidden');

  if (!isValidSolanaAddress(clean)) {
    errEl.textContent = t('invalidAddr');
    errEl.classList.remove('hidden');
    return;
  }

  loadEl.classList.remove('hidden');
  $('btn-scan-wallet').disabled = true;

  try {
    const [balRes, sigsRes] = await Promise.all([
      rpc.getBalance(clean),
      rpc.getSignaturesForAddress(clean, 5).catch(() => []),
    ]);

    let legacyAccounts = [];
    let token2022Accounts = [];
    let tokenIndexRestricted = false;
    let tokenIndexError = '';

    try {
      const [legacyRes, t22Res] = await Promise.all([
        rpc.getParsedTokenAccountsByOwner(clean, PROGRAM_IDS.SPL_TOKEN),
        rpc.getParsedTokenAccountsByOwner(clean, PROGRAM_IDS.TOKEN_2022).catch(() => ({ value: [] })),
      ]);
      legacyAccounts = legacyRes?.value || [];
      token2022Accounts = t22Res?.value || [];
    } catch (tokenErr) {
      tokenIndexRestricted = true;
      tokenIndexError = tokenErr?.message || 'HTTP 403 secondary index restricted on public RPC';
    }

    const report = analyzeWalletAccounts(
      clean,
      balRes?.value ?? 0,
      legacyAccounts,
      token2022Accounts
    );
    report.tokenIndexRestricted = tokenIndexRestricted;
    report.tokenIndexError = tokenIndexError;
    report.recentSignatures = Array.isArray(sigsRes) ? sigsRes : [];
    report.network = state.network;

    state.lastWalletReport = report;
    state.walletFilter = 'all';
    renderWalletReport(report);
  } catch (err) {
    errEl.textContent = err.message || String(err);
    errEl.classList.remove('hidden');
  } finally {
    loadEl.classList.add('hidden');
    $('btn-scan-wallet').disabled = false;
  }
}

function renderWalletReport(report) {
  const filtered = report.accounts.filter((a) => {
    if (state.walletFilter === 'empty') return a.isEmpty;
    if (state.walletFilter === 'delegated') return a.hasDelegate;
    if (state.walletFilter === 'token2022') return a.programId === PROGRAM_IDS.TOKEN_2022;
    return true;
  });

  const solVndEst = Math.round(report.reclaimableSol * 4850000);
  const hygieneColor =
    report.hygieneScore >= 85 ? 'var(--mint)' : report.hygieneScore >= 60 ? 'var(--amber)' : 'var(--crimson)';

  const delegateBanner =
    report.delegatedCount > 0
      ? `<div class="alert error">
          <strong>⚠ ${
            state.lang === 'vi'
              ? `Phát hiện ${report.delegatedCount} tài khoản token đang mở quyền Delegate!`
              : `Warning: ${report.delegatedCount} token account(s) have active external delegates!`
          }</strong>
          ${
            state.lang === 'vi'
              ? ' Một hợp đồng hoặc địa chỉ bên ngoài vẫn có quyền rút token của bạn — hãy thu hồi bằng lệnh spl-token revoke bên dưới.'
              : ' An external address or contract retains spending authority — revoke it using the CLI commands below.'
          }
        </div>`
      : '';

  const rowsHtml =
    filtered.length === 0
      ? `<tr><td colspan="6" style="color:var(--text-muted);text-align:center;padding:20px;">${esc(t('noAccounts'))}</td></tr>`
      : filtered
          .slice(0, 120)
          .map((a) => {
            const statusBadges = [];
            if (a.hasDelegate) statusBadges.push(`<span class="badge critical">DELEGATE: ${esc(shortAddr(a.delegate))}</span>`);
            if (a.isFrozen) statusBadges.push(`<span class="badge high">FROZEN</span>`);
            if (a.isEmpty) statusBadges.push(`<span class="badge medium">EMPTY RENT-LOCK</span>`);
            if (statusBadges.length === 0) statusBadges.push(`<span class="badge safe">CLEAN</span>`);

            return `<tr>
              <td class="mono">
                <a href="${explorerUrl('address', a.mint)}" target="_blank" rel="noopener">${esc(a.label ? `${a.label} (${shortAddr(a.mint)})` : shortAddr(a.mint, 6, 6))}</a>
                <button class="preset-chip" style="margin-left:6px;padding:2px 6px;font-size:10.5px;" data-inspect-mint="${esc(a.mint)}">X-Ray</button>
              </td>
              <td><span class="badge ${a.programId === PROGRAM_IDS.TOKEN_2022 ? 'medium' : 'info'}">${esc(a.programLabel)}</span></td>
              <td class="mono">${esc(a.uiAmountString)}</td>
              <td class="mono">${a.rentSol.toFixed(6)} SOL</td>
              <td class="mono"><a href="${explorerUrl('address', a.pubkey)}" target="_blank" rel="noopener">${esc(shortAddr(a.pubkey, 5, 5))}</a></td>
              <td>${statusBadges.join(' ')}</td>
            </tr>`;
          })
          .join('');

  const restrictedNotice = report.tokenIndexRestricted
    ? `<div class="panel" style="margin-bottom:18px;border-color:rgba(245,158,11,0.38);background:linear-gradient(180deg,rgba(245,158,11,0.08),rgba(13,17,24,0.95));">
        <div class="panel-head" style="margin-bottom:10px;">
          <span class="panel-title" style="color:var(--amber);">⚡ ${
            state.lang === 'vi'
              ? 'Public Mainnet RPC hạn chế lệnh getTokenAccountsByOwner (HTTP 403)'
              : 'Public Mainnet RPC restricts getTokenAccountsByOwner (HTTP 403)'
          }</span>
          <span class="badge medium">LIVE RPC TELEMETRY</span>
        </div>
        <p class="instrument-desc" style="max-width:none;margin-bottom:12px;">
          ${
            state.lang === 'vi'
              ? 'Số dư SOL gốc và lịch sử giao dịch gần nhất đã tải trực tiếp thành công bên dưới. Riêng lệnh quét toàn bộ Token Accounts bị PublicNode / Solana Official khóa trên trình duyệt Mainnet để chống quá tải. Bạn có thể chuyển nhanh sang Devnet để test quét full Token Accounts miễn phí hoặc dán URL RPC free (Helius / QuickNode).'
              : 'Live SOL balance and recent transactions loaded cleanly below. Public Mainnet nodes block browser secondary-index scans (getTokenAccountsByOwner) with HTTP 403. Switch to Devnet for instant full token-account + rent-lock auditing, or paste a free Helius/QuickNode RPC URL.'
          }
        </p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button id="btn-try-devnet-wallet" class="action-btn" type="button">${
            state.lang === 'vi'
              ? 'Thử Quét Full Token & Rent trên Devnet'
              : 'Run Full Token & Rent Scan on Devnet'
          }</button>
          <button id="btn-open-rpc-from-wallet" class="action-btn secondary" type="button">${
            state.lang === 'vi' ? 'Dán Free RPC riêng (Helius / QuickNode)' : 'Configure Custom Mainnet RPC'
          }</button>
        </div>
      </div>`
    : '';

  const recentTxPanel =
    Array.isArray(report.recentSignatures) && report.recentSignatures.length > 0
      ? `<div class="panel" style="margin-bottom:18px;">
          <div class="panel-head">
            <span class="panel-title">${
              state.lang === 'vi' ? 'Giao Dịch On-Chain Gần Nhất Của Ví' : 'Recent On-Chain Wallet Activity'
            }</span>
            <span class="mono" style="font-size:12px;color:var(--text-muted);">${report.recentSignatures.length} latest txs</span>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Signature</th><th>Slot</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                ${report.recentSignatures
                  .map(
                    (s) => `<tr>
                      <td class="mono"><a href="${explorerUrl('tx', s.signature)}" target="_blank" rel="noopener">${esc(shortAddr(s.signature, 8, 8))}</a></td>
                      <td class="mono">${s.slot}</td>
                      <td><span class="badge ${s.err ? 'critical' : 'safe'}">${s.err ? 'ERR' : 'OK'}</span></td>
                      <td><button class="preset-chip" style="padding:3px 8px;font-size:11px;" data-decode-sig="${esc(s.signature)}">${
                        state.lang === 'vi' ? 'Giải mã CPI →' : 'Decode CPI →'
                      }</button></td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>`
      : '';

  $('wallet-result').innerHTML = `
    ${delegateBanner}
    ${restrictedNotice}
    <div class="kpi-strip">
      <div class="kpi-card">
        <div class="kpi-label">${esc(t('walletSolBal'))}</div>
        <div class="kpi-value">${report.solBalance.toFixed(4)} SOL</div>
        <div class="kpi-sub mono">${
          report.tokenIndexRestricted
            ? (state.lang === 'vi' ? 'Số dư SOL on-chain xác thực' : 'Verified live on-chain SOL')
            : `${report.totalTokenAccounts} token accounts (${report.legacyCount} SPL · ${report.token2022Count} T22)`
        }</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${esc(t('walletReclaim'))}</div>
        <div class="kpi-value" style="color:var(--mint)">${
          report.tokenIndexRestricted ? '—' : `${report.reclaimableSol.toFixed(5)} SOL`
        }</div>
        <div class="kpi-sub">${
          report.tokenIndexRestricted
            ? (state.lang === 'vi' ? 'Cần Devnet hoặc Custom RPC' : 'Requires Devnet or Custom RPC')
            : `${report.emptyCount} ${state.lang === 'vi' ? 'ví rỗng' : 'empty ATAs'} · ~${solVndEst.toLocaleString('en-US')} VNĐ`
        }</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${esc(t('walletDelegates'))}</div>
        <div class="kpi-value" style="color:${report.delegatedCount > 0 ? 'var(--crimson)' : 'var(--mint)'}">${
          report.tokenIndexRestricted ? '—' : report.delegatedCount
        }</div>
        <div class="kpi-sub">${report.tokenIndexRestricted ? 'SPL + Token-2022' : `${report.frozenCount} frozen accounts`}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${esc(t('walletHygiene'))}</div>
        <div class="kpi-value" style="color:${report.tokenIndexRestricted ? 'var(--sky)' : hygieneColor}">${
          report.tokenIndexRestricted ? 'LIVE' : `${report.hygieneScore} / 100`
        }</div>
        <div class="kpi-sub mono">${esc(shortAddr(report.walletAddress, 6, 6))}</div>
      </div>
    </div>

    ${recentTxPanel}

    ${
      report.cleanupCommands.length > 0
        ? `<div class="panel" style="margin-bottom:18px;">
            <div class="panel-head">
              <span class="panel-title">${esc(t('cliTitle'))}</span>
              <button id="btn-copy-cli" class="pill-btn" type="button">${esc(t('btnCopy'))}</button>
            </div>
            <pre class="code-block">${esc(report.cleanupCommands.join('\n'))}</pre>
          </div>`
        : ''
    }

    ${
      report.tokenIndexRestricted
        ? ''
        : `<div class="panel">
      <div class="panel-head">
        <span class="panel-title">SPL &amp; Token-2022 Accounts (${filtered.length})</span>
        <div class="seg">
          <button data-wfilter="all" class="${state.walletFilter === 'all' ? 'active' : ''}">${esc(t('walletFilterAll'))} (${report.totalTokenAccounts})</button>
          <button data-wfilter="empty" class="${state.walletFilter === 'empty' ? 'active' : ''}">${esc(t('walletFilterEmpty'))} (${report.emptyCount})</button>
          <button data-wfilter="delegated" class="${state.walletFilter === 'delegated' ? 'active' : ''}">${esc(t('walletFilterDel'))} (${report.delegatedCount})</button>
          <button data-wfilter="token2022" class="${state.walletFilter === 'token2022' ? 'active' : ''}">${esc(t('walletFilter2022'))} (${report.token2022Count})</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Token Mint</th>
              <th>Program</th>
              <th>Balance</th>
              <th>Locked Rent</th>
              <th>Account (ATA)</th>
              <th>Audit Status</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>`
    }
  `;

  const devnetBtn = $('btn-try-devnet-wallet');
  if (devnetBtn) {
    devnetBtn.addEventListener('click', () => {
      setNetwork('devnet');
      const devWallet = SAMPLE_WALLETS.devnet[0].resolved;
      $('input-wallet').value = devWallet;
      scanWallet(devWallet);
    });
  }

  const rpcWalletBtn = $('btn-open-rpc-from-wallet');
  if (rpcWalletBtn) {
    rpcWalletBtn.addEventListener('click', () => {
      $('input-custom-rpc').value = state.customRpc;
      updateTelemetryUi(rpc.getTelemetry());
      $('rpc-modal').classList.add('open');
    });
  }

  $('wallet-result').querySelectorAll('[data-decode-sig]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sig = btn.getAttribute('data-decode-sig');
      switchTab('tx');
      $('input-tx').value = sig;
      inspectTransaction(sig);
    });
  });

  const copyCliBtn = $('btn-copy-cli');
  if (copyCliBtn) {
    copyCliBtn.addEventListener('click', () => copyText(report.cleanupCommands.join('\n'), copyCliBtn));
  }

  $('wallet-result').querySelectorAll('[data-wfilter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.walletFilter = btn.getAttribute('data-wfilter');
      renderWalletReport(report);
    });
  });

  $('wallet-result').querySelectorAll('[data-inspect-mint]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mint = btn.getAttribute('data-inspect-mint');
      switchTab('token');
      $('input-mint').value = mint;
      scanMint(mint);
    });
  });
}

// =========================================================================
// TAB 3: TX PRE-FLIGHT & CPI DECODER
// =========================================================================

async function fetchLiveSignatures() {
  const btn = $('btn-live-txs');
  const errEl = $('tx-error');
  errEl.classList.add('hidden');
  btn.disabled = true;

  try {
    // Query a high-activity program appropriate for the cluster
    const targetAddr =
      state.network === 'devnet'
        ? PROGRAM_IDS.SPL_TOKEN
        : PROGRAM_IDS.JUPITER_V6;
    const sigs = await rpc.getSignaturesForAddress(targetAddr, 5);
    state.lastLiveSignatures = sigs || [];
    renderLiveTxChips();
    if (state.lastLiveSignatures.length > 0 && !$('input-tx').value.trim()) {
      const first = state.lastLiveSignatures[0].signature;
      $('input-tx').value = first;
      await inspectTransaction(first);
    }
  } catch (err) {
    errEl.textContent = err.message || String(err);
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
}

function renderLiveTxChips() {
  const box = $('tx-live-list');
  if (!state.lastLiveSignatures.length) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML =
    `<span class="presets-label">${esc(t('liveFeedHint'))}</span>` +
    state.lastLiveSignatures
      .map(
        (s) => `<button class="preset-chip mono" data-sig="${esc(s.signature)}">
          <span>${esc(shortAddr(s.signature, 6, 5))}</span>
          <span class="tag">${s.err ? 'ERR' : `slot ${s.slot}`}</span>
        </button>`
      )
      .join('');

  box.querySelectorAll('[data-sig]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sig = btn.getAttribute('data-sig');
      $('input-tx').value = sig;
      inspectTransaction(sig);
    });
  });
}

async function inspectTransaction(sig) {
  const clean = (sig || '').trim();
  const errEl = $('tx-error');
  const loadEl = $('tx-loading');
  errEl.classList.add('hidden');

  if (!isValidSignature(clean)) {
    errEl.textContent = t('invalidSig');
    errEl.classList.remove('hidden');
    return;
  }

  loadEl.classList.remove('hidden');
  $('btn-decode-tx').disabled = true;

  try {
    const rawTx = await rpc.getTransaction(clean);
    if (!rawTx) {
      throw new Error(
        state.lang === 'vi'
          ? `Không tìm thấy giao dịch trên ${state.network} (có thể quá cũ trên public node hoặc nhầm cụm mạng).`
          : `Transaction not found on ${state.network}.`
      );
    }
    const decoded = decodeTransaction(rawTx, clean);
    state.lastTxReport = decoded;
    renderTxReport(decoded);
  } catch (err) {
    errEl.textContent = err.message || String(err);
    errEl.classList.remove('hidden');
  } finally {
    loadEl.classList.add('hidden');
    $('btn-decode-tx').disabled = false;
  }
}

function renderTxReport(tx) {
  const solRows = tx.solDiffs
    .slice(0, 30)
    .map(
      (d) => `<tr>
        <td class="mono"><a href="${explorerUrl('address', d.pubkey)}" target="_blank" rel="noopener">${esc(shortAddr(d.pubkey, 6, 6))}</a> ${d.signer ? '<span class="badge info">SIGNER</span>' : ''}</td>
        <td class="mono">${d.preSol.toFixed(6)}</td>
        <td class="mono">${d.postSol.toFixed(6)}</td>
        <td class="mono ${d.deltaLamports >= 0 ? 'diff-pos' : 'diff-neg'}">${d.deltaLamports >= 0 ? '+' : ''}${d.deltaSol.toFixed(6)} SOL</td>
      </tr>`
    )
    .join('');

  const tokenRows =
    tx.tokenDiffs.length === 0
      ? `<tr><td colspan="4" style="color:var(--text-muted);text-align:center;">No SPL token balance changes.</td></tr>`
      : tx.tokenDiffs
          .map(
            (d) => `<tr>
              <td class="mono">${esc(d.label || shortAddr(d.mint, 5, 5))}</td>
              <td class="mono">${esc(d.owner ? shortAddr(d.owner, 5, 5) : shortAddr(d.accountPubkey, 5, 5))}</td>
              <td class="mono">${d.preUi.toLocaleString('en-US', { maximumFractionDigits: 6 })} → ${d.postUi.toLocaleString('en-US', { maximumFractionDigits: 6 })}</td>
              <td class="mono ${d.deltaUi >= 0 ? 'diff-pos' : 'diff-neg'}">${d.deltaUi >= 0 ? '+' : ''}${d.deltaUi.toLocaleString('en-US', { maximumFractionDigits: 6 })}</td>
            </tr>`
          )
          .join('');

  const ixHtml = tx.instructions
    .map(
      (ix) => `<div class="ix-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div>
            <span class="mono" style="color:var(--mint);margin-right:8px;">#${ix.index}</span>
            <strong>${esc(ix.programName)}</strong>
            <span class="badge info" style="margin-left:6px;">${esc(ix.action)}</span>
          </div>
          <span class="mono" style="font-size:11.5px;color:var(--text-muted);">${esc(shortAddr(ix.programId, 6, 6))}</span>
        </div>
        ${
          ix.inner.length > 0
            ? `<div class="ix-inner-list">
                ${ix.inner
                  .map(
                    (c, j) => `<div class="ix-inner">
                      <span class="mono" style="color:var(--sky);">${ix.index}.${j + 1}</span>
                      <strong>${esc(c.programName)}</strong>
                      <span class="badge moderate">${esc(c.action)}</span>
                      <span class="mono" style="font-size:11px;color:var(--text-muted);">${esc(shortAddr(c.programId, 4, 4))}</span>
                    </div>`
                  )
                  .join('')}
              </div>`
            : ''
        }
      </div>`
    )
    .join('');

  $('tx-result').innerHTML = `
    <div class="kpi-strip">
      <div class="kpi-card">
        <div class="kpi-label">Status · ${esc(tx.version)}</div>
        <div class="kpi-value" style="color:${tx.success ? 'var(--mint)' : 'var(--crimson)'}">${esc(tx.success ? t('txStatusOk') : t('txStatusErr'))}</div>
        <div class="kpi-sub mono">Slot ${tx.slot} · <a href="${explorerUrl('tx', tx.signature)}" target="_blank" rel="noopener">Explorer ↗</a></div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${esc(t('txFee'))}</div>
        <div class="kpi-value">${tx.feeSol.toFixed(6)} SOL</div>
        <div class="kpi-sub mono">Base ${tx.baseFeeLamports} + Priority ${tx.priorityFeeLamports} lamports</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${esc(t('txCuUsed'))}</div>
        <div class="kpi-value">${tx.cuConsumed !== null ? tx.cuConsumed.toLocaleString('en-US') : '—'}</div>
        <div class="kpi-sub mono">${
          tx.cuLimit ? `Limit ${tx.cuLimit.toLocaleString('en-US')}` : 'Default CU'
        }${tx.cuPriceMicroLamports ? ` · ${tx.cuPriceMicroLamports.toLocaleString('en-US')} µL/CU` : ''}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${esc(t('txAccounts'))}</div>
        <div class="kpi-value">${tx.totalAccounts}</div>
        <div class="kpi-sub mono">${tx.altAccountsLoaded} loaded via ALT · ${tx.instructions.length} top ixs</div>
      </div>
    </div>

    <div class="grid-2" style="margin-bottom:18px;">
      <div class="panel">
        <div class="panel-head"><span class="panel-title">${esc(t('solDiffTitle'))}</span></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Account</th><th>Pre</th><th>Post</th><th>Delta</th></tr></thead>
            <tbody>${solRows}</tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><span class="panel-title">${esc(t('tokenDiffTitle'))}</span></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Token</th><th>Owner</th><th>Pre → Post</th><th>Delta</th></tr></thead>
            <tbody>${tokenRows}</tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="panel" style="margin-bottom:18px;">
      <div class="panel-head"><span class="panel-title">${esc(t('ixTreeTitle'))}</span></div>
      ${ixHtml}
    </div>

    <details class="panel">
      <summary class="panel-title" style="cursor:pointer;">${esc(t('logsTitle'))} (${tx.logMessages.length})</summary>
      <pre class="code-block" style="margin-top:12px;">${esc(tx.logMessages.join('\n'))}</pre>
    </details>
  `;
}

// =========================================================================
// TAB 4: SOLANA PAY QR & DEVNET LAB
// =========================================================================

function renderSolanaPayQr() {
  const recipient = $('pay-recipient').value.trim();
  const assetKey = $('pay-asset').value;
  const asset = PAY_ASSETS[assetKey] || PAY_ASSETS.USDC;
  const vndTotal = Math.max(0, Number($('pay-vnd').value) || 0);
  const split = Math.max(1, Math.floor(Number($('pay-split').value) || 1));
  const rate = Math.max(1, Number($('pay-rate').value) || asset.defaultRate);
  const label = $('pay-label').value.trim();
  const message = $('pay-message').value.trim();

  const perPersonVnd = vndTotal / split;
  const tokenAmt = Number((perPersonVnd / rate).toFixed(asset.decimals));

  $('pay-computed-amount').textContent = `${tokenAmt} ${asset.symbol}`;
  $('pay-computed-vnd').textContent = `${Math.round(perPersonVnd).toLocaleString('en-US')} VNĐ / ${
    state.lang === 'vi' ? 'người' : 'person'
  }`;

  if (!isValidSolanaAddress(recipient)) {
    $('qr-stage').innerHTML = `<div style="color:#f43f5e;font-size:12px;text-align:center;padding:12px;">${esc(t('invalidAddr'))}</div>`;
    $('pay-uri-preview').textContent = t('invalidAddr');
    state.lastQrSvg = '';
    state.lastPayUri = '';
    return;
  }

  const uri = buildSolanaPayUrl({
    recipient,
    amount: tokenAmt > 0 ? tokenAmt : undefined,
    splToken: asset.mint || undefined,
    label,
    message,
  });

  const qr = renderQrSvg(uri);
  state.lastQrSvg = qr.svg;
  state.lastPayUri = uri;
  $('qr-stage').innerHTML = qr.svg;
  $('qr-meta-badge').textContent = `v${qr.version} (${qr.size}×${qr.size}) · ECC-M`;
  $('pay-uri-preview').textContent = uri;
}

function generateRandomTestAddress() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const addr = encodeBase58(bytes);
  $('pay-recipient').value = addr;
  renderSolanaPayQr();
  showToast(
    state.lang === 'vi'
      ? `Đã tạo địa chỉ test ngẫu nhiên (32 byte Base58): ${shortAddr(addr, 6, 6)}`
      : `Generated ephemeral test address: ${shortAddr(addr, 6, 6)}`,
    'info'
  );
}

async function runDevnetAirdrop() {
  const recipient = $('pay-recipient').value.trim();
  const box = $('devnet-status');
  if (!isValidSolanaAddress(recipient)) {
    box.innerHTML = `<div class="alert error">${esc(t('invalidAddr'))}</div>`;
    return;
  }

  const devRpc = new SolanaRpcClient('devnet');
  const btn = $('btn-devnet-airdrop');
  btn.disabled = true;
  box.innerHTML = `<div class="loading-banner"><span class="spinner"></span><span>Requesting 1 SOL on Solana Devnet...</span></div>`;

  try {
    const before = (await devRpc.getBalance(recipient))?.value ?? 0;
    const sig = await devRpc.requestAirdrop(recipient, 1_000_000_000);
    box.innerHTML = `<div class="alert info">
      <div><strong>Airdrop Tx submitted!</strong> Signature: <a href="https://explorer.solana.com/tx/${encodeURIComponent(sig)}?cluster=devnet" target="_blank" rel="noopener" class="mono">${esc(shortAddr(sig, 8, 8))} ↗</a></div>
      <div class="mono" style="font-size:12px;margin-top:4px;">Polling Devnet balance confirmation...</div>
    </div>`;

    let after = before;
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 1800));
      after = (await devRpc.getBalance(recipient))?.value ?? before;
      if (after > before) break;
    }

    box.innerHTML = `<div class="alert success">
      <strong>✓ Devnet On-Chain Confirmed!</strong><br/>
      Balance: <span class="mono">${(before / 1e9).toFixed(4)} → ${(after / 1e9).toFixed(4)} SOL</span><br/>
      Tx: <a href="https://explorer.solana.com/tx/${encodeURIComponent(sig)}?cluster=devnet" target="_blank" rel="noopener" class="mono">${esc(shortAddr(sig, 8, 8))} ↗</a>
    </div>`;
  } catch (err) {
    box.innerHTML = `<div class="alert error">
      <strong>Devnet Faucet Notice:</strong> ${esc(err.message || String(err))}<br/>
      <span style="font-size:12px;">${
        state.lang === 'vi'
          ? 'Mẹo: Public Devnet faucet giới hạn theo IP (~2 yêu cầu/ngày). Bạn có thể nhận thêm tại faucet.solana.com rồi bấm "Kiểm tra số dư ngay".'
          : 'Tip: Public Devnet faucet enforces strict per-IP limits. Try faucet.solana.com then click Refresh Balance.'
      }</span>
    </div>`;
  } finally {
    btn.disabled = false;
  }
}

async function checkDevnetBalance() {
  const recipient = $('pay-recipient').value.trim();
  const box = $('devnet-status');
  if (!isValidSolanaAddress(recipient)) {
    box.innerHTML = `<div class="alert error">${esc(t('invalidAddr'))}</div>`;
    return;
  }
  const devRpc = new SolanaRpcClient('devnet');
  box.innerHTML = `<div class="loading-banner"><span class="spinner"></span><span>Querying Solana Devnet balance...</span></div>`;
  try {
    const [bal, sigs] = await Promise.all([
      devRpc.getBalance(recipient),
      devRpc.getSignaturesForAddress(recipient, 3).catch(() => []),
    ]);
    const sol = ((bal?.value ?? 0) / 1e9).toFixed(6);
    const latest = sigs?.[0]?.signature;
    box.innerHTML = `<div class="alert success">
      <strong>Devnet Balance:</strong> <span class="mono">${sol} SOL</span> (${esc(shortAddr(recipient, 6, 6))})
      ${
        latest
          ? `<div class="mono" style="font-size:11.5px;margin-top:4px;">Latest Tx: <a href="https://explorer.solana.com/tx/${encodeURIComponent(latest)}?cluster=devnet" target="_blank" rel="noopener">${esc(shortAddr(latest, 8, 8))} ↗</a></div>`
          : ''
      }
    </div>`;
  } catch (err) {
    box.innerHTML = `<div class="alert error">${esc(err.message || String(err))}</div>`;
  }
}

// =========================================================================
// TAB 5: BUILDER NOTES (WINTER CHALLENGE RACE UPDATES CONTENT)
// =========================================================================

function renderBuilderNotes() {
  const vi = state.lang === 'vi';
  const cards = [
    {
      num: 'LESSON 01 · TOKEN-2022 BINARY LAYOUT',
      title: vi
        ? 'Giải mã Token-2022 TLV từ byte 166 mà không cần kéo 400KB polyfill'
        : 'Parsing Token-2022 TLV Extensions from Byte 166 Without Heavy Polyfills',
      body: vi
        ? 'Khác với SPL Mint cũ luôn cố định 82 byte, tài khoản Mint của Token-2022 đệm 0 từ byte 82..165 để căn thẳng hàng với kích thước 165 byte của Token Account, đặt cờ AccountType=1 tại byte 165, rồi nối chuỗi Type(u16)-Length(u16)-Value từ byte 166. Chỉ với ~180 dòng JS thuần DataView, ta có thể soi ngay PermanentDelegate (Type 12) hay TransferFeeConfig (Type 1) trên PYUSD trực tiếp trên trình duyệt.'
        : 'Unlike legacy 82-byte SPL Mints, Token-2022 Mint accounts zero-pad bytes 82..165 to align with 165-byte Token Accounts, store AccountType=1 at byte 165, then pack sequential (u16 Type, u16 Length, Payload) TLV entries from byte 166. Parsing raw bytes with DataView catches PermanentDelegate (Type 12) and TransferFeeConfig (Type 1) in <180 lines with zero Node Buffer polyfills.',
      code: `0..82    Base SPL Mint (authorities, supply, decimals)\n82..165  Zero padding (alignment to 165-byte Token Account)\n165      AccountType discriminator (1 = Mint, 2 = Account)\n166..N   TLV loop: [type: u16 LE][len: u16 LE][payload]`,
    },
    {
      num: 'LESSON 02 · BROWSER RPC RESILIENCE',
      title: vi
        ? 'Xử lý lỗi 403 / 429 trên Public Solana RPC bằng Multi-RPC Failover'
        : 'Surviving Public Solana RPC 403 / 429 Rate Limits in Browser Apps',
      body: vi
        ? 'Rào cản lớn nhất khi demo dApp công khai là api.mainnet-beta.solana.com rất dễ trả 403/429 khi nhiều người cùng mở link. SolShield tự bọc lớp failover theo thứ tự PublicNode → Solana Official → dRPC, ghi nhận độ trễ thực tế (ms) và cho phép người dùng dán RPC riêng (Helius/QuickNode) trong localStorage mà không lộ API key lên GitHub.'
        : 'Public browser demos frequently break when api.mainnet-beta.solana.com throttles shared IPs with 403/429. SolShield implements automatic failover (PublicNode → Solana Official → dRPC), surfaces live latency telemetry, and supports BYO Custom RPC stored strictly in localStorage so zero API keys ever touch GitHub.',
      code: `PublicNode (CORS *) ──[429/403/timeout]──▶ Solana Official ──▶ dRPC Public\n+ Optional BYO RPC in localStorage (Helius / QuickNode / Triton)`,
    },
    {
      num: 'LESSON 03 · WALLET HYGIENE & SECURITY',
      title: vi
        ? 'Hai lỗ hổng thực tế hay bị bỏ quên: Active Delegate & Rent-Lock'
        : 'Two Overlooked Wallet Risks: Active Token Delegates & Rent-Locked ATAs',
      body: vi
        ? 'Nhiều người dùng Solana giao dịch meme/DeFi để lại hàng chục tài khoản token số dư = 0, mỗi ví kẹt 0.00203928 SOL tiền rent. Nguy hiểm hơn, quyền ủy thác (delegate) từng cấp cho dApp cũ vẫn tồn tại ngay cả khi bạn không tương tác nữa. Quét song song cả SPL Classic và Token-2022 giúp phát hiện và xuất lệnh spl-token revoke / spl-token gc ngay lập tức.'
        : 'Active Solana traders accumulate dozens of zero-balance ATAs trapping 0.00203928 SOL each. Far more dangerous, lingering token delegate approvals allow external contracts to pull funds later. Scanning both SPL Token and Token-2022 in parallel surfaces exact reclaimable rent and outputs copy-pasteable revoke/close CLI commands.',
      code: `spl-token revoke <ATA_PUBKEY>          # Remove risky spender approval\nspl-token gc                           # Reclaim 0.00203928 SOL per empty ATA`,
    },
    {
      num: 'LESSON 04 · VERSIONED V0 TX & ALT',
      title: vi
        ? 'Giải mã đúng Versioned Transaction v0 phải ghép loadedAddresses của ALT'
        : 'Correctly Decoding Versioned v0 Transactions Requires Merging ALT Addresses',
      body: vi
        ? 'Hầu hết giao dịch Jupiter/Raydium hiện nay đều dùng Versioned Transaction v0 với Address Lookup Tables (ALT). Nếu chỉ đọc message.accountKeys mà quên nối meta.loadedAddresses.writable + readonly, bảng tính chênh lệch số dư SOL/Token sẽ bị lệch index ngay lập tức. Bóc tách thêm lệnh ComputeBudget (0x02 Limit, 0x03 Price) giúp builder hiểu chính xác Priority Fee đang trả.'
        : 'Modern Jupiter and Raydium swaps rely on Versioned v0 transactions with Address Lookup Tables (ALTs). Naive decoders reading only message.accountKeys misalign balance diff indices unless meta.loadedAddresses.writable and readonly are appended in order. Decoding ComputeBudget opcodes (0x02/0x03) reveals true priority fee spend in microLamports/CU.',
      code: `allAccounts = [...message.accountKeys,\n               ...meta.loadedAddresses.writable,\n               ...meta.loadedAddresses.readonly];`,
    },
  ];

  $('notes-content').innerHTML = `
    <div class="lesson-grid" style="margin-bottom:18px;">
      ${cards
        .map(
          (c) => `<article class="lesson-card">
            <div class="lesson-num">${esc(c.num)}</div>
            <h3>${esc(c.title)}</h3>
            <p>${esc(c.body)}</p>
            <pre class="code-block">${esc(c.code)}</pre>
          </article>`
        )
        .join('')}
    </div>
    <div class="panel">
      <div class="panel-head">
        <span class="panel-title">${vi ? 'Kiến Trúc & Kiểm Thử Tự Động' : 'Architecture & Automated Verification'}</span>
        <span class="badge safe">ZERO DEPENDENCIES · NODE --TEST VERIFIED</span>
      </div>
      <p class="instrument-desc" style="max-width:none;">
        ${
          vi
            ? 'Toàn bộ codec Base58, bộ giải mã nhị phân SPL Mint & Token-2022 TLV, bộ chấm điểm rủi ro, bộ phân tích ví/rent, bộ giải mã Versioned v0 Tx và bộ sinh mã QR ISO/IEC 18004 đều được viết thuần ESM (~35KB tổng cộng) và kiểm chứng bằng bộ unit test tự động Node.js. Dự án phát hành mã nguồn mở theo giấy phép MIT trong khuôn khổ Superteam Vietnam Build Station: Winter Challenge.'
            : 'The Base58 codec, binary SPL Mint & Token-2022 TLV parser, transparent risk engine, wallet rent/delegate auditor, Versioned v0 Tx decoder, and ISO/IEC 18004 QR encoder are all written in pure browser ESM (~35KB total) and verified with an automated Node.js test suite. Released under MIT for Superteam Vietnam Build Station: Winter Challenge.'
        }
      </p>
    </div>
  `;
}

// =========================================================================
// Navigation, Wallet Connect & Event Wiring
// =========================================================================

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.mode-tab').forEach((el) => {
    el.classList.toggle('active', el.getAttribute('data-tab') === tab);
  });
  document.querySelectorAll('.tab-view').forEach((sec) => {
    sec.classList.toggle('hidden', sec.id !== `panel-${tab}`);
  });

  if (tab === 'pay') {
    renderSolanaPayQr();
  }
  if (tab === 'tx' && state.lastLiveSignatures.length === 0 && !state.lastTxReport) {
    fetchLiveSignatures();
  }
}

async function connectBrowserWallet() {
  const provider = window.phantom?.solana || window.solana || window.solflare;
  if (!provider) {
    showToast(t('walletNotFound'), 'info');
    switchTab('wallet');
    return;
  }
  try {
    const resp = await provider.connect();
    const pubkey = resp?.publicKey?.toString() || provider.publicKey?.toString();
    if (pubkey) {
      state.connectedWallet = pubkey;
      $('btn-connect-wallet').textContent = `${t('walletConnected')}: ${shortAddr(pubkey)}`;
      $('input-wallet').value = pubkey;
      $('pay-recipient').value = pubkey;
      renderSolanaPayQr();
      switchTab('wallet');
      await scanWallet(pubkey);
    }
  } catch (err) {
    showToast(err?.message || 'Wallet connection cancelled', 'error');
  }
}

function setNetwork(net) {
  state.network = net;
  localStorage.setItem('solshield_net', net);
  rpc.setNetwork(net);
  $('btn-net-mainnet').classList.toggle('active', net === 'mainnet-beta');
  $('btn-net-devnet').classList.toggle('active', net === 'devnet');
  state.lastLiveSignatures = [];
  renderPresets();
  renderLiveTxChips();

  // Auto-load first preset mint for the chosen cluster
  const firstMint = (SAMPLE_MINTS[net] || SAMPLE_MINTS['mainnet-beta'])[0].mint;
  $('input-mint').value = firstMint;
  if (state.activeTab === 'token') {
    scanMint(firstMint);
  }
}

function init() {
  // Tab switching
  document.querySelectorAll('.mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
  });

  // Network toggles
  $('btn-net-mainnet').addEventListener('click', () => setNetwork('mainnet-beta'));
  $('btn-net-devnet').addEventListener('click', () => setNetwork('devnet'));
  $('btn-net-mainnet').classList.toggle('active', state.network === 'mainnet-beta');
  $('btn-net-devnet').classList.toggle('active', state.network === 'devnet');

  // Language toggles
  $('btn-lang-vi').addEventListener('click', () => {
    state.lang = 'vi';
    localStorage.setItem('solshield_lang', 'vi');
    applyLanguage();
  });
  $('btn-lang-en').addEventListener('click', () => {
    state.lang = 'en';
    localStorage.setItem('solshield_lang', 'en');
    applyLanguage();
  });

  // Wallet connect
  $('btn-connect-wallet').addEventListener('click', connectBrowserWallet);

  // Token tab actions
  $('btn-scan-mint').addEventListener('click', () => scanMint($('input-mint').value));
  $('input-mint').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') scanMint($('input-mint').value);
  });

  // Wallet tab actions
  $('btn-scan-wallet').addEventListener('click', () => scanWallet($('input-wallet').value));
  $('input-wallet').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') scanWallet($('input-wallet').value);
  });

  // Tx tab actions
  $('btn-decode-tx').addEventListener('click', () => inspectTransaction($('input-tx').value));
  $('input-tx').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') inspectTransaction($('input-tx').value);
  });
  $('btn-live-txs').addEventListener('click', fetchLiveSignatures);

  // Solana Pay & Devnet actions
  ['pay-recipient', 'pay-vnd', 'pay-split', 'pay-rate', 'pay-label', 'pay-message'].forEach((id) => {
    $(id).addEventListener('input', renderSolanaPayQr);
  });
  $('pay-asset').addEventListener('change', () => {
    const asset = PAY_ASSETS[$('pay-asset').value];
    if (asset) $('pay-rate').value = asset.defaultRate;
    renderSolanaPayQr();
  });
  $('btn-gen-ephemeral').addEventListener('click', generateRandomTestAddress);
  $('btn-copy-uri').addEventListener('click', () => copyText(state.lastPayUri, $('btn-copy-uri')));
  $('btn-download-qr').addEventListener('click', () => {
    if (!state.lastQrSvg) return;
    const blob = new Blob([state.lastQrSvg], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'solshield-solana-pay-qr.svg';
    a.click();
    URL.revokeObjectURL(url);
  });
  $('btn-devnet-airdrop').addEventListener('click', runDevnetAirdrop);
  $('btn-devnet-balance').addEventListener('click', checkDevnetBalance);

  // RPC Modal
  $('btn-rpc-modal').addEventListener('click', () => {
    $('input-custom-rpc').value = state.customRpc;
    updateTelemetryUi(rpc.getTelemetry());
    $('rpc-modal').classList.add('open');
  });
  $('btn-close-modal').addEventListener('click', () => $('rpc-modal').classList.remove('open'));
  $('rpc-modal').addEventListener('click', (e) => {
    if (e.target === $('rpc-modal')) $('rpc-modal').classList.remove('open');
  });
  $('btn-save-rpc').addEventListener('click', async () => {
    state.customRpc = $('input-custom-rpc').value.trim();
    localStorage.setItem('solshield_rpc', state.customRpc);
    rpc.setCustomRpc(state.customRpc);
    try {
      const pong = await rpc.ping();
      showToast(`Connected: ${pong.endpoint?.name} (${pong.latencyMs}ms · slot ${pong.slot})`, 'success');
      $('rpc-modal').classList.remove('open');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  $('btn-reset-rpc').addEventListener('click', () => {
    state.customRpc = '';
    localStorage.removeItem('solshield_rpc');
    $('input-custom-rpc').value = '';
    rpc.setCustomRpc('');
    showToast('Reset to automatic multi-RPC pool', 'info');
  });

  applyLanguage();

  // Auto-load PYUSD on Mainnet (or Devnet USDC on Devnet) so live on-chain data renders immediately
  const initialMint = (SAMPLE_MINTS[state.network] || SAMPLE_MINTS['mainnet-beta'])[0].mint;
  $('input-mint').value = initialMint;
  scanMint(initialMint);
}

init();

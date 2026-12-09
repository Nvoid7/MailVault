/* ==========================================================================
   KONFIGURASI SISTEM MAILVAULT
   - Firebase (DB) : Hanya untuk Login, Register & Update Profil Akun
   - Telegram Bot  : Menangani seluruh Request, Setoran, Withdraw & Live Chat
   ========================================================================== */
const DB = "https://sender-d717d-default-rtdb.asia-southeast1.firebasedatabase.app";
const BOT_MAIN = "9165631176:AAEyGIXozAWKoVrMrnDv2ZjuK4OCm73nww8";
const BOT_CHAT = "9178421751:AAHKeN6qE5XhkEF16RUEMmdMOo4T9aBIiA4";
const ADMIN_CHAT_ID = 8884170164;
const RATE = 1500;
const MIN_WD = 20000;
const SESS_KEY = "mailvault_uid_v3";

/* ==========================================================================
   STATE GLOBAL & PENYIMPANAN LOKAL PER USER
   ========================================================================== */
let currentUser = null;
let selectedChannel = "market1";
let activeTab = "home";
let lastSeenChatCount = 0;

let marketConfig = {
  storeOpen: true,
  market1: true,
  market2: true
};

let userRequests = {};
let emailLists = {};
let userReports = {};
let userWithdraws = {};
let userChats = {};
let botOffsets = { main: 0, chat: 0 };

let syncInterval = null;
let isPollingMain = false;
let isPollingChat = false;

function getSafeDbUrl() {
  const raw = String(DB || "").trim();
  if (!raw) return "";
  let normalized = raw.replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(normalized)) {
    normalized = "https://" + normalized;
  }
  return normalized;
}

function getLocalStoreKey(uid) {
  return `mailvault_bot_state_${uid}`;
}

function loadLocalBotState(uid) {
  try {
    const raw = localStorage.getItem(getLocalStoreKey(uid));
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed.marketConfig) marketConfig = parsed.marketConfig;
    if (parsed.userRequests) userRequests = parsed.userRequests;
    if (parsed.emailLists) emailLists = parsed.emailLists;
    if (parsed.userReports) userReports = parsed.userReports;
    if (parsed.userWithdraws) userWithdraws = parsed.userWithdraws;
    if (parsed.userChats) userChats = parsed.userChats;
    if (parsed.botOffsets) botOffsets = parsed.botOffsets;
    if (parsed.wallet && currentUser) {
      currentUser.balance = Number(parsed.wallet.balance) || 0;
      currentUser.totalEarnings = Number(parsed.wallet.totalEarnings) || 0;
      currentUser.approvedItems = Number(parsed.wallet.approvedItems) || 0;
      if (parsed.wallet.bank) currentUser.bank = parsed.wallet.bank;
    }
  } catch (e) {
    // Ignore parse error
  }
}

function saveLocalBotState() {
  if (!currentUser) return;
  try {
    const payload = {
      marketConfig,
      userRequests,
      emailLists,
      userReports,
      userWithdraws,
      userChats,
      botOffsets,
      wallet: {
        balance: Number(currentUser.balance) || 0,
        totalEarnings: Number(currentUser.totalEarnings) || 0,
        approvedItems: Number(currentUser.approvedItems) || 0,
        bank: currentUser.bank || null
      }
    };
    localStorage.setItem(getLocalStoreKey(currentUser.uid), JSON.stringify(payload));
  } catch (e) {
    // Ignore storage quota error
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const savedUid = localStorage.getItem(SESS_KEY);
  if (savedUid) {
    bootSession(savedUid);
  } else {
    showAuthView();
  }
});

/* ==========================================================================
   HELPER UTILITIES & FIREBASE AUTH-ONLY REST API
   ========================================================================== */
function formatRupiah(num) {
  const val = Number(num) || 0;
  return "Rp " + val.toLocaleString("id-ID");
}

function formatDate(ts) {
  if (!ts) return "-";
  const d = new Date(ts);
  return d.toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function showToast(msg, type = "info") {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.className = "toast";
  if (type === "error") el.classList.add("toast-error");
  if (type === "success") el.classList.add("toast-success");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => {
    el.classList.add("hidden");
  }, 3200);
}

function togglePasswordVisibility(inputId, btn) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const isHidden = input.type === "password";
  input.type = isHidden ? "text" : "password";
  btn.style.color = isHidden ? "#60A5FA" : "#64748B";
}

function copyText(text, label = "Berhasil disalin") {
  if (!text) return;
  navigator.clipboard.writeText(text).then(() => {
    showToast(label, "success");
  }).catch(() => {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    showToast(label, "success");
  });
}

function normalizeIdentity(raw) {
  const trimmed = String(raw || "").trim();
  if (trimmed.includes("@")) {
    return { type: "email", value: trimmed.toLowerCase() };
  }
  const digits = trimmed.replace(/\D/g, "");
  return { type: "phone", value: digits };
}

function generateShortId(prefix) {
  const rand = Math.floor(100000 + Math.random() * 900000);
  return `${prefix}-${rand}`;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Firebase hanya dipanggil untuk operasi akun (users)
async function fbAuthRequest(path, options = {}) {
  const baseUrl = getSafeDbUrl();
  if (!baseUrl) throw new Error("DB_NOT_SET");

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 9000);

  try {
    const res = await fetch(`${baseUrl}/${path}.json`, {
      ...options,
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    if (!res.ok) throw new Error(`HTTP_${res.status}`);
    return await res.json();
  } catch (err) {
    clearTimeout(timeoutId);
    throw err;
  }
}

const fbGetUser = (path) => fbAuthRequest(path, { method: "GET" });

const fbSaveUser = (path, data) =>
  fbAuthRequest(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });

// Pengiriman langsung ke Telegram Bot (Mengembalikan true/false status terkirim)
async function sendTelegram(botToken, chatId, text, replyToMessageId = null) {
  if (!botToken || !chatId) return false;
  const payload = {
    chat_id: chatId,
    text: text,
    parse_mode: "HTML"
  };
  if (replyToMessageId) {
    payload.reply_to_message_id = replyToMessageId;
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const json = await res.json();
    return Boolean(json && json.ok);
  } catch (err) {
    return false;
  }
}

/* ==========================================================================
   SISTEM AUTENTIKASI (FIREBASE HANYA UNTUK LOGIN / REGISTER)
   ========================================================================== */
function switchAuthTab(mode) {
  const loginForm = document.getElementById("form-login");
  const regForm = document.getElementById("form-register");
  const btnLogin = document.getElementById("tab-btn-login");
  const btnReg = document.getElementById("tab-btn-register");

  if (mode === "login") {
    loginForm.classList.remove("hidden");
    regForm.classList.add("hidden");
    btnLogin.classList.add("active");
    btnReg.classList.remove("active");
  } else {
    loginForm.classList.add("hidden");
    regForm.classList.remove("hidden");
    btnLogin.classList.remove("active");
    btnReg.classList.add("active");
  }
}

async function handleRegister(e) {
  e.preventDefault();
  if (!navigator.onLine) {
    showToast("Perangkat sedang offline. Periksa jaringan internet Anda.", "error");
    return;
  }

  const name = document.getElementById("reg-name").value.trim();
  const rawId = document.getElementById("reg-identity").value.trim();
  const password = document.getElementById("reg-password").value;

  if (!name || !rawId || password.length < 6) {
    showToast("Lengkapi data & password minimal 6 karakter", "error");
    return;
  }

  const norm = normalizeIdentity(rawId);
  if (!norm.value || (norm.type === "phone" && norm.value.length < 8)) {
    showToast("Format Nomor HP atau Email tidak valid", "error");
    return;
  }

  const btn = document.getElementById("btn-register-submit");
  btn.disabled = true;
  btn.textContent = "Membuat Akun...";

  try {
    const users = (await fbGetUser("users")) || {};
    const exists = Object.values(users).some((u) => {
      if (!u) return false;
      if (norm.type === "email" && u.email === norm.value) return true;
      if (norm.type === "phone" && u.phone === norm.value) return true;
      return false;
    });

    if (exists) {
      showToast("Email atau Nomor HP sudah terdaftar!", "error");
      return;
    }

    const uid = `USR-${Date.now()}`;
    const newUser = {
      uid,
      name,
      email: norm.type === "email" ? norm.value : "",
      phone: norm.type === "phone" ? norm.value : "",
      password,
      createdAt: Date.now()
    };

    await fbSaveUser(`users/${uid}`, newUser);
    localStorage.setItem(SESS_KEY, uid);

    // Notifikasi pendaftaran user baru ke Bot Utama
    await sendTelegram(
      BOT_MAIN,
      ADMIN_CHAT_ID,
      `👤 <b>USER BARU TERDAFTAR</b>\nNama: ${escapeHtml(name)}\nID: <code>${uid}</code>\nKontak: <code>${escapeHtml(norm.value)}</code>`
    );

    showToast("Akun berhasil dibuat!", "success");
    await bootSession(uid);
  } catch (err) {
    showToast(`Gagal mendaftar (${err.message}). Coba lagi.`, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Buat Akun Baru";
  }
}

async function handleLogin(e) {
  e.preventDefault();
  if (!navigator.onLine) {
    showToast("Perangkat sedang offline. Periksa jaringan internet Anda.", "error");
    return;
  }

  const rawId = document.getElementById("login-identity").value.trim();
  const password = document.getElementById("login-password").value;
  const norm = normalizeIdentity(rawId);

  if (!norm.value) {
    showToast("Masukkan Nomor HP atau Email yang valid", "error");
    return;
  }

  const btn = document.getElementById("btn-login-submit");
  btn.disabled = true;
  btn.textContent = "Memverifikasi...";

  try {
    const users = (await fbGetUser("users")) || {};
    const matched = Object.values(users).find((u) => {
      if (!u) return false;
      const idMatch =
        (norm.type === "email" && u.email === norm.value) ||
        (norm.type === "phone" && u.phone === norm.value);
      return idMatch && u.password === password;
    });

    if (!matched) {
      showToast("Nomor HP / Email atau password salah!", "error");
      return;
    }

    localStorage.setItem(SESS_KEY, matched.uid);
    showToast(`Selamat datang kembali, ${matched.name}!`, "success");
    await bootSession(matched.uid);
  } catch (err) {
    showToast(`Gagal login (${err.message}). Periksa koneksi Anda.`, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Masuk ke Akun";
  }
}

function showAuthView() {
  if (syncInterval) clearInterval(syncInterval);
  document.getElementById("auth-view").classList.remove("hidden");
  document.getElementById("main-app").classList.add("hidden");
}

function logoutUser() {
  localStorage.removeItem(SESS_KEY);
  currentUser = null;
  lastSeenChatCount = 0;
  showAuthView();
  showToast("Anda telah keluar dari akun");
}

/* ==========================================================================
   SESSION BOOTSTRAP & BOT REAL-TIME LOOP
   ========================================================================== */
async function bootSession(uid) {
  try {
    const userData = await fbGetUser(`users/${uid}`);
    if (!userData) {
      localStorage.removeItem(SESS_KEY);
      showAuthView();
      return;
    }

    currentUser = {
      balance: 0,
      totalEarnings: 0,
      approvedItems: 0,
      ...userData
    };

    // Muat state transaksi & saldo dari local storage user
    loadLocalBotState(uid);

    document.getElementById("auth-view").classList.add("hidden");
    document.getElementById("main-app").classList.remove("hidden");

    populateProfileForm();
    populateBankForm();
    refreshAllUI(true);

    if (syncInterval) clearInterval(syncInterval);
    syncInterval = setInterval(() => {
      pollTelegramMain();
      pollTelegramChat();
    }, 3500);
  } catch (err) {
    showToast("Gagal memuat sesi login. Silakan masuk ulang.", "error");
    showAuthView();
  }
}

function refreshAllUI(isInitial = false) {
  const chatCount = Object.keys(userChats).length;
  if (isInitial || activeTab === "chat") {
    lastSeenChatCount = chatCount;
    document.getElementById("chat-unread-dot").classList.add("hidden");
  } else if (chatCount > lastSeenChatCount) {
    document.getElementById("chat-unread-dot").classList.remove("hidden");
  }

  renderTopbar();
  renderHome();
  renderSell();
  renderWithdraw();
  renderChat();
}

/* ==========================================================================
   NAVIGATION TABS
   ========================================================================== */
function switchTab(tabName) {
  activeTab = tabName;
  document.querySelectorAll(".tab-view").forEach((el) => el.classList.add("hidden"));
  document.querySelectorAll(".nav-item").forEach((el) => el.classList.remove("active"));

  const targetView = document.getElementById(`view-${tabName}`);
  const targetNav = document.querySelector(`.nav-item[data-tab="${tabName}"]`);
  if (targetView) targetView.classList.remove("hidden");
  if (targetNav) targetNav.classList.add("active");

  if (tabName === "chat") {
    lastSeenChatCount = Object.keys(userChats).length;
    document.getElementById("chat-unread-dot").classList.add("hidden");
    scrollChatToBottom();
  }
}

/* ==========================================================================
   RENDER TOPBAR & TAB 1: HOME
   ========================================================================== */
function renderTopbar() {
  document.getElementById("topbar-username").textContent = currentUser.name || "User";
  const badge = document.getElementById("topbar-store-badge");
  if (marketConfig.storeOpen) {
    badge.textContent = "OPEN";
    badge.className = "status-pill status-open";
  } else {
    badge.textContent = "CLOSED";
    badge.className = "status-pill status-closed";
  }
}

function renderHome() {
  const offlineBanner = document.getElementById("home-offline-banner");
  const marketBadge = document.getElementById("home-market-badge");

  if (marketConfig.storeOpen) {
    offlineBanner.classList.add("hidden");
    marketBadge.textContent = "Market Open";
    marketBadge.className = "badge badge-success";
  } else {
    offlineBanner.classList.remove("hidden");
    marketBadge.textContent = "Market Closed";
    marketBadge.className = "badge badge-danger";
  }

  document.getElementById("home-balance").textContent = formatRupiah(currentUser.balance || 0);
  document.getElementById("home-approved-items").textContent = Number(currentUser.approvedItems || 0).toLocaleString("id-ID");
  document.getElementById("home-total-earnings").textContent = formatRupiah(currentUser.totalEarnings || 0);

  const m1Pill = document.getElementById("status-m1-pill");
  const m2Pill = document.getElementById("status-m2-pill");

  const m1Active = marketConfig.storeOpen && marketConfig.market1;
  const m2Active = marketConfig.storeOpen && marketConfig.market2;

  m1Pill.textContent = m1Active ? "ON" : "OFF";
  m1Pill.className = `pill ${m1Active ? "pill-on" : "pill-off"}`;

  m2Pill.textContent = m2Active ? "ON" : "OFF";
  m2Pill.className = `pill ${m2Active ? "pill-on" : "pill-off"}`;

  let pending = 0, checked = 0, accepted = 0, rejected = 0;
  Object.values(userReports).forEach((rep) => {
    const cnt = Number(rep.count) || 0;
    if (rep.status === "pending") pending += cnt;
    else if (rep.status === "checked") checked += cnt;
    else if (rep.status === "accepted") accepted += cnt;
    else if (rep.status === "rejected") rejected += cnt;
  });

  const pendingEstRp = (pending + checked) * RATE;
  document.getElementById("home-pending-est").textContent = `Est. Pending: ${formatRupiah(pendingEstRp)}`;

  document.getElementById("sum-pending").textContent = pending;
  document.getElementById("sum-checked").textContent = checked;
  document.getElementById("sum-accepted").textContent = accepted;
  document.getElementById("sum-rejected").textContent = rejected;
}

/* ==========================================================================
   TAB 2: SELL (MARKET 1 & MARKET 2 — 100% KE TELEGRAM BOT)
   ========================================================================== */
function renderSell() {
  const m1Open = marketConfig.storeOpen && marketConfig.market1;
  const m2Open = marketConfig.storeOpen && marketConfig.market2;

  const btnM1 = document.getElementById("btn-channel-m1");
  const btnM2 = document.getElementById("btn-channel-m2");
  const badgeM1 = document.getElementById("ch-m1-badge");
  const badgeM2 = document.getElementById("ch-m2-badge");

  btnM1.disabled = !m1Open;
  btnM2.disabled = !m2Open;

  badgeM1.textContent = m1Open ? "ON" : "OFF";
  badgeM1.className = `pill ${m1Open ? "pill-on" : "pill-off"}`;
  badgeM2.textContent = m2Open ? "ON" : "OFF";
  badgeM2.className = `pill ${m2Open ? "pill-on" : "pill-off"}`;

  if (selectedChannel === "market1" && !m1Open && m2Open) {
    selectedChannel = "market2";
  } else if (selectedChannel === "market2" && !m2Open && m1Open) {
    selectedChannel = "market1";
  }

  btnM1.classList.toggle("active", selectedChannel === "market1");
  btnM2.classList.toggle("active", selectedChannel === "market2");

  const m1Workflow = document.getElementById("m1-workflow");
  const m2Workflow = document.getElementById("m2-workflow");
  const depTitle = document.getElementById("deposit-form-title");
  const btnDeposit = document.getElementById("btn-submit-deposit");

  if (selectedChannel === "market1") {
    m1Workflow.classList.remove("hidden");
    m2Workflow.classList.add("hidden");
    depTitle.textContent = "3. Form Setor Hasil Tugas (Market 1)";
    btnDeposit.disabled = !m1Open;
  } else {
    m1Workflow.classList.add("hidden");
    m2Workflow.classList.remove("hidden");
    depTitle.textContent = "Form Setor Data Mandiri (Market 2)";
    btnDeposit.disabled = !m2Open;
  }

  renderAdminTaskLists();
  renderDepositHistory();
}

function selectMarketChannel(channel) {
  if (channel === "market1" && (!marketConfig.storeOpen || !marketConfig.market1)) return;
  if (channel === "market2" && (!marketConfig.storeOpen || !marketConfig.market2)) return;
  selectedChannel = channel;
  renderSell();
}

function adjustReqQty(delta) {
  const input = document.getElementById("req-qty");
  let val = (parseInt(input.value, 10) || 1) + delta;
  if (val < 1) val = 1;
  if (val > 100) val = 100;
  input.value = val;
  updateReqEstimate();
}

function setReqQty(val) {
  document.getElementById("req-qty").value = val;
  updateReqEstimate();
}

function updateReqEstimate() {
  const qty = Math.min(100, Math.max(1, parseInt(document.getElementById("req-qty").value, 10) || 0));
  document.getElementById("req-estimate-rp").textContent = formatRupiah(qty * RATE);
}

async function handleRequestQuota(e) {
  e.preventDefault();
  if (!marketConfig.storeOpen || !marketConfig.market1) {
    showToast("Market 1 sedang tutup!", "error");
    return;
  }
  const qty = parseInt(document.getElementById("req-qty").value, 10);
  if (isNaN(qty) || qty < 1 || qty > 100) {
    showToast("Jumlah request harus 1 - 100 item", "error");
    return;
  }

  const btn = document.getElementById("btn-submit-req");
  btn.disabled = true;
  btn.textContent = "Mengirim ke Bot...";

  try {
    const reqId = generateShortId("REQ");
    const tgMsg =
      `📥 <b>REQUEST KUOTA BARU (MARKET 1)</b>\n` +
      `ID Request: <code>${reqId}</code>\n` +
      `User: ${escapeHtml(currentUser.name)} (<code>${currentUser.uid}</code>)\n` +
      `Jumlah: <b>${qty} item</b> (${formatRupiah(qty * RATE)})\n\n` +
      `Balas dengan:\n<code>/kirim ${reqId}</code> diikuti list item\natau <code>/tolak ${reqId}</code>`;

    const sent = await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, tgMsg);
    if (!sent) {
      showToast("Gagal terhubung ke Bot Telegram. Periksa koneksi internet.", "error");
      return;
    }

    userRequests[reqId] = {
      reqId,
      uid: currentUser.uid,
      userName: currentUser.name,
      qty,
      status: "pending",
      createdAt: Date.now()
    };

    saveLocalBotState();
    refreshAllUI(false);
    showToast(`Request ${reqId} terkirim ke Bot!`, "success");
  } finally {
    btn.disabled = false;
    btn.textContent = "Kirim Request Kuota";
  }
}

function renderAdminTaskLists() {
  const container = document.getElementById("lists-container");
  const sortedReqs = Object.values(userRequests).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  if (sortedReqs.length === 0) {
    container.innerHTML = `<p class="empty-text">Belum ada request kuota aktif.</p>`;
    return;
  }

  container.innerHTML = sortedReqs.map((req) => {
    const listData = emailLists[req.reqId];
    let statusBadge = `<span class="badge badge-warning">MENUNGGU PROSES</span>`;
    let bodyHtml = `<p class="empty-text">Permintaan ${req.qty} item sedang disiapkan...</p>`;

    if (req.status === "rejected") {
      statusBadge = `<span class="badge badge-danger">DITOLAK</span>`;
      bodyHtml = `
        <div class="alert-banner alert-danger">
          <strong>Request Ditolak</strong>
          <p>Permintaan kuota ini ditolak. Silakan ajukan request baru sesuai ketentuan.</p>
        </div>
      `;
    } else if (req.status === "sent" && listData && Array.isArray(listData.items)) {
      statusBadge = `<span class="badge badge-success">TERSEDIA (${listData.items.length} ITEM)</span>`;

      const noteHtml = listData.note
        ? `<div class="access-rule-box">
             <strong>ATURAN KODE AKSES WAJIB</strong>
             <span>${escapeHtml(listData.note)}</span>
           </div>`
        : "";

      const itemsCards = listData.items.map((rawLine) => {
        const line = String(rawLine).trim();
        if (line.includes("/")) {
          const slashIdx = line.indexOf("/");
          const part1 = line.slice(0, slashIdx).trim();
          const part2 = line.slice(slashIdx + 1).trim();
          return `
            <div class="task-item-card">
              <div class="task-item-row">
                <span class="task-item-val">${escapeHtml(part1)}</span>
                <button type="button" class="btn-copy-xs" onclick="copyText('${escapeHtml(part1)}', 'ID disalin')">Copy ID</button>
              </div>
              <div class="task-item-row">
                <span class="task-item-code">Kode Akses: ${escapeHtml(part2)}</span>
                <button type="button" class="btn-copy-xs" onclick="copyText('${escapeHtml(part2)}', 'Kode akses disalin')">Copy Kode</button>
              </div>
            </div>
          `;
        } else {
          return `
            <div class="task-item-card">
              <div class="task-item-row">
                <span class="task-item-val">${escapeHtml(line)}</span>
                <button type="button" class="btn-copy-xs" onclick="copyText('${escapeHtml(line)}', 'Item disalin')">Copy Item</button>
              </div>
            </div>
          `;
        }
      }).join("");

      bodyHtml = `
        ${noteHtml}
        <div class="task-item-list">${itemsCards}</div>
        <div class="task-bulk-actions">
          <button type="button" class="btn btn-secondary" onclick="copyAllTaskItems('${req.reqId}')">Copy All</button>
          <button type="button" class="btn btn-primary" onclick="fillDepositFromList('${req.reqId}')">Isi Setoran</button>
        </div>
      `;
    }

    return `
      <div class="req-task-card">
        <div class="req-task-head">
          <span class="req-id-tag">${escapeHtml(req.reqId)} (${req.qty} item)</span>
          ${statusBadge}
        </div>
        ${bodyHtml}
      </div>
    `;
  }).join("");
}

function copyAllTaskItems(reqId) {
  const listData = emailLists[reqId];
  if (!listData || !Array.isArray(listData.items)) return;
  copyText(listData.items.join("\n"), "Seluruh daftar tugas disalin");
}

function fillDepositFromList(reqId) {
  const listData = emailLists[reqId];
  if (!listData || !Array.isArray(listData.items)) return;
  const ta = document.getElementById("deposit-textarea");
  ta.value = listData.items.join("\n");
  updateDepositLineCount();
  document.getElementById("deposit-form-card").scrollIntoView({ behavior: "smooth" });
  showToast("Daftar tugas berhasil diisikan ke form setoran", "success");
}

function parseDepositLines() {
  const raw = document.getElementById("deposit-textarea").value;
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

function updateDepositLineCount() {
  const lines = parseDepositLines();
  document.getElementById("deposit-line-count").textContent = `${lines.length} Baris`;
  document.getElementById("deposit-estimate-rp").textContent = formatRupiah(lines.length * RATE);
}

async function handleDepositSubmit(e) {
  e.preventDefault();
  const isM1 = selectedChannel === "market1";
  if (!marketConfig.storeOpen || (isM1 && !marketConfig.market1) || (!isM1 && !marketConfig.market2)) {
    showToast("Channel market yang dipilih sedang tutup!", "error");
    return;
  }

  const lines = parseDepositLines();
  if (lines.length === 0) {
    showToast("Masukkan minimal 1 baris data setoran!", "error");
    return;
  }

  const btn = document.getElementById("btn-submit-deposit");
  btn.disabled = true;
  btn.textContent = "Mengirim Laporan...";

  try {
    const depId = generateShortId("DEP");
    const count = lines.length;
    const estAmount = count * RATE;
    const channelName = isM1 ? "Market 1" : "Market 2";

    const previewItems = lines.slice(0, 20).map((item) => escapeHtml(item)).join("\n");
    const extraNote = lines.length > 20 ? `\n... (+${lines.length - 20} baris lainnya)` : "";

    const tgMsg =
      `📦 <b>SETORAN TUGAS BARU</b>\n` +
      `ID Laporan: <code>${depId}</code>\n` +
      `Channel: <b>${channelName}</b>\n` +
      `User: ${escapeHtml(currentUser.name)} (<code>${currentUser.uid}</code>)\n` +
      `Jumlah: <b>${count} item</b> (${formatRupiah(estAmount)})\n\n` +
      `<b>Data Setoran:</b>\n<pre>${previewItems}${extraNote}</pre>\n\n` +
      `Perintah Admin:\n` +
      `<code>/check ${depId}</code> | <code>/acc ${depId}</code> | <code>/reject ${depId}</code>`;

    const sent = await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, tgMsg);
    if (!sent) {
      showToast("Gagal mengirim setoran ke Bot Telegram. Coba lagi.", "error");
      return;
    }

    userReports[depId] = {
      depId,
      uid: currentUser.uid,
      userName: currentUser.name,
      channel: channelName,
      items: lines,
      count,
      amount: estAmount,
      status: "pending",
      credited: false,
      createdAt: Date.now()
    };

    saveLocalBotState();
    document.getElementById("deposit-textarea").value = "";
    updateDepositLineCount();
    refreshAllUI(false);
    showToast(`Laporan ${depId} berhasil dikirim ke Bot!`, "success");
  } finally {
    btn.disabled = false;
    btn.textContent = "Kirim Laporan Setoran";
  }
}

function renderDepositHistory() {
  const container = document.getElementById("deposit-history-list");
  const list = Object.values(userReports).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  if (list.length === 0) {
    container.innerHTML = `<p class="empty-text">Belum ada riwayat setoran.</p>`;
    return;
  }

  container.innerHTML = list.map((rep) => {
    let badgeClass = "badge-warning";
    if (rep.status === "checked") badgeClass = "badge-blue";
    if (rep.status === "accepted") badgeClass = "badge-success";
    if (rep.status === "rejected") badgeClass = "badge-danger";

    return `
      <div class="history-item">
        <div class="hist-top">
          <span class="hist-id">${escapeHtml(rep.depId)} • ${escapeHtml(rep.channel)}</span>
          <span class="badge ${badgeClass}">${escapeHtml(rep.status).toUpperCase()}</span>
        </div>
        <div class="hist-mid">
          <span>${rep.count} Item</span>
          <strong class="text-green">${formatRupiah(rep.amount)}</strong>
        </div>
        <div class="hist-bot">${formatDate(rep.createdAt)}</div>
      </div>
    `;
  }).join("");
}

/* ==========================================================================
   TAB 3: WITHDRAW (100% KE TELEGRAM BOT)
   ========================================================================== */
function populateBankForm() {
  if (!currentUser || !currentUser.bank) return;
  document.getElementById("bank-method").value = currentUser.bank.method || "";
  document.getElementById("bank-number").value = currentUser.bank.number || "";
  document.getElementById("bank-holder").value = currentUser.bank.holder || "";
}

function handleSaveBank(e) {
  e.preventDefault();
  const method = document.getElementById("bank-method").value;
  const number = document.getElementById("bank-number").value.trim();
  const holder = document.getElementById("bank-holder").value.trim();

  if (!method || !number || !holder) {
    showToast("Lengkapi seluruh data rekening tujuan", "error");
    return;
  }

  currentUser.bank = { method, number, holder };
  saveLocalBotState();
  showToast("Rekening tujuan berhasil disimpan!", "success");
}

function setWdAmount(val) {
  document.getElementById("wd-amount").value = val;
}

function setWdMax() {
  const bal = Number(currentUser.balance) || 0;
  document.getElementById("wd-amount").value = bal;
}

async function handleWithdrawSubmit(e) {
  e.preventDefault();
  if (!currentUser.bank || !currentUser.bank.method || !currentUser.bank.number) {
    showToast("Simpan rekening tujuan pencairan terlebih dahulu!", "error");
    return;
  }

  const amount = parseInt(document.getElementById("wd-amount").value, 10);
  const currentBal = Number(currentUser.balance) || 0;

  if (isNaN(amount) || amount < MIN_WD) {
    showToast(`Minimal penarikan adalah ${formatRupiah(MIN_WD)}`, "error");
    return;
  }

  if (amount > currentBal) {
    showToast("Saldo tidak mencukupi!", "error");
    return;
  }

  const btn = document.getElementById("btn-submit-wd");
  btn.disabled = true;
  btn.textContent = "Memproses Withdraw...";

  try {
    const wdId = generateShortId("WD");
    const tgMsg =
      `💸 <b>PENGAJUAN WITHDRAW BARU</b>\n` +
      `ID Withdraw: <code>${wdId}</code>\n` +
      `User: ${escapeHtml(currentUser.name)} (<code>${currentUser.uid}</code>)\n` +
      `Nominal: <b>${formatRupiah(amount)}</b>\n` +
      `Tujuan: <b>${escapeHtml(currentUser.bank.method)}</b> - <code>${escapeHtml(currentUser.bank.number)}</code>\n` +
      `Atas Nama: ${escapeHtml(currentUser.bank.holder)}\n\n` +
      `Perintah Admin:\n` +
      `<code>/wd_ok ${wdId}</code> (Sukses) | <code>/wd_no ${wdId}</code> (Tolak & Refund)`;

    const sent = await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, tgMsg);
    if (!sent) {
      showToast("Gagal mengirim pengajuan withdraw ke Bot. Coba lagi.", "error");
      return;
    }

    currentUser.balance = currentBal - amount;
    userWithdraws[wdId] = {
      wdId,
      uid: currentUser.uid,
      userName: currentUser.name,
      amount,
      bank: { ...currentUser.bank },
      status: "pending",
      refunded: false,
      createdAt: Date.now()
    };

    saveLocalBotState();
    document.getElementById("wd-amount").value = "";
    refreshAllUI(false);
    showToast(`Pengajuan withdraw ${wdId} terkirim ke Bot!`, "success");
  } finally {
    btn.disabled = false;
    btn.textContent = "Ajukan Withdraw Sekarang";
  }
}

function renderWithdraw() {
  document.getElementById("wd-available-balance").textContent = formatRupiah(currentUser.balance || 0);

  const container = document.getElementById("wd-history-list");
  const list = Object.values(userWithdraws).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  if (list.length === 0) {
    container.innerHTML = `<p class="empty-text">Belum ada riwayat penarikan.</p>`;
    return;
  }

  container.innerHTML = list.map((wd) => {
    let badgeClass = "badge-warning";
    if (wd.status === "success") badgeClass = "badge-success";
    if (wd.status === "rejected") badgeClass = "badge-danger";

    const bankInfo = wd.bank ? `${wd.bank.method} • ${wd.bank.number}` : "-";
    return `
      <div class="history-item">
        <div class="hist-top">
          <span class="hist-id">${escapeHtml(wd.wdId)}</span>
          <span class="badge ${badgeClass}">${escapeHtml(wd.status).toUpperCase()}</span>
        </div>
        <div class="hist-mid">
          <span>${escapeHtml(bankInfo)}</span>
          <strong class="text-blue">${formatRupiah(wd.amount)}</strong>
        </div>
        <div class="hist-bot">${formatDate(wd.createdAt)}</div>
      </div>
    `;
  }).join("");
}

/* ==========================================================================
   TAB 4: LIVE CHAT BANTUAN (100% KE BOT LIVE CHAT)
   ========================================================================== */
function renderChat() {
  const box = document.getElementById("chat-messages");
  const msgs = Object.values(userChats).sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

  if (msgs.length === 0) {
    box.innerHTML = `<div class="chat-empty">Mulai percakapan jika Anda membutuhkan bantuan terkait tugas atau penarikan dana.</div>`;
    return;
  }

  const wasAtBottom = box.scrollHeight - box.scrollTop <= box.clientHeight + 60;

  box.innerHTML = msgs.map((m) => {
    const senderClass = m.sender === "admin" ? "admin" : "user";
    return `
      <div class="chat-bubble ${senderClass}">
        <div>${escapeHtml(m.text)}</div>
        <span class="chat-time">${formatDate(m.timestamp)}</span>
      </div>
    `;
  }).join("");

  if (wasAtBottom) {
    scrollChatToBottom();
  }
}

function scrollChatToBottom() {
  const box = document.getElementById("chat-messages");
  if (box) box.scrollTop = box.scrollHeight;
}

async function handleSendChat(e) {
  e.preventDefault();
  const input = document.getElementById("chat-input");
  const text = input.value.trim();
  if (!text) return;

  input.value = "";

  const tgMsg =
    `💬 <b>PESAN LIVE CHAT BARU</b>\n` +
    `Dari: <b>${escapeHtml(currentUser.name)}</b>\n` +
    `User ID: <code>${currentUser.uid}</code>\n\n` +
    `Pesan:\n${escapeHtml(text)}\n\n` +
    `<i>Reply pesan ini langsung atau ketik:</i>\n<code>/balas ${currentUser.uid} pesan...</code>`;

  const sent = await sendTelegram(BOT_CHAT, ADMIN_CHAT_ID, tgMsg);
  if (!sent) {
    input.value = text;
    showToast("Gagal mengirim pesan ke Bot. Periksa koneksi Anda.", "error");
    return;
  }

  const msgId = `MSG-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  userChats[msgId] = {
    sender: "user",
    text,
    timestamp: Date.now()
  };

  saveLocalBotState();
  refreshAllUI(false);
  scrollChatToBottom();
}

/* ==========================================================================
   TAB 5: PROFILE (FIREBASE USERS NODE)
   ========================================================================== */
function populateProfileForm() {
  if (!currentUser) return;
  document.getElementById("profile-uid").textContent = currentUser.uid;
  document.getElementById("prof-name").value = currentUser.name || "";
  document.getElementById("prof-email").value = currentUser.email || "";
  document.getElementById("prof-phone").value = currentUser.phone || "";
  document.getElementById("prof-password").value = "";
}

async function handleUpdateProfile(e) {
  e.preventDefault();
  const name = document.getElementById("prof-name").value.trim();
  const email = document.getElementById("prof-email").value.trim().toLowerCase();
  const phone = document.getElementById("prof-phone").value.replace(/\D/g, "");
  const newPassword = document.getElementById("prof-password").value;

  if (!name) {
    showToast("Nama tidak boleh kosong", "error");
    return;
  }

  const updatedAccount = {
    uid: currentUser.uid,
    name,
    email,
    phone,
    password: newPassword ? newPassword : currentUser.password,
    createdAt: currentUser.createdAt || Date.now()
  };

  if (newPassword && newPassword.length < 6) {
    showToast("Password baru minimal 6 karakter", "error");
    return;
  }

  try {
    await fbSaveUser(`users/${currentUser.uid}`, updatedAccount);
    Object.assign(currentUser, updatedAccount);
    document.getElementById("prof-password").value = "";
    renderTopbar();
    showToast("Profil berhasil diperbarui!", "success");
  } catch (err) {
    showToast("Gagal memperbarui profil di server.", "error");
  }
}

/* ==========================================================================
   TELEGRAM BOT 1 POLLING & ADMIN COMMAND ENGINE (TANPA FIREBASE)
   ========================================================================== */
async function pollTelegramMain() {
  if (isPollingMain || !BOT_MAIN || !currentUser) return;
  isPollingMain = true;

  try {
    const offsetParam = botOffsets.main ? `?offset=${botOffsets.main}&timeout=1` : `?timeout=1`;
    const res = await fetch(`https://api.telegram.org/bot${BOT_MAIN}/getUpdates${offsetParam}`);
    const data = await res.json();

    if (data.ok && Array.isArray(data.result) && data.result.length > 0) {
      let stateChanged = false;
      for (const update of data.result) {
        botOffsets.main = update.update_id + 1;

        const msg = update.message;
        if (!msg || !msg.text) continue;
        if (Number(msg.chat.id) !== Number(ADMIN_CHAT_ID)) continue;

        const changed = await executeBotMainCommand(msg.text.trim());
        if (changed) stateChanged = true;
      }
      saveLocalBotState();
      if (stateChanged) refreshAllUI(false);
    }
  } catch (err) {
    // Silent polling error
  } finally {
    isPollingMain = false;
  }
}

async function executeBotMainCommand(text) {
  const lines = text.split(/\r?\n/);
  const firstLine = lines[0].trim();
  const parts = firstLine.split(/\s+/);
  const cmd = parts[0].toLowerCase();
  const arg1 = parts[1] || "";

  if (cmd === "/start" || cmd === "/help") {
    const helpText =
      `🤖 <b>PANDUAN ADMIN MAILVAULT (BOT 1)</b>\n\n` +
      `<b>Kontrol Layanan & Market:</b>\n` +
      `• <code>/open</code> — Buka layanan toko\n` +
      `• <code>/close</code> — Tutup layanan toko\n` +
      `• <code>/m1 on</code> | <code>/m1 off</code> — Atur Market 1\n` +
      `• <code>/m2 on</code> | <code>/m2 off</code> — Atur Market 2\n\n` +
      `<b>Manajemen Request Kuota:</b>\n` +
      `• <code>/kirim REQ-xxxxxx</code> (diikuti baris item & opsional baris <code>Catatan: ...</code>)\n` +
      `• <code>/tolak REQ-xxxxxx</code> — Tolak request kuota\n\n` +
      `<b>Verifikasi Setoran Tugas:</b>\n` +
      `• <code>/check DEP-xxxxxx</code> — Tandai sedang dicek\n` +
      `• <code>/acc DEP-xxxxxx</code> — Setujui & tambah saldo otomatis (1x)\n` +
      `• <code>/reject DEP-xxxxxx</code> — Tolak setoran\n\n` +
      `<b>Manajemen Withdraw:</b>\n` +
      `• <code>/wd_ok WD-xxxxxx</code> — Konfirmasi transfer berhasil\n` +
      `• <code>/wd_no WD-xxxxxx</code> — Tolak WD & refund saldo (1x)`;
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, helpText);
    return false;
  }

  if (cmd === "/open") {
    marketConfig.storeOpen = true;
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, "✅ Status layanan diubah menjadi <b>OPEN</b>.");
    return true;
  }

  if (cmd === "/close") {
    marketConfig.storeOpen = false;
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, "🔴 Status layanan diubah menjadi <b>CLOSED</b>.");
    return true;
  }

  if (cmd === "/m1" && (arg1.toLowerCase() === "on" || arg1.toLowerCase() === "off")) {
    const val = arg1.toLowerCase() === "on";
    marketConfig.market1 = val;
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `✅ Market 1 diatur ke: <b>${val ? "ON" : "OFF"}</b>`);
    return true;
  }

  if (cmd === "/m2" && (arg1.toLowerCase() === "on" || arg1.toLowerCase() === "off")) {
    const val = arg1.toLowerCase() === "on";
    marketConfig.market2 = val;
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `✅ Market 2 diatur ke: <b>${val ? "ON" : "OFF"}</b>`);
    return true;
  }

  if (cmd === "/kirim" && arg1) {
    const reqId = arg1.toUpperCase();
    const reqData = userRequests[reqId];
    if (!reqData) return false;

    const bodyLines = lines.slice(1).map((l) => l.trim()).filter((l) => l.length > 0);
    let customNote = "";
    const items = [];

    for (const line of bodyLines) {
      if (/^catatan\s*:/i.test(line)) {
        customNote = line.replace(/^catatan\s*:/i, "").trim();
      } else {
        items.push(line);
      }
    }

    if (items.length === 0) {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `❌ Daftar item kosong untuk <code>${reqId}</code>.`);
      return false;
    }

    const codes = items
      .filter((it) => it.includes("/"))
      .map((it) => it.slice(it.indexOf("/") + 1).trim());

    if (!customNote && codes.length === items.length && codes.length > 0) {
      const uniqueCodes = [...new Set(codes)];
      if (uniqueCodes.length === 1 && uniqueCodes[0]) {
        customNote = `Gunakan kode akses universal: ${uniqueCodes[0]}`;
      }
    }

    emailLists[reqId] = {
      reqId,
      uid: currentUser.uid,
      items,
      note: customNote,
      sentAt: Date.now()
    };
    reqData.status = "sent";

    await sendTelegram(
      BOT_MAIN,
      ADMIN_CHAT_ID,
      `✅ Berhasil mengirim <b>${items.length} item</b> ke user <b>${escapeHtml(currentUser.name)}</b> untuk <code>${reqId}</code>.`
    );
    showToast(`Daftar tugas ${reqId} telah masuk!`, "success");
    return true;
  }

  if (cmd === "/tolak" && arg1) {
    const reqId = arg1.toUpperCase();
    const reqData = userRequests[reqId];
    if (!reqData) return false;
    reqData.status = "rejected";
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `🚫 Request <code>${reqId}</code> telah ditolak.`);
    return true;
  }

  if (cmd === "/check" && arg1) {
    const depId = arg1.toUpperCase();
    const rep = userReports[depId];
    if (!rep) return false;
    rep.status = "checked";
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `🔍 Laporan <code>${depId}</code> ditandai <b>CHECKED</b>.`);
    return true;
  }

  if (cmd === "/acc" && arg1) {
    const depId = arg1.toUpperCase();
    const rep = userReports[depId];
    if (!rep) return false;
    if (rep.credited === true || rep.status === "accepted") {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `⚠️ Laporan <code>${depId}</code> sudah pernah di-ACC.`);
      return false;
    }

    const count = Number(rep.count) || 0;
    const reward = count * RATE;

    rep.status = "accepted";
    rep.credited = true;
    rep.acceptedAt = Date.now();

    currentUser.balance = (Number(currentUser.balance) || 0) + reward;
    currentUser.totalEarnings = (Number(currentUser.totalEarnings) || 0) + reward;
    currentUser.approvedItems = (Number(currentUser.approvedItems) || 0) + count;

    await sendTelegram(
      BOT_MAIN,
      ADMIN_CHAT_ID,
      `✅ <b>ACC BERHASIL</b>\nLaporan: <code>${depId}</code>\nUser: ${escapeHtml(currentUser.name)}\nDitambahkan: <b>+${formatRupiah(reward)}</b> (${count} item)`
    );
    showToast(`Setoran ${depId} disetujui! +${formatRupiah(reward)}`, "success");
    return true;
  }

  if (cmd === "/reject" && arg1) {
    const depId = arg1.toUpperCase();
    const rep = userReports[depId];
    if (!rep) return false;
    rep.status = "rejected";
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `❌ Laporan <code>${depId}</code> ditolak (<b>REJECTED</b>).`);
    return true;
  }

  if (cmd === "/wd_ok" && arg1) {
    const wdId = arg1.toUpperCase();
    const wd = userWithdraws[wdId];
    if (!wd) return false;
    wd.status = "success";
    wd.processedAt = Date.now();
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `✅ Withdraw <code>${wdId}</code> (${formatRupiah(wd.amount)}) ditandai <b>SUCCESS</b>.`);
    showToast(`Withdraw ${wdId} telah diproses!`, "success");
    return true;
  }

  if (cmd === "/wd_no" && arg1) {
    const wdId = arg1.toUpperCase();
    const wd = userWithdraws[wdId];
    if (!wd) return false;
    if (wd.refunded === true || wd.status === "rejected") {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `⚠️ Withdraw <code>${wdId}</code> sudah pernah direfund.`);
      return false;
    }

    wd.status = "rejected";
    wd.refunded = true;
    wd.processedAt = Date.now();
    currentUser.balance = (Number(currentUser.balance) || 0) + (Number(wd.amount) || 0);

    await sendTelegram(
      BOT_MAIN,
      ADMIN_CHAT_ID,
      `🔄 Withdraw <code>${wdId}</code> ditolak & saldo <b>${formatRupiah(wd.amount)}</b> dikembalikan ke user.`
    );
    showToast(`Withdraw ${wdId} ditolak, saldo dikembalikan.`, "error");
    return true;
  }

  return false;
}

/* ==========================================================================
   TELEGRAM BOT 2 POLLING & LIVE CHAT ENGINE (TANPA FIREBASE)
   ========================================================================== */
async function pollTelegramChat() {
  if (isPollingChat || !BOT_CHAT || !currentUser) return;
  isPollingChat = true;

  try {
    const offsetParam = botOffsets.chat ? `?offset=${botOffsets.chat}&timeout=1` : `?timeout=1`;
    const res = await fetch(`https://api.telegram.org/bot${BOT_CHAT}/getUpdates${offsetParam}`);
    const data = await res.json();

    if (data.ok && Array.isArray(data.result) && data.result.length > 0) {
      let chatUpdated = false;
      for (const update of data.result) {
        botOffsets.chat = update.update_id + 1;

        const msg = update.message;
        if (!msg || !msg.text) continue;
        if (Number(msg.chat.id) !== Number(ADMIN_CHAT_ID)) continue;

        const replied = await executeBotChatReply(msg);
        if (replied) chatUpdated = true;
      }
      saveLocalBotState();
      if (chatUpdated) refreshAllUI(false);
    }
  } catch (err) {
    // Silent polling error
  } finally {
    isPollingChat = false;
  }
}

async function executeBotChatReply(msg) {
  const text = msg.text.trim();
  let targetUid = null;
  let replyContent = "";

  if (/^\/balas\s+/i.test(text)) {
    const match = text.match(/^\/balas\s+(USR-\d+)\s+([\s\S]+)/i);
    if (match) {
      targetUid = match[1];
      replyContent = match[2].trim();
    }
  } else if (msg.reply_to_message && msg.reply_to_message.text) {
    const uidMatch = msg.reply_to_message.text.match(/(USR-\d+)/);
    if (uidMatch) {
      targetUid = uidMatch[1];
      replyContent = text;
    }
  }

  if (!targetUid || !replyContent) return false;
  if (targetUid !== currentUser.uid) return false;

  const msgId = `ADM-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  userChats[msgId] = {
    sender: "admin",
    text: replyContent,
    timestamp: Date.now()
  };

  await sendTelegram(
    BOT_CHAT,
    ADMIN_CHAT_ID,
    `✅ Balasan terkirim ke <b>${escapeHtml(currentUser.name)}</b> (<code>${targetUid}</code>).`
  );
  return true;
}

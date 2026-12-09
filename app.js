/* ==========================================================================
   KONFIGURASI SISTEM MAILVAULT (ISI SESUAI KREDENSIAL ANDA)
   ========================================================================== */
const DB = "MASUKKAN_URL_FIREBASE_RTDB_DISINI";
const BOT_MAIN = "MASUKKAN_TOKEN_BOT_UTAMA_DISINI";
const BOT_CHAT = "MASUKKAN_TOKEN_BOT_LIVECHAT_DISINI";
const ADMIN_CHAT_ID = 0000000000;
const RATE = 1500;
const MIN_WD = 20000;

/* ==========================================================================
   STATE GLOBAL & INISIALISASI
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
let syncInterval = null;
let isPollingMain = false;
let isPollingChat = false;

function getSafeDbUrl() {
  const raw = String(DB || "").trim();
  if (!raw || raw.includes("MASUKKAN_URL")) return "";
  let normalized = raw.replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(normalized)) {
    normalized = "https://" + normalized;
  }
  return normalized;
}

document.addEventListener("DOMContentLoaded", () => {
  const savedUid = localStorage.getItem("mailvault_uid");
  if (savedUid) {
    bootSession(savedUid);
  } else {
    showAuthView();
  }
});

/* ==========================================================================
   HELPER UTILITIES & SAFE ATOMIC REST API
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

async function dbRequest(path, options = {}, retries = 1) {
  const baseUrl = getSafeDbUrl();
  if (!baseUrl) {
    throw new Error("SERVICE_UNAVAILABLE");
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 9000);

  try {
    const res = await fetch(`${baseUrl}/${path}.json`, {
      ...options,
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    if (!res.ok) {
      throw new Error(`HTTP_${res.status}`);
    }
    return await res.json();
  } catch (err) {
    clearTimeout(timeoutId);
    if (retries > 0) {
      await new Promise((r) => setTimeout(r, 600));
      return dbRequest(path, options, retries - 1);
    }
    throw new Error("SERVICE_UNAVAILABLE");
  }
}

const fbGet = (path) => dbRequest(path, { method: "GET" });

const fbPatch = (path, data) =>
  dbRequest(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });

const fbPost = (path, data) =>
  dbRequest(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });

async function sendTelegram(botToken, chatId, text, replyToMessageId = null) {
  if (!botToken || botToken.includes("MASUKKAN_TOKEN") || !chatId) return null;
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
    return await res.json();
  } catch (err) {
    return null;
  }
}

/* ==========================================================================
   SISTEM AUTENTIKASI (SIGN IN & CREATE ACCOUNT)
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
    const users = (await fbGet("users")) || {};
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
      balance: 0,
      totalEarnings: 0,
      approvedItems: 0,
      createdAt: Date.now()
    };

    await fbPatch(`users/${uid}`, newUser);
    localStorage.setItem("mailvault_uid", uid);
    showToast("Akun berhasil dibuat!", "success");
    await bootSession(uid);
  } catch (err) {
    showToast("Server sedang sibuk. Silakan coba beberapa saat lagi.", "error");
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
    const users = (await fbGet("users")) || {};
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

    localStorage.setItem("mailvault_uid", matched.uid);
    showToast(`Selamat datang kembali, ${matched.name}!`, "success");
    await bootSession(matched.uid);
  } catch (err) {
    showToast("Server sedang sibuk. Silakan coba beberapa saat lagi.", "error");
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
  localStorage.removeItem("mailvault_uid");
  currentUser = null;
  lastSeenChatCount = 0;
  showAuthView();
  showToast("Anda telah keluar dari akun");
}

/* ==========================================================================
   SESSION BOOTSTRAP & REAL-TIME SYNC LOOP
   ========================================================================== */
async function bootSession(uid) {
  try {
    const userData = await fbGet(`users/${uid}`);
    if (!userData) {
      localStorage.removeItem("mailvault_uid");
      showAuthView();
      return;
    }
    currentUser = userData;
    document.getElementById("auth-view").classList.add("hidden");
    document.getElementById("main-app").classList.remove("hidden");

    populateProfileForm();
    populateBankForm();

    await syncAllData(true);
    if (syncInterval) clearInterval(syncInterval);
    syncInterval = setInterval(() => {
      syncAllData(false);
      pollTelegramMain();
      pollTelegramChat();
    }, 4000);
  } catch (err) {
    showToast("Gagal memuat sesi. Silakan login kembali.", "error");
    showAuthView();
  }
}

async function syncAllData(isInitial = false) {
  if (!currentUser) return;
  try {
    const [freshUser, cfg, reqs, lists, reps, wds, chats] = await Promise.all([
      fbGet(`users/${currentUser.uid}`),
      fbGet("marketConfig"),
      fbGet("requests"),
      fbGet("emailLists"),
      fbGet("reports"),
      fbGet("withdraws"),
      fbGet(`chats/${currentUser.uid}`)
    ]);

    if (freshUser) {
      currentUser = freshUser;
    }

    marketConfig = {
      storeOpen: cfg && cfg.storeOpen !== undefined ? Boolean(cfg.storeOpen) : true,
      market1: cfg && cfg.market1 !== undefined ? Boolean(cfg.market1) : true,
      market2: cfg && cfg.market2 !== undefined ? Boolean(cfg.market2) : true
    };

    userRequests = {};
    if (reqs) {
      Object.entries(reqs).forEach(([k, v]) => {
        if (v && v.uid === currentUser.uid) userRequests[k] = v;
      });
    }

    emailLists = lists || {};

    userReports = {};
    if (reps) {
      Object.entries(reps).forEach(([k, v]) => {
        if (v && v.uid === currentUser.uid) userReports[k] = v;
      });
    }

    userWithdraws = {};
    if (wds) {
      Object.entries(wds).forEach(([k, v]) => {
        if (v && v.uid === currentUser.uid) userWithdraws[k] = v;
      });
    }

    userChats = chats || {};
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
  } catch (err) {
    // Silent background sync retry
  }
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
   TAB 2: SELL (MARKET 1 & MARKET 2)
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

  try {
    const reqId = generateShortId("REQ");
    const reqObj = {
      reqId,
      uid: currentUser.uid,
      userName: currentUser.name,
      qty,
      status: "pending",
      createdAt: Date.now()
    };

    await fbPatch(`requests/${reqId}`, reqObj);

    const tgMsg =
      `📥 <b>REQUEST KUOTA BARU (MARKET 1)</b>\n` +
      `ID Request: <code>${reqId}</code>\n` +
      `User: ${escapeHtml(currentUser.name)} (<code>${currentUser.uid}</code>)\n` +
      `Jumlah: <b>${qty} item</b> (${formatRupiah(qty * RATE)})\n\n` +
      `Balas dengan:\n<code>/kirim ${reqId}</code> diikuti list item\natau <code>/tolak ${reqId}</code>`;

    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, tgMsg);
    showToast(`Request ${reqId} berhasil dikirim!`, "success");
    await syncAllData(false);
  } catch (err) {
    showToast("Gagal mengirim request. Coba lagi.", "error");
  } finally {
    btn.disabled = false;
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

  try {
    const depId = generateShortId("DEP");
    const count = lines.length;
    const estAmount = count * RATE;

    const reportObj = {
      depId,
      uid: currentUser.uid,
      userName: currentUser.name,
      channel: isM1 ? "Market 1" : "Market 2",
      items: lines,
      count,
      amount: estAmount,
      status: "pending",
      credited: false,
      createdAt: Date.now()
    };

    await fbPatch(`reports/${depId}`, reportObj);

    const previewItems = lines.slice(0, 15).map((item) => escapeHtml(item)).join("\n");
    const extraNote = lines.length > 15 ? `\n... (+${lines.length - 15} baris lainnya)` : "";

    const tgMsg =
      `📦 <b>SETORAN TUGAS BARU</b>\n` +
      `ID Laporan: <code>${depId}</code>\n` +
      `Channel: <b>${reportObj.channel}</b>\n` +
      `User: ${escapeHtml(currentUser.name)} (<code>${currentUser.uid}</code>)\n` +
      `Jumlah: <b>${count} item</b> (${formatRupiah(estAmount)})\n\n` +
      `<b>Data Setoran:</b>\n<pre>${previewItems}${extraNote}</pre>\n\n` +
      `Perintah Admin:\n` +
      `<code>/check ${depId}</code> | <code>/acc ${depId}</code> | <code>/reject ${depId}</code>`;

    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, tgMsg);

    document.getElementById("deposit-textarea").value = "";
    updateDepositLineCount();
    showToast(`Laporan ${depId} berhasil disetor!`, "success");
    await syncAllData(false);
  } catch (err) {
    showToast("Gagal mengirim laporan. Coba lagi.", "error");
  } finally {
    btn.disabled = false;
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
   TAB 3: WITHDRAW
   ========================================================================== */
function populateBankForm() {
  if (!currentUser || !currentUser.bank) return;
  document.getElementById("bank-method").value = currentUser.bank.method || "";
  document.getElementById("bank-number").value = currentUser.bank.number || "";
  document.getElementById("bank-holder").value = currentUser.bank.holder || "";
}

async function handleSaveBank(e) {
  e.preventDefault();
  const method = document.getElementById("bank-method").value;
  const number = document.getElementById("bank-number").value.trim();
  const holder = document.getElementById("bank-holder").value.trim();

  if (!method || !number || !holder) {
    showToast("Lengkapi seluruh data rekening tujuan", "error");
    return;
  }

  try {
    const bankData = { method, number, holder };
    await fbPatch(`users/${currentUser.uid}/bank`, bankData);
    currentUser.bank = bankData;
    showToast("Rekening tujuan berhasil disimpan!", "success");
  } catch (err) {
    showToast("Gagal menyimpan rekening. Coba lagi.", "error");
  }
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

  try {
    const latestUser = await fbGet(`users/${currentUser.uid}`);
    const latestBal = Number(latestUser.balance) || 0;
    if (amount > latestBal) {
      showToast("Saldo tidak mencukupi!", "error");
      return;
    }

    const newBalance = latestBal - amount;
    const wdId = generateShortId("WD");

    const wdObj = {
      wdId,
      uid: currentUser.uid,
      userName: currentUser.name,
      amount,
      bank: currentUser.bank,
      status: "pending",
      refunded: false,
      createdAt: Date.now()
    };

    await fbPatch(`users/${currentUser.uid}`, { balance: newBalance });
    await fbPatch(`withdraws/${wdId}`, wdObj);

    const tgMsg =
      `💸 <b>PENGAJUAN WITHDRAW BARU</b>\n` +
      `ID Withdraw: <code>${wdId}</code>\n` +
      `User: ${escapeHtml(currentUser.name)} (<code>${currentUser.uid}</code>)\n` +
      `Nominal: <b>${formatRupiah(amount)}</b>\n` +
      `Tujuan: <b>${escapeHtml(currentUser.bank.method)}</b> - <code>${escapeHtml(currentUser.bank.number)}</code>\n` +
      `Atas Nama: ${escapeHtml(currentUser.bank.holder)}\n\n` +
      `Perintah Admin:\n` +
      `<code>/wd_ok ${wdId}</code> (Sukses) | <code>/wd_no ${wdId}</code> (Tolak & Refund)`;

    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, tgMsg);

    document.getElementById("wd-amount").value = "";
    showToast(`Pengajuan withdraw ${wdId} berhasil dikirim!`, "success");
    await syncAllData(false);
  } catch (err) {
    showToast("Gagal memproses penarikan. Coba lagi.", "error");
  } finally {
    btn.disabled = false;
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
   TAB 4: LIVE CHAT BANTUAN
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

  try {
    const msgObj = {
      sender: "user",
      text,
      timestamp: Date.now()
    };

    await fbPost(`chats/${currentUser.uid}`, msgObj);

    const tgMsg =
      `💬 <b>PESAN LIVE CHAT BARU</b>\n` +
      `Dari: <b>${escapeHtml(currentUser.name)}</b>\n` +
      `User ID: <code>${currentUser.uid}</code>\n\n` +
      `Pesan:\n${escapeHtml(text)}\n\n` +
      `<i>Reply pesan ini langsung atau ketik:</i>\n<code>/balas ${currentUser.uid} pesan...</code>`;

    await sendTelegram(BOT_CHAT, ADMIN_CHAT_ID, tgMsg);
    await syncAllData(false);
    scrollChatToBottom();
  } catch (err) {
    showToast("Gagal mengirim pesan. Coba lagi.", "error");
  }
}

/* ==========================================================================
   TAB 5: PROFILE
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

  const patchData = { name, email, phone };
  if (newPassword) {
    if (newPassword.length < 6) {
      showToast("Password baru minimal 6 karakter", "error");
      return;
    }
    patchData.password = newPassword;
  }

  try {
    await fbPatch(`users/${currentUser.uid}`, patchData);
    Object.assign(currentUser, patchData);
    document.getElementById("prof-password").value = "";
    renderTopbar();
    showToast("Profil berhasil diperbarui!", "success");
  } catch (err) {
    showToast("Gagal memperbarui profil. Coba lagi.", "error");
  }
}

/* ==========================================================================
   TELEGRAM BOT 1 POLLING & ADMIN COMMAND ENGINE (ANTI-DUPLICATE OFFSET)
   ========================================================================== */
async function pollTelegramMain() {
  if (isPollingMain || !BOT_MAIN || BOT_MAIN.includes("MASUKKAN_TOKEN")) return;
  isPollingMain = true;

  try {
    const savedOffset = (await fbGet("botOffset/main")) || 0;
    const res = await fetch(`https://api.telegram.org/bot${BOT_MAIN}/getUpdates?offset=${savedOffset}&timeout=1`);
    const data = await res.json();

    if (data.ok && Array.isArray(data.result) && data.result.length > 0) {
      for (const update of data.result) {
        const nextOffset = update.update_id + 1;
        await fbPatch("botOffset", { main: nextOffset });

        const msg = update.message;
        if (!msg || !msg.text) continue;
        if (Number(msg.chat.id) !== Number(ADMIN_CHAT_ID)) continue;

        await executeBotMainCommand(msg.text.trim());
      }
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
    return;
  }

  if (cmd === "/open") {
    await fbPatch("marketConfig", { storeOpen: true });
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, "✅ Status layanan diubah menjadi <b>OPEN</b>.");
    return;
  }

  if (cmd === "/close") {
    await fbPatch("marketConfig", { storeOpen: false });
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, "🔴 Status layanan diubah menjadi <b>CLOSED</b>.");
    return;
  }

  if (cmd === "/m1" && (arg1.toLowerCase() === "on" || arg1.toLowerCase() === "off")) {
    const val = arg1.toLowerCase() === "on";
    await fbPatch("marketConfig", { market1: val });
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `✅ Market 1 diatur ke: <b>${val ? "ON" : "OFF"}</b>`);
    return;
  }

  if (cmd === "/m2" && (arg1.toLowerCase() === "on" || arg1.toLowerCase() === "off")) {
    const val = arg1.toLowerCase() === "on";
    await fbPatch("marketConfig", { market2: val });
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `✅ Market 2 diatur ke: <b>${val ? "ON" : "OFF"}</b>`);
    return;
  }

  if (cmd === "/kirim" && arg1) {
    const reqId = arg1.toUpperCase();
    const reqData = await fbGet(`requests/${reqId}`);
    if (!reqData) {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `❌ Request <code>${reqId}</code> tidak ditemukan.`);
      return;
    }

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
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `❌ Daftar item kosong. Sertakan item di baris bawah <code>/kirim ${reqId}</code>.`);
      return;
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

    await fbPatch(`emailLists/${reqId}`, {
      reqId,
      uid: reqData.uid,
      items,
      note: customNote,
      sentAt: Date.now()
    });
    await fbPatch(`requests/${reqId}`, { status: "sent" });

    await sendTelegram(
      BOT_MAIN,
      ADMIN_CHAT_ID,
      `✅ Berhasil mengirim <b>${items.length} item</b> ke user <b>${escapeHtml(reqData.userName)}</b> untuk <code>${reqId}</code>.`
    );
    return;
  }

  if (cmd === "/tolak" && arg1) {
    const reqId = arg1.toUpperCase();
    const reqData = await fbGet(`requests/${reqId}`);
    if (!reqData) {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `❌ Request <code>${reqId}</code> tidak ditemukan.`);
      return;
    }
    await fbPatch(`requests/${reqId}`, { status: "rejected" });
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `🚫 Request <code>${reqId}</code> telah ditolak.`);
    return;
  }

  if (cmd === "/check" && arg1) {
    const depId = arg1.toUpperCase();
    const rep = await fbGet(`reports/${depId}`);
    if (!rep) {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `❌ Laporan <code>${depId}</code> tidak ditemukan.`);
      return;
    }
    await fbPatch(`reports/${depId}`, { status: "checked" });
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `🔍 Laporan <code>${depId}</code> ditandai <b>CHECKED</b>.`);
    return;
  }

  if (cmd === "/acc" && arg1) {
    const depId = arg1.toUpperCase();
    const rep = await fbGet(`reports/${depId}`);
    if (!rep) {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `❌ Laporan <code>${depId}</code> tidak ditemukan.`);
      return;
    }
    if (rep.credited === true || rep.status === "accepted") {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `⚠️ Laporan <code>${depId}</code> sudah pernah di-ACC sebelumnya.`);
      return;
    }

    const user = await fbGet(`users/${rep.uid}`);
    if (!user) {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `❌ User <code>${rep.uid}</code> tidak ditemukan.`);
      return;
    }

    const count = Number(rep.count) || 0;
    const reward = count * RATE;

    const updatedUser = {
      balance: (Number(user.balance) || 0) + reward,
      totalEarnings: (Number(user.totalEarnings) || 0) + reward,
      approvedItems: (Number(user.approvedItems) || 0) + count
    };

    await fbPatch(`reports/${depId}`, { status: "accepted", credited: true, acceptedAt: Date.now() });
    await fbPatch(`users/${rep.uid}`, updatedUser);

    await sendTelegram(
      BOT_MAIN,
      ADMIN_CHAT_ID,
      `✅ <b>ACC BERHASIL</b>\nLaporan: <code>${depId}</code>\nUser: ${escapeHtml(user.name)}\nDitambahkan: <b>+${formatRupiah(reward)}</b> (${count} item)`
    );
    return;
  }

  if (cmd === "/reject" && arg1) {
    const depId = arg1.toUpperCase();
    const rep = await fbGet(`reports/${depId}`);
    if (!rep) {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `❌ Laporan <code>${depId}</code> tidak ditemukan.`);
      return;
    }
    await fbPatch(`reports/${depId}`, { status: "rejected" });
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `❌ Laporan <code>${depId}</code> ditolak (<b>REJECTED</b>).`);
    return;
  }

  if (cmd === "/wd_ok" && arg1) {
    const wdId = arg1.toUpperCase();
    const wd = await fbGet(`withdraws/${wdId}`);
    if (!wd) {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `❌ Withdraw <code>${wdId}</code> tidak ditemukan.`);
      return;
    }
    await fbPatch(`withdraws/${wdId}`, { status: "success", processedAt: Date.now() });
    await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `✅ Withdraw <code>${wdId}</code> (${formatRupiah(wd.amount)}) ditandai <b>SUCCESS</b>.`);
    return;
  }

  if (cmd === "/wd_no" && arg1) {
    const wdId = arg1.toUpperCase();
    const wd = await fbGet(`withdraws/${wdId}`);
    if (!wd) {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `❌ Withdraw <code>${wdId}</code> tidak ditemukan.`);
      return;
    }
    if (wd.refunded === true || wd.status === "rejected") {
      await sendTelegram(BOT_MAIN, ADMIN_CHAT_ID, `⚠️ Withdraw <code>${wdId}</code> sudah pernah ditolak & direfund.`);
      return;
    }

    const user = await fbGet(`users/${wd.uid}`);
    if (user) {
      const refundedBalance = (Number(user.balance) || 0) + (Number(wd.amount) || 0);
      await fbPatch(`users/${wd.uid}`, { balance: refundedBalance });
    }

    await fbPatch(`withdraws/${wdId}`, { status: "rejected", refunded: true, processedAt: Date.now() });
    await sendTelegram(
      BOT_MAIN,
      ADMIN_CHAT_ID,
      `🔄 Withdraw <code>${wdId}</code> ditolak & saldo sebesar <b>${formatRupiah(wd.amount)}</b> telah dikembalikan ke user.`
    );
  }
}

/* ==========================================================================
   TELEGRAM BOT 2 POLLING & LIVE CHAT ENGINE (/balas & DIRECT REPLY)
   ========================================================================== */
async function pollTelegramChat() {
  if (isPollingChat || !BOT_CHAT || BOT_CHAT.includes("MASUKKAN_TOKEN")) return;
  isPollingChat = true;

  try {
    const savedOffset = (await fbGet("botOffset/chat")) || 0;
    const res = await fetch(`https://api.telegram.org/bot${BOT_CHAT}/getUpdates?offset=${savedOffset}&timeout=1`);
    const data = await res.json();

    if (data.ok && Array.isArray(data.result) && data.result.length > 0) {
      for (const update of data.result) {
        const nextOffset = update.update_id + 1;
        await fbPatch("botOffset", { chat: nextOffset });

        const msg = update.message;
        if (!msg || !msg.text) continue;
        if (Number(msg.chat.id) !== Number(ADMIN_CHAT_ID)) continue;

        await executeBotChatReply(msg);
      }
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

  if (!targetUid || !replyContent) return;

  const user = await fbGet(`users/${targetUid}`);
  if (!user) {
    await sendTelegram(BOT_CHAT, ADMIN_CHAT_ID, `❌ User <code>${targetUid}</code> tidak ditemukan.`);
    return;
  }

  await fbPost(`chats/${targetUid}`, {
    sender: "admin",
    text: replyContent,
    timestamp: Date.now()
  });

  await sendTelegram(
    BOT_CHAT,
    ADMIN_CHAT_ID,
    `✅ Balasan terkirim ke <b>${escapeHtml(user.name)}</b> (<code>${targetUid}</code>).`
  );
}

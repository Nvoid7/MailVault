// ================= KONFIGURASI =================
const DB = "https://sender-d717d-default-rtdb.asia-southeast1.firebasedatabase.app";
const BOT_MAIN = "9165631176:AAEyGIXozAWKoVrMrnDv2ZjuK4OCm73nww8";
const BOT_CHAT = "9178421751:AAHKeN6qE5XhkEF16RUEMmdMOo4T9aBIiA4";
const ADMIN_CHAT_ID = 8884170164;
const RATE = 1500;
const MIN_WD = 20000;
const SESS_KEY = "mailvault_uid_v3";
// ===============================================

let me = null;
let cfg = { storeOpen: true, market1: true, market2: true };
let reports = [];
let wds = [];
let reqs = [];
let lists = {};
let chat = {};
let activeMarket = 1;
let syncing = false;
let botBusy = false;

const $ = (id) => document.getElementById(id);
const rp = (n) => "Rp " + (Number(n) || 0).toLocaleString("id-ID");
const esc = (s) =>
  String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const rid = (prefix) => prefix + "-" + Math.random().toString(36).slice(2, 8).toUpperCase();
const normIdent = (v) => {
  const s = String(v || "").trim().toLowerCase();
  return s.includes("@") ? s : s.replace(/\D/g, "");
};

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
}

async function fb(path, method = "GET", body = undefined) {
  const sep = path.includes("?") ? "&" : "?";
  const url = `${DB}/${path}${sep}t=${Date.now()}`;
  const res = await fetch(url, {
    method,
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (!res.ok) throw new Error("Firebase HTTP " + res.status);
  return res.json();
}

const fbGet = (p) => fb(p + ".json", "GET");
const fbPatch = (p, obj) => fb(p + ".json", "PATCH", obj);

async function tgSend(token, text) {
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: ADMIN_CHAT_ID, text, parse_mode: "HTML" })
    });
  } catch (e) {}
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(
      () => toast("Tersalin: " + (text.length > 28 ? text.slice(0, 28) + "..." : text)),
      () => fallbackCopy(text)
    );
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  ta.remove();
  toast("Tersalin!");
}

// ================= AUTH =================
function setAuthTab(tab) {
  const isLogin = tab === "login";
  $("form-login").classList.toggle("hidden", !isLogin);
  $("form-register").classList.toggle("hidden", isLogin);
  $("tab-login-btn").classList.toggle("active", isLogin);
  $("tab-reg-btn").classList.toggle("active", !isLogin);
}

async function findUserByIdent(ident) {
  const res = await fb(`users.json?orderBy="ident"&equalTo=${encodeURIComponent(JSON.stringify(ident))}`);
  if (res && Object.keys(res).length) return Object.values(res)[0];
  // Fallback scan jika index Firebase belum dibuat
  const all = await fbGet("users");
  if (!all) return null;
  return Object.values(all).find((u) => u && (u.ident === ident || u.email === ident || u.phone === ident)) || null;
}

async function doRegister(e) {
  e.preventDefault();
  const name = $("reg-name").value.trim();
  const ident = normIdent($("reg-id").value);
  const pass = $("reg-pass").value;
  if (!name || !ident) return toast("Nama dan Nomor HP/Email wajib diisi.");
  if (pass.length < 6) return toast("Password minimal 6 karakter.");

  const btn = $("btn-register");
  btn.disabled = true;
  btn.textContent = "Membuat Akun...";

  try {
    if (await findUserByIdent(ident)) {
      toast("Nomor HP atau Email sudah terdaftar.");
      return;
    }
    const uid = "USR-" + Date.now();
    const newUser = {
      id: uid,
      name,
      ident,
      email: ident.includes("@") ? ident : "",
      phone: ident.includes("@") ? "" : ident,
      password: pass,
      balance: 0,
      approvedItems: 0,
      totalEarnings: 0,
      bank: { type: "DANA", no: "", name: "" },
      createdAt: Date.now()
    };
    await fbPatch("users/" + uid, newUser);
    localStorage.setItem(SESS_KEY, uid);
    me = newUser;
    toast("Akun berhasil dibuat!");
    bootApp();
  } catch (err) {
    toast("Gagal mendaftar, periksa koneksi internet.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Create Account";
  }
}

async function doLogin(e) {
  e.preventDefault();
  const ident = normIdent($("login-id").value);
  const pass = $("login-pass").value;
  if (!ident || !pass) return toast("Isi Nomor HP/Email dan password.");

  const btn = $("btn-login");
  btn.disabled = true;
  btn.textContent = "Masuk...";

  try {
    const u = await findUserByIdent(ident);
    if (!u || (u.password !== pass && u.pass !== pass)) {
      toast("Akun atau password salah.");
      return;
    }
    localStorage.setItem(SESS_KEY, u.id);
    me = u;
    toast("Selamat datang, " + u.name);
    bootApp();
  } catch (err) {
    toast("Gagal masuk, periksa koneksi internet.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Sign In";
  }
}

function doLogout() {
  localStorage.removeItem(SESS_KEY);
  me = null;
  reports = [];
  wds = [];
  reqs = [];
  lists = {};
  chat = {};
  $("app-view").classList.add("hidden");
  $("auth-view").classList.remove("hidden");
}

// ================= NAVIGATION & HELPERS =================
function goTab(tab) {
  ["home", "sell", "withdraw", "chat", "profile"].forEach((t) => {
    $("view-" + t).classList.toggle("hidden", t !== tab);
  });
  document.querySelectorAll(".nav-item").forEach((el) => {
    el.classList.toggle("active", el.dataset.tab === tab);
  });
  window.scrollTo(0, 0);
  render();
  if (tab === "chat") scrollChat();
  syncAll(false);
}

function isMarketOpen(num) {
  return cfg.storeOpen !== false && cfg["market" + num] !== false;
}

function pickMarket(num) {
  if (!isMarketOpen(num)) return toast(`Market ${num} sedang tutup.`);
  activeMarket = num;
  render();
}

function changeQty(delta) {
  const el = $("req-qty");
  const val = Math.min(100, Math.max(1, (parseInt(el.value || "1", 10) + delta)));
  el.value = val;
  updateEst();
}

function setQty(val) {
  $("req-qty").value = val;
  updateEst();
}

function updateEst() {
  const q = Math.min(100, Math.max(1, parseInt($("req-qty").value || "1", 10)));
  $("est-text").textContent = rp(q * RATE);
}

function countDepLines() {
  const lines = $("dep-input").value.split("\n").map((s) => s.trim()).filter(Boolean);
  $("dep-count").textContent = lines.length + " akun";
}

function setWd(v) { $("wd-amount").value = v; }
function setWdMax() { $("wd-amount").value = Number(me.balance || 0); }

// ================= RENDER UI =================
function render() {
  if (!me) return;
  $("hdr-user").textContent = me.name;

  // Store status
  const open = cfg.storeOpen !== false;
  const topBadge = $("badge-store");
  const heroPill = $("hero-pill");
  const closedBanner = $("closed-banner");

  if (open) {
    topBadge.textContent = "OPEN";
    topBadge.className = "badge b-green";
    heroPill.textContent = "Market Open";
    closedBanner.classList.add("hidden");
  } else {
    topBadge.textContent = "CLOSED";
    topBadge.className = "badge b-red";
    heroPill.textContent = "Market Closed";
    closedBanner.classList.remove("hidden");
  }

  // Stats
  const cnt = { pending: 0, checked: 0, accepted: 0, rejected: 0 };
  reports.forEach((r) => {
    if (cnt[r.status] != null) cnt[r.status] += Number(r.count || 0);
  });

  $("val-balance").textContent = rp(me.balance);
  $("wd-balance").textContent = rp(me.balance);
  $("val-accepted").textContent = Number(me.approvedItems || cnt.accepted || 0).toLocaleString("id-ID");
  $("val-earnings").textContent = rp(me.totalEarnings || cnt.accepted * RATE);
  $("val-batches").textContent = reports.length + " batch";
  $("cnt-pending").textContent = cnt.pending;
  $("cnt-checked").textContent = cnt.checked;
  $("cnt-accepted").textContent = cnt.accepted;
  $("cnt-rejected").textContent = cnt.rejected;

  // Markets list
  const mData = [
    { num: 1, title: "Market 1 — Email Ditentukan", sub: "Request kuota, alamat & password disiapkan", on: isMarketOpen(1) },
    { num: 2, title: "Market 2 — Email Bebas", sub: "Buat Gmail bebas (≤ 2008) & langsung setor", on: isMarketOpen(2) }
  ];

  $("home-markets").innerHTML = mData
    .map(
      (m) => `
      <div class="hist-row">
        <div>
          <div class="text-xs font-bold">${m.title}</div>
          <div class="text-2xs muted">${m.sub}</div>
        </div>
        <span class="badge ${m.on ? "b-on" : "b-off"}">${m.on ? "ON" : "OFF"}</span>
      </div>`
    )
    .join("");

  if (!isMarketOpen(activeMarket)) {
    if (isMarketOpen(1)) activeMarket = 1;
    else if (isMarketOpen(2)) activeMarket = 2;
  }

  $("sell-markets").innerHTML = mData
    .map(
      (m) => `
      <button type="button" class="market-btn ${activeMarket === m.num && m.on ? "selected" : ""}" ${!m.on ? "disabled" : ""} onclick="pickMarket(${m.num})">
        <div>
          <div class="text-xs font-bold">${m.title}</div>
          <div class="text-2xs muted">${m.sub}</div>
        </div>
        <span class="badge ${m.on ? "b-on" : "b-off"}">${m.on ? "ON" : "OFF"}</span>
      </button>`
    )
    .join("");

  const isM1 = activeMarket === 1;
  $("m1-section").classList.toggle("hidden", !isM1);
  $("m2-section").classList.toggle("hidden", isM1);
  $("dep-title").textContent = isM1 ? "3. Setor Akun Gmail (Market 1)" : "Setor Akun Gmail Bebas (Market 2)";
  $("btn-req-quota").disabled = !isMarketOpen(1);
  $("btn-submit-dep").disabled = !isMarketOpen(activeMarket);

  // Assigned Email Lists (Market 1)
  renderAssignedLists();

  // Deposit History
  $("dep-history").innerHTML = !reports.length
    ? `<div class="empty">Belum ada riwayat setoran.</div>`
    : reports
        .map(
          (r) => `
        <div class="hist-row">
          <div>
            <div class="text-xs font-bold">Market ${r.channel || 1} <span class="mono text-2xs muted">${esc(r.id)}</span></div>
            <div class="text-2xs muted">${r.count} akun • ${rp(r.count * RATE)} • ${new Date(r.createdAt).toLocaleString("id-ID")}</div>
          </div>
          <span class="badge b-${esc(r.status)}">${esc(r.status)}</span>
        </div>`
        )
        .join("");

  // Withdraw History
  $("wd-history").innerHTML = !wds.length
    ? `<div class="empty">Belum ada riwayat penarikan.</div>`
    : wds
        .map(
          (w) => `
        <div class="hist-row">
          <div>
            <div class="text-xs font-bold">${rp(w.amount)} • ${esc(w.bank)}</div>
            <div class="text-2xs muted">${esc(w.no)} (${esc(w.holder)}) • ${esc(w.id)}</div>
          </div>
          <span class="badge b-${esc(w.status)}">${esc(w.status)}</span>
        </div>`
        )
        .join("");

  // Profile info
  $("prof-id").textContent = me.id;
  $("prof-title").textContent = me.name;
  $("prof-subtitle").textContent = [me.email, me.phone].filter(Boolean).join(" • ") || me.ident;
}

function renderAssignedLists() {
  const box = $("lists-container");
  if (!reqs.length) {
    box.innerHTML = `<div class="empty">Belum ada daftar email aktif. Ajukan jumlah di atas untuk mendapatkan list Gmail.</div>`;
    return;
  }

  box.innerHTML = reqs
    .map((rq) => {
      const l = lists[rq.id];
      if (rq.status === "rejected") {
        return `
          <div class="cred-block" style="border-color: rgba(239,68,68,0.45);">
            <div class="row sp">
              <span class="mono text-xs font-bold">${esc(rq.id)}</span>
              <span class="badge b-rejected">REJECTED</span>
            </div>
            <div class="text-xs text-red" style="margin-top: 6px;">Request kuota (${rq.qty} akun) ditolak admin. Silakan ajukan request baru.</div>
          </div>`;
      }

      if (!l || !Array.isArray(l.items) || !l.items.length) {
        return `
          <div class="cred-block">
            <div class="row sp">
              <span class="mono text-xs font-bold">${esc(rq.id)}</span>
              <span class="badge b-pending">MENUNGGU ADMIN</span>
            </div>
            <div class="text-2xs muted" style="margin-top: 6px;">Permintaan <strong>${rq.qty} akun</strong> sedang diproses admin...</div>
          </div>`;
      }

      const itemsHtml = l.items
        .map((raw, idx) => {
          const line = String(raw || "").trim();
          const slashIdx = line.indexOf("/");
          if (slashIdx > -1) {
            const em = line.slice(0, slashIdx).trim();
            const pw = line.slice(slashIdx + 1).trim();
            return `
              <div class="cred-item">
                <div class="cred-line" style="margin-bottom: 6px;">
                  <span class="mono text-xs text-accent">${idx + 1}. ${esc(em)}</span>
                  <button type="button" class="btn btn-ghost btn-sm" onclick="copyText('${esc(em)}')">Copy Email</button>
                </div>
                <div class="cred-line">
                  <span class="mono text-xs text-green font-bold">Pass: ${esc(pw)}</span>
                  <button type="button" class="btn btn-ghost btn-sm" onclick="copyText('${esc(pw)}')">Copy Pass</button>
                </div>
              </div>`;
          }
          return `
            <div class="cred-item cred-line">
              <span class="mono text-xs text-accent">${idx + 1}. ${esc(line)}</span>
              <button type="button" class="btn btn-ghost btn-sm" onclick="copyText('${esc(line)}')">Copy Email</button>
            </div>`;
        })
        .join("");

      return `
        <div class="cred-block">
          <div class="row sp" style="margin-bottom: 8px;">
            <div>
              <span class="mono text-xs font-bold">${esc(rq.id)}</span>
              <span class="badge b-sent" style="margin-left: 6px;">${l.items.length} AKUN</span>
            </div>
            <div class="row" style="gap: 6px;">
              <button type="button" class="btn btn-ghost btn-sm" onclick="copyListAll('${esc(rq.id)}')">Copy All</button>
              <button type="button" class="btn btn-primary btn-sm" onclick="fillDepositFromList('${esc(rq.id)}')">Isi Setoran</button>
            </div>
          </div>
          ${
            l.note
              ? `<div class="banner-info" style="margin-bottom: 8px; padding: 9px 10px;">
                  <div class="text-2xs font-bold">🔑 ATURAN PASSWORD WAJIB</div>
                  <div class="text-xs">${esc(l.note)}</div>
                </div>`
              : ""
          }
          ${itemsHtml}
        </div>`;
    })
    .join("");
}

function renderChat() {
  const arr = Object.values(chat || {}).sort((a, b) => (a.ts || 0) - (b.ts || 0));
  const box = $("chat-list");
  const sig = arr.length + ":" + (arr.length ? arr[arr.length - 1].ts : 0);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;

  box.innerHTML = !arr.length
    ? `<div class="empty" style="margin: auto;">Tulis pesan jika ada kendala request, setoran, atau penarikan.</div>`
    : arr
        .map(
          (m) => `
        <div style="display: flex; flex-direction: column; align-items: ${m.from === "admin" ? "flex-start" : "flex-end"};">
          <div class="msg ${m.from === "admin" ? "a" : "u"}">${esc(m.text)}</div>
          <div class="msg-meta">${m.from === "admin" ? "Admin" : "Kamu"} • ${new Date(m.ts).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}</div>
        </div>`
        )
        .join("");
  scrollChat();
}

function scrollChat() {
  const box = $("chat-list");
  if (box) box.scrollTop = box.scrollHeight;
}

function copyListAll(reqId) {
  const l = lists[reqId];
  if (!l || !l.items) return;
  copyText(l.items.join("\n"));
}

function fillDepositFromList(reqId) {
  const l = lists[reqId];
  if (!l || !l.items) return;
  const box = $("dep-input");
  box.value = l.items.join("\n");
  countDepLines();
  box.scrollIntoView({ behavior: "smooth", block: "center" });
  toast("Daftar akun diisi ke form setoran!");
}

// ================= USER ACTIONS =================
async function requestQuota() {
  if (!isMarketOpen(1)) return toast("Market 1 sedang tutup.");
  const q = Math.min(100, Math.max(1, parseInt($("req-qty").value || "0", 10)));
  if (q < 1) return toast("Masukkan jumlah valid.");

  const btn = $("btn-req-quota");
  btn.disabled = true;

  try {
    const id = rid("REQ");
    await fbPatch("requests/" + id, {
      id,
      uid: me.id,
      name: me.name,
      qty: q,
      status: "pending",
      createdAt: Date.now()
    });

    await tgSend(
      BOT_MAIN,
      `📥 <b>REQUEST KUOTA MARKET 1</b>\n` +
        `ID: <code>${id}</code>\n` +
        `User: ${esc(me.name)} (<code>${me.id}</code>)\n` +
        `Jumlah: <b>${q} akun</b> (${rp(q * RATE)})\n\n` +
        `Balas dengan:\n<code>/kirim ${id}\nemail1@gmail.com/password</code>\natau <code>/tolak ${id}</code>`
    );

    toast("Request " + id + " terkirim!");
    await syncAll(false);
  } catch (e) {
    toast("Gagal mengirim request.");
  } finally {
    btn.disabled = !isMarketOpen(1);
  }
}

async function submitDeposit() {
  if (!isMarketOpen(activeMarket)) return toast(`Market ${activeMarket} sedang tutup.`);
  const lines = $("dep-input")
    .value.split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length) return toast("Masukkan minimal 1 akun Gmail.");

  const btn = $("btn-submit-dep");
  btn.disabled = true;

  try {
    const id = rid("DEP");
    await fbPatch("reports/" + id, {
      id,
      uid: me.id,
      name: me.name,
      channel: activeMarket,
      items: lines,
      count: lines.length,
      status: "pending",
      credited: false,
      createdAt: Date.now()
    });

    await tgSend(
      BOT_MAIN,
      `📦 <b>SETORAN GMAIL (Market ${activeMarket})</b>\n` +
        `ID: <code>${id}</code>\n` +
        `User: ${esc(me.name)} (<code>${me.id}</code>)\n` +
        `Jumlah: <b>${lines.length} akun</b> (${rp(lines.length * RATE)})\n\n` +
        `<pre>${esc(lines.slice(0, 40).join("\n"))}${lines.length > 40 ? "\n..." : ""}</pre>\n\n` +
        `• <code>/check ${id}</code>\n• <code>/acc ${id}</code>\n• <code>/reject ${id}</code>`
    );

    $("dep-input").value = "";
    countDepLines();
    toast(`${lines.length} akun berhasil disetor (${id})!`);
    await syncAll(false);
  } catch (e) {
    toast("Gagal menyetor akun.");
  } finally {
    btn.disabled = !isMarketOpen(activeMarket);
  }
}

async function savePayout() {
  const bank = {
    type: $("wd-method").value,
    no: $("wd-number").value.trim(),
    name: $("wd-holder").value.trim()
  };
  if (!bank.no || !bank.name) return toast("Lengkapi nomor tujuan dan atas nama.");

  try {
    await fbPatch("users/" + me.id, { bank });
    me.bank = bank;
    toast("Rekening pencairan disimpan!");
  } catch (e) {
    toast("Gagal menyimpan rekening.");
  }
}

async function submitWithdraw() {
  const bank = {
    type: $("wd-method").value,
    no: $("wd-number").value.trim(),
    name: $("wd-holder").value.trim()
  };
  const amt = parseInt($("wd-amount").value || "0", 10);

  if (!bank.no || !bank.name) return toast("Isi dan simpan rekening pencairan dulu.");
  if (amt < MIN_WD) return toast("Minimal penarikan " + rp(MIN_WD) + ".");

  try {
    const curBal = Number((await fbGet("users/" + me.id + "/balance")) || 0);
    if (amt > curBal) return toast("Saldo tidak mencukupi.");

    const id = rid("WD");
    await fbPatch("users/" + me.id, { balance: curBal - amt, bank });
    me.balance = curBal - amt;
  
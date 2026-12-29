// Shared helpers for all pages: API calls, phone login dialog, formatting.

export async function api(method, path, body, headers = {}) {
  const res = await fetch(path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || `Ошибка ${res.status}`);
    err.status = res.status;
    err.code = data.error;
    throw err;
  }
  return data;
}

export const rub = (kopecks) => (kopecks / 100).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + " ₽";
export const toKopecks = (rubles) => Math.round(Number(String(rubles).replace(",", ".")) * 100);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const $ = (sel, root = document) => root.querySelector(sel);

export const WEEKDAYS = ["", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

export function hhmm(min) {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}
export const minutesOf = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);

export function addDays(date, n) {
  const d = new Date(Date.parse(date) + n * 86400000);
  return d.toISOString().slice(0, 10);
}

export function dayTitle(date) {
  return new Date(date + "T12:00:00Z").toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}

export function toast(text, kind = "ok") {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 3500);
}

// Modal dialog from HTML. Returns { el, close }.
export function modal(html) {
  const wrap = document.createElement("div");
  wrap.className = "modal-wrap";
  wrap.innerHTML = `<div class="modal">${html}</div>`;
  const close = () => wrap.remove();
  wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target.closest("[data-close]")) close(); });
  document.body.append(wrap);
  wrap.querySelector("input, select, button")?.focus();
  return { el: wrap, close };
}

export async function currentUser() {
  return (await api("GET", "/api/auth/me")).user;
}

// Phone + code 0000. Resolves with the user when logged in.
export function loginDialog(title = "Вход по номеру телефона") {
  return new Promise((resolve) => {
    const m = modal(`
      <h3>${esc(title)}</h3>
      <form class="stack" id="step1">
        <label>Телефон<input name="phone" type="tel" placeholder="+7 900 000-00-01" required autocomplete="tel"></label>
        <label>Имя (для новых)<input name="name" placeholder="Как к вам обращаться"></label>
        <button class="primary">Получить код</button>
      </form>
      <form class="stack hidden" id="step2">
        <p class="muted" id="hint"></p>
        <label>Код из SMS<input name="code" inputmode="numeric" maxlength="4" required></label>
        <button class="primary">Войти</button>
      </form>`);
    const s1 = m.el.querySelector("#step1");
    const s2 = m.el.querySelector("#step2");
    let phone = "", name = "";
    s1.onsubmit = async (e) => {
      e.preventDefault();
      try {
        phone = s1.phone.value; name = s1.name.value;
        const r = await api("POST", "/api/auth/code", { phone });
        m.el.querySelector("#hint").textContent = `Код отправлен на ${r.phone}. ${r.hint}`;
        s1.classList.add("hidden"); s2.classList.remove("hidden"); s2.code.focus();
      } catch (err) { toast(err.message, "err"); }
    };
    s2.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const { user } = await api("POST", "/api/auth/verify", { phone, code: s2.code.value, name });
        m.close();
        resolve(user);
      } catch (err) { toast(err.message, "err"); }
    };
  });
}

export async function logout() {
  await api("POST", "/api/auth/logout", {});
  location.href = "/";
}

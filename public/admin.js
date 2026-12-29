// Admin of one business: calendar, halls and hours, tariffs, integrations, analytics.

import { api, esc, rub, toKopecks, hhmm, addDays, dayTitle, modal, toast, currentUser, loginDialog, logout, WEEKDAYS, $ } from "/api.js";
import { renderDay, durationsFrom, durationLabel } from "/calendar.js";

const params = new URLSearchParams(location.search);
const bid = params.get("b");
const B = `/api/businesses/${bid}`;
const STATUS = { confirmed: "Подтверждена", pending: "Ожидает", paid: "Оплачена", completed: "Завершена", cancelled: "Отменена" };
let business;
let date = new Date().toISOString().slice(0, 10);

const tabs = { calendar, halls, tariffs, integrations, analytics };

async function open(name) {
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  history.replaceState(null, "", `?b=${bid}&tab=${name}`);
  try { await tabs[name]($("#tab")); } catch (err) { toast(err.message, "err"); }
}

// ---------- Calendar ----------
async function calendar(root) {
  root.innerHTML = `
    <div class="daybar">
      <button id="prev">←</button><button id="today">Сегодня</button><button id="next">→</button>
      <span class="title" id="dayTitle"></span>
      <input type="date" id="date">
      <span class="spacer" style="flex:1"></span>
      <span class="muted">Нажмите на свободное время, чтобы создать бронь, или на бронь, чтобы изменить</span>
    </div>
    <div id="cal"></div>`;
  const load = async () => {
    const day = await api("GET", `${B}/calendar?date=${date}`);
    $("#dayTitle").textContent = dayTitle(date);
    $("#date").value = date;
    renderDay($("#cal"), day, {
      onFree: (hall, start) => createDialog(day, hall, start, load),
      onBooking: (b) => bookingDialog(day, b, load),
      label: (b) => `<span><b>${b.start_at.slice(11)}–${b.end_at.slice(11)}</b> ${esc(b.client_name || b.client_phone)}</span>
        <small>${rub(b.price)} · ${STATUS[b.status]}</small>`,
    });
  };
  $("#prev").onclick = () => { date = addDays(date, -1); load(); };
  $("#next").onclick = () => { date = addDays(date, 1); load(); };
  $("#today").onclick = () => { date = new Date().toISOString().slice(0, 10); load(); };
  $("#date").onchange = (e) => { date = e.target.value; load(); };
  await load();
}

function priceBox(m) {
  return async (body) => {
    try {
      const q = await api("POST", `${B}/quote`, body);
      m.el.querySelector(".price").textContent = rub(q.total);
      m.el.querySelector(".lines").innerHTML = q.lines.map((l) => `<li>${l.from.slice(11)}–${l.to.slice(11)} ${esc(l.tariff)} (${rub(l.rate)}/ч): ${rub(l.amount)}</li>`).join("")
        + (q.discount ? `<li>Скидка за длительность ${q.discountPercent}%: −${rub(q.discount)}</li>` : "");
    } catch (err) { m.el.querySelector(".price").textContent = err.message; }
  };
}

function createDialog(day, hall, start, reload) {
  const options = durationsFrom(day, hall, start);
  const m = modal(`
    <h3>Новая бронь: ${esc(hall.name)}, ${hhmm(start)}</h3>
    <form class="stack">
      <label>Продолжительность<select name="d">${options.map((d) => `<option value="${d}">${durationLabel(d)}</option>`).join("")}</select></label>
      <label>Телефон клиента<input name="phone" type="tel" required placeholder="+7 900 000-00-02"></label>
      <label>Имя клиента<input name="name"></label>
      <label>Комментарий<input name="comment"></label>
      <div><div class="price">…</div><ul class="lines"></ul></div>
      <div class="row"><button class="primary">Создать</button><button type="button" data-close>Отмена</button></div>
    </form>`);
  const f = m.el.querySelector("form");
  const times = () => ({ hall_id: hall.id, start: `${day.date}T${hhmm(start)}`, end: `${day.date}T${hhmm(start + +f.d.value)}` });
  const reprice = priceBox(m);
  f.d.onchange = () => reprice(times());
  reprice(times());
  const key = crypto.randomUUID();
  f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("POST", `${B}/bookings`, { ...times(), client_phone: f.phone.value, client_name: f.name.value, comment: f.comment.value }, { "idempotency-key": key });
      m.close(); toast("Бронь создана"); reload();
    } catch (err) { toast(err.message, "err"); }
  };
}

function bookingDialog(day, b, reload) {
  const hallOptions = day.halls.map((h) => `<option value="${h.id}" ${h.id === b.hall_id ? "selected" : ""}>${esc(h.name)}</option>`).join("");
  const m = modal(`
    <h3>Бронь ${b.start_at.slice(11)}–${b.end_at.slice(11)}</h3>
    <p>${esc(b.client_name)} ${esc(b.client_phone)}<br><span class="muted">${esc(b.comment)}</span></p>
    <p><span class="pill ${b.status}">${STATUS[b.status]}</span> · ${rub(b.price)} · источник: ${esc(b.source)}</p>
    <form class="stack">
      <b>Перенести</b>
      <div class="row">
        <label>Зал<select name="hall">${hallOptions}</select></label>
        <label>Дата<input type="date" name="date" value="${b.start_at.slice(0, 10)}"></label>
      </div>
      <div class="row">
        <label>Начало<input type="time" step="1800" name="start" value="${b.start_at.slice(11)}"></label>
        <label>Конец<input type="time" step="1800" name="end" value="${b.end_at.slice(11)}"></label>
      </div>
      <div><div class="price">${rub(b.price)}</div><ul class="lines"></ul></div>
      <div class="row">
        <button class="primary">Сохранить перенос</button>
        <select name="status">${Object.entries(STATUS).filter(([k]) => k !== "cancelled").map(([k, v]) => `<option value="${k}" ${k === b.status ? "selected" : ""}>${v}</option>`).join("")}</select>
        <button type="button" id="setStatus">Статус</button>
        <button type="button" class="danger" id="cancel">Отменить бронь</button>
      </div>
    </form>`);
  const f = m.el.querySelector("form");
  const target = () => ({ hall_id: f.hall.value, start: `${f.date.value}T${f.start.value}`, end: `${f.date.value}T${f.end.value}` });
  const reprice = priceBox(m);
  for (const name of ["hall", "date", "start", "end"]) f[name].onchange = () => reprice(target());
  const done = (text) => { m.close(); toast(text); reload(); };
  f.onsubmit = async (e) => {
    e.preventDefault();
    try { await api("PATCH", `${B}/bookings/${b.id}`, { ...target(), version: b.version }); done("Бронь перенесена"); }
    catch (err) { toast(err.message, "err"); }
  };
  m.el.querySelector("#setStatus").onclick = async () => {
    try { await api("PATCH", `${B}/bookings/${b.id}`, { status: f.status.value }); done("Статус изменён"); }
    catch (err) { toast(err.message, "err"); }
  };
  m.el.querySelector("#cancel").onclick = async () => {
    if (!confirm("Отменить бронь? Время освободится.")) return;
    try { await api("POST", `${B}/bookings/${b.id}/cancel`, {}); done("Бронь отменена"); }
    catch (err) { toast(err.message, "err"); }
  };
}

// ---------- Halls ----------
async function halls(root) {
  const list = await api("GET", `${B}/halls`);
  root.innerHTML = `
    ${list.map((h) => `
      <div class="card row">
        <div style="flex:1"><b>${esc(h.name)}</b> ${h.active ? "" : '<span class="pill">скрыт</span>'}<br>
          <span class="muted">${esc(h.description)} · базовая цена ${rub(h.base_price_per_hour)}/ч</span><br>
          <span class="muted">${summarizeHours(h.hours)}</span></div>
        <button data-edit="${h.id}">Изменить</button>
      </div>`).join("") || `<p class="muted">Залов пока нет.</p>`}
    <button class="primary" id="add">+ Добавить зал</button>`;
  $("#add").onclick = () => hallDialog(null, () => halls(root));
  root.querySelectorAll("[data-edit]").forEach((btn) => btn.onclick = () => hallDialog(list.find((h) => h.id === btn.dataset.edit), () => halls(root)));
}

function summarizeHours(hours) {
  if (!hours.length) return "часы не заданы";
  return [1, 2, 3, 4, 5, 6, 7].map((d) => {
    const x = hours.filter((h) => h.weekday === d);
    return `${WEEKDAYS[d]} ${x.length ? x.map((h) => `${h.open_time}–${h.close_time}`).join(", ") : "выходной"}`;
  }).join(" · ");
}

function hallDialog(hall, reload) {
  const hoursOf = (d) => hall?.hours.find((h) => h.weekday === d) ?? (hall ? null : { open_time: "09:00", close_time: "23:00" });
  const m = modal(`
    <h3>${hall ? "Зал: " + esc(hall.name) : "Новый зал"}</h3>
    <form class="stack">
      <label>Название<input name="name" required value="${esc(hall?.name ?? "")}"></label>
      <label>Описание<input name="description" value="${esc(hall?.description ?? "")}" placeholder="Площадь, оборудование"></label>
      <label>Базовая цена, ₽ в час (если тариф не задан)<input name="price" type="number" min="0" value="${hall ? hall.base_price_per_hour / 100 : 1500}"></label>
      <b>Часы работы</b>
      <div class="hours-grid">
        ${[1, 2, 3, 4, 5, 6, 7].map((d) => {
          const h = hoursOf(d);
          return `<span>${WEEKDAYS[d]}</span>
            <input type="time" step="1800" name="o${d}" value="${h?.open_time ?? "09:00"}">
            <input type="time" step="1800" name="c${d}" value="${h?.close_time === "24:00" ? "23:59" : h?.close_time ?? "23:00"}">
            <input type="checkbox" name="on${d}" ${h ? "checked" : ""} title="Работает">`;
        }).join("")}
      </div>
      ${hall ? `<label class="row" style="flex-direction:row"><input type="checkbox" name="active" ${hall.active ? "checked" : ""}> Доступен для брони</label>` : ""}
      <div class="row"><button class="primary">Сохранить</button><button type="button" data-close>Отмена</button></div>
    </form>`);
  const f = m.el.querySelector("form");
  f.onsubmit = async (e) => {
    e.preventDefault();
    const hours = [1, 2, 3, 4, 5, 6, 7].filter((d) => f[`on${d}`].checked)
      .map((d) => ({ weekday: d, open_time: f[`o${d}`].value, close_time: f[`c${d}`].value === "23:59" ? "24:00" : f[`c${d}`].value }));
    const body = { name: f.name.value, description: f.description.value, base_price_per_hour: toKopecks(f.price.value), hours };
    if (hall) body.active = f.active.checked;
    try {
      await api(hall ? "PATCH" : "POST", hall ? `${B}/halls/${hall.id}` : `${B}/halls`, body);
      m.close(); toast("Сохранено"); reload();
    } catch (err) { toast(err.message, "err"); }
  };
}

// ---------- Tariffs ----------
async function tariffs(root) {
  const [list, discounts, hallList] = await Promise.all([api("GET", `${B}/tariffs`), api("GET", `${B}/discounts`), api("GET", `${B}/halls`)]);
  const hallName = (id) => (id ? hallList.find((h) => h.id === id)?.name ?? "?" : "Все залы");
  root.innerHTML = `
    <div class="card">
      <h3>Цена за час</h3>
      <p class="muted">Своя цена для зала важнее общей, более узкий интервал важнее широкого. Время без тарифа считается по базовой цене зала.
        Бронь через несколько интервалов считается по частям.</p>
      <table><tr><th>Название</th><th>Зал</th><th>Дни</th><th>Время</th><th>₽/час</th><th></th></tr>
      ${list.map((t) => `<tr><td>${esc(t.name)}</td><td>${esc(hallName(t.hall_id))}</td>
        <td>${t.weekdays.split(",").map((d) => WEEKDAYS[d]).join(" ")}</td><td>${t.from_time}–${t.to_time}</td>
        <td>${rub(t.price_per_hour)}</td><td><button class="link danger" data-del="${t.id}">удалить</button></td></tr>`).join("")}
      </table>
      <form class="row" id="addTariff" style="margin-top:12px">
        <input name="name" placeholder="Название" style="width:150px">
        <select name="hall"><option value="">Все залы</option>${hallList.map((h) => `<option value="${h.id}">${esc(h.name)}</option>`).join("")}</select>
        <span class="row">${[1, 2, 3, 4, 5, 6, 7].map((d) => `<label style="flex-direction:row;gap:2px"><input type="checkbox" name="d${d}" ${d <= 5 ? "checked" : ""}>${WEEKDAYS[d]}</label>`).join("")}</span>
        <input type="time" name="from" value="09:00" step="1800"> – <input type="time" name="to" value="17:00" step="1800">
        <input type="number" name="price" placeholder="₽/час" min="0" required style="width:100px">
        <button class="primary">Добавить</button>
      </form>
    </div>
    <div class="card">
      <h3>Скидка за длительность</h3>
      <table><tr><th>От</th><th>Скидка</th><th>Зал</th><th></th></tr>
      ${discounts.map((d) => `<tr><td>${durationLabel(d.min_minutes)}</td><td>${d.percent}%</td><td>${esc(hallName(d.hall_id))}</td>
        <td><button class="link danger" data-deldisc="${d.id}">удалить</button></td></tr>`).join("")}
      </table>
      <form class="row" id="addDiscount" style="margin-top:12px">
        <label style="flex-direction:row;align-items:center;gap:6px">От <input type="number" name="hours" min="0.5" step="0.5" value="3" style="width:70px"> ч</label>
        <label style="flex-direction:row;align-items:center;gap:6px">скидка <input type="number" name="percent" min="1" max="100" value="10" style="width:70px"> %</label>
        <button class="primary">Добавить</button>
      </form>
    </div>`;
  const reload = () => tariffs(root);
  root.querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => { await api("DELETE", `${B}/tariffs/${b.dataset.del}`); reload(); });
  root.querySelectorAll("[data-deldisc]").forEach((b) => b.onclick = async () => { await api("DELETE", `${B}/discounts/${b.dataset.deldisc}`); reload(); });
  $("#addTariff").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const weekdays = [1, 2, 3, 4, 5, 6, 7].filter((d) => f[`d${d}`].checked).join(",");
    try {
      await api("POST", `${B}/tariffs`, {
        name: f.name.value, hall_id: f.hall.value || null, weekdays, from_time: f.from.value,
        to_time: f.to.value === "23:59" || f.to.value === "00:00" ? "24:00" : f.to.value, price_per_hour: toKopecks(f.price.value),
      });
      reload();
    } catch (err) { toast(err.message, "err"); }
  };
  $("#addDiscount").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("POST", `${B}/discounts`, { min_minutes: Math.round(e.target.hours.value * 60), percent: +e.target.percent.value }); reload(); }
    catch (err) { toast(err.message, "err"); }
  };
}

// ---------- Integrations ----------
async function integrations(root) {
  const [data, mock] = await Promise.all([api("GET", `${B}/integrations`), api("GET", `${B}/mock-crm`)]);
  const hasMock = data.endpoints.some((e) => e.active && e.url.includes("/mock-crm/"));
  root.innerHTML = `
    <div class="card">
      <h3>Исходящие webhooks</h3>
      <p class="muted">События booking.created, booking.updated, booking.cancelled. Подпись: заголовок X-Signature = sha256 HMAC тела,
        X-Event-Id одинаковый при повторах. Ошибка или таймаут: до 6 попыток с растущей паузой.</p>
      ${data.endpoints.filter((e) => e.active).map((e) => `<p><code>${esc(e.url)}</code> секрет <code>${esc(e.secret)}</code>
        <button class="link danger" data-off="${e.id}">отключить</button></p>`).join("") || '<p class="muted">Нет подключений.</p>'}
      <form class="row" id="addEndpoint">
        <input name="url" placeholder="https://example.com/webhook" style="flex:1">
        <button>Добавить адрес</button>
        ${hasMock ? "" : '<button type="button" class="primary" id="addMock">Подключить демо-CRM</button>'}
      </form>
    </div>
    <div class="card">
      <h3>Входящие события</h3>
      <p class="muted">POST <code>${esc(data.inbound.url)}</code>, секрет <code>${esc(data.inbound.secret)}</code>.
        Типы: booking.status_changed {booking_id, status}, booking.cancelled {booking_id}. Повтор с тем же X-Event-Id ничего не меняет.</p>
    </div>
    ${hasMock ? `
    <div class="card">
      <h3>Демо-CRM (вместо amoCRM)</h3>
      <div class="row">
        <label style="flex-direction:row;gap:6px"><input type="checkbox" id="flaky" ${mock.flaky ? "checked" : ""}> Сбоить (2 из 3 запросов: ошибка 503), чтобы увидеть повторы</label>
      </div>
      <form class="row" id="send" style="margin-top:10px">
        <input name="booking" placeholder="ID брони" style="flex:1" value="${esc(mock.events[0]?.data?.booking?.id ?? "")}">
        <select name="type"><option value="booking.status_changed">Изменить статус</option><option value="booking.cancelled">Отменить</option></select>
        <select name="status"><option value="paid">paid</option><option value="confirmed">confirmed</option><option value="pending">pending</option><option value="completed">completed</option></select>
        <button class="primary">Отправить из CRM</button>
        <button type="button" id="repeat">Повторить последнее</button>
      </form>
      <h4>CRM получила</h4>
      <table><tr><th>Событие</th><th>Бронь</th><th>Раз пришло</th><th>Когда</th></tr>
      ${mock.events.map((e) => `<tr><td>${esc(e.type)}</td><td><code>${esc(e.data?.booking?.id?.slice(0, 8))}</code> ${esc(e.data?.booking?.start ?? "")} ${esc(e.data?.booking?.status ?? "")}</td>
        <td>${e.times}${e.times > 1 ? " (повтор отброшен)" : ""}</td><td>${new Date(e.receivedAt).toLocaleTimeString("ru-RU")}</td></tr>`).join("")}
      </table>
      <h4>CRM отправила</h4>
      <table><tr><th>Событие</th><th>Ответ</th></tr>
      ${mock.sent.map((s) => `<tr><td>${esc(s.type)} ${esc(s.status ?? "")}</td><td>${s.httpStatus} ${esc(JSON.stringify(s.answer))}</td></tr>`).join("")}
      </table>
    </div>` : ""}
    <div class="card">
      <h3>Журнал отправок <button class="link" id="refresh">обновить</button></h3>
      <table><tr><th>Событие</th><th>Статус</th><th>Попыток</th><th>Ошибка</th><th></th></tr>
      ${data.deliveries.map((d) => `<tr><td>${esc(d.type)}<br><small class="muted">${esc(d.created_at)}</small></td>
        <td><span class="pill ${d.status}">${d.status}</span></td><td>${d.attempts}</td><td>${esc(d.last_error)}</td>
        <td>${d.status === "failed" ? `<button class="link" data-retry="${d.id}">отправить снова</button>` : ""}</td></tr>`).join("")}
      </table>
    </div>`;
  const reload = () => integrations(root);
  $("#refresh").onclick = reload;
  $("#addEndpoint").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("POST", `${B}/integrations/endpoints`, { url: e.target.url.value }); reload(); } catch (err) { toast(err.message, "err"); }
  };
  $("#addMock")?.addEventListener("click", async () => { await api("POST", `${B}/integrations/endpoints`, { mock: true }); reload(); });
  root.querySelectorAll("[data-off]").forEach((b) => b.onclick = async () => { await api("DELETE", `${B}/integrations/endpoints/${b.dataset.off}`); reload(); });
  root.querySelectorAll("[data-retry]").forEach((b) => b.onclick = async () => { await api("POST", `${B}/integrations/deliveries/${b.dataset.retry}/retry`, {}); setTimeout(reload, 1500); });
  $("#flaky")?.addEventListener("change", async (e) => { await api("POST", `${B}/mock-crm/flaky`, { flaky: e.target.checked }); });
  const send = async (repeat) => {
    const f = $("#send");
    try {
      const r = await api("POST", `${B}/mock-crm/send`, { type: f.type.value, booking_id: f.booking.value.trim(), status: f.status.value, repeat });
      toast(r.answer.duplicate ? "Повтор: платформа ничего не изменила" : `Ответ ${r.httpStatus}: ${r.answer.status ?? r.answer.message}`, r.httpStatus === 200 ? "ok" : "err");
      setTimeout(reload, 1500);
    } catch (err) { toast(err.message, "err"); }
  };
  $("#send")?.addEventListener("submit", (e) => { e.preventDefault(); send(false); });
  $("#repeat")?.addEventListener("click", () => send(true));
}

// ---------- Analytics ----------
async function analytics(root) {
  const to = new Date().toISOString().slice(0, 10);
  const from = addDays(to, -6);
  root.innerHTML = `
    <div class="daybar"><label>С<input type="date" id="from" value="${from}"></label><label>По<input type="date" id="to" value="${addDays(to, 7)}"></label></div>
    <div id="stats"></div>`;
  const load = async () => {
    const rows = await api("GET", `${B}/analytics?from=${$("#from").value}&to=${$("#to").value}`);
    $("#stats").innerHTML = `<table><tr><th>Зал</th><th>Броней</th><th>Часов</th><th>Загрузка</th><th>Выручка</th><th>Оплачено</th></tr>
      ${rows.map((r) => `<tr><td>${esc(r.hall_name)}</td><td>${r.bookings}</td><td>${r.bookedHours}</td><td>${r.load}%</td><td>${rub(r.revenue)}</td><td>${rub(r.paid)}</td></tr>`).join("")}</table>`;
  };
  $("#from").onchange = load;
  $("#to").onchange = load;
  await load();
}

// ---------- Start ----------
if (!(await currentUser())) await loginDialog();
try {
  business = await api("GET", B);
} catch {
  location.href = "/";
}
$("#bizName").textContent = business.name;
$("#publicLink").href = `/b/${business.slug}`;
$("#publicLink").textContent = `${location.host}/b/${business.slug}`;
$("#logout").onclick = logout;
document.querySelectorAll(".tabs button").forEach((b) => b.onclick = () => open(b.dataset.tab));
open(params.get("tab") in tabs ? params.get("tab") : "calendar");

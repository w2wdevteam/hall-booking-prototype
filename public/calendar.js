// Day grid: one column per hall, rows by slot. Used by the admin calendar and the public page.
// Closed time is grey, bookings are blocks, a click on free time calls onFree(hall, startMinute).

import { esc, hhmm, minutesOf } from "./api.js";

export function renderDay(root, day, { onFree, onBooking, label, past } = {}) {
  const slot = day.slotMinutes;
  const open = day.halls.flatMap((h) => h.hours.map((x) => [minutesOf(x.open_time), minutesOf(x.close_time)]));
  if (!day.halls.length) {
    root.innerHTML = `<p class="muted">Нет залов. Добавьте зал во вкладке «Залы».</p>`;
    return;
  }
  if (!open.length) {
    root.innerHTML = `<p class="muted">В этот день все залы закрыты.</p>`;
    return;
  }
  const from = Math.min(...open.map((x) => x[0]));
  const to = Math.max(...open.map((x) => x[1]));
  const rows = (to - from) / slot;
  const rowH = 28;

  const isOpen = (h, m) => h.hours.some((x) => m >= minutesOf(x.open_time) && m + slot <= minutesOf(x.close_time));
  const busyAt = (h, m) => h.busy.some((b) => minutesOf(b.start_at.slice(11)) <= m && m < endMin(b));
  const endMin = (b) => (b.end_at.slice(0, 10) > day.date ? 1440 : minutesOf(b.end_at.slice(11)));

  let html = `<div class="grid" style="grid-template-columns: 56px repeat(${day.halls.length}, minmax(140px, 1fr))">`;
  html += `<div class="corner"></div>` + day.halls.map((h) => `<div class="hall-head">${esc(h.name)}</div>`).join("");
  html += `<div class="times">`;
  for (let i = 0; i < rows; i++) html += `<div class="time" style="height:${rowH}px">${i % 2 === 0 ? hhmm(from + i * slot) : ""}</div>`;
  html += `</div>`;

  day.halls.forEach((h, hi) => {
    html += `<div class="col" style="height:${rows * rowH}px">`;
    for (let i = 0; i < rows; i++) {
      const m = from + i * slot;
      const cls = !isOpen(h, m) ? "closed" : busyAt(h, m) ? "taken" : past?.(m) ? "closed" : "free";
      html += `<div class="cell ${cls}" style="height:${rowH}px" data-hall="${hi}" data-min="${m}" ${cls === "free" ? `title="${hhmm(m)}"` : ""}></div>`;
    }
    for (const b of h.busy) {
      const s = minutesOf(b.start_at.slice(11));
      const top = ((s - from) / slot) * rowH;
      const height = ((endMin(b) - s) / slot) * rowH - 2;
      html += `<div class="block ${b.status ?? ""} ${onBooking ? "clickable" : ""}" style="top:${top}px;height:${height}px" data-booking="${esc(b.id ?? "")}" data-hall="${hi}">
        ${label ? label(b) : `<span>${b.start_at.slice(11)}–${b.end_at.slice(11)}</span><small>занято</small>`}</div>`;
    }
    html += `</div>`;
  });
  root.innerHTML = html + `</div>`;

  root.querySelectorAll(".cell.free").forEach((c) =>
    c.addEventListener("click", () => onFree?.(day.halls[+c.dataset.hall], +c.dataset.min)));
  if (onBooking)
    root.querySelectorAll(".block").forEach((el) =>
      el.addEventListener("click", () => onBooking(day.halls[+el.dataset.hall].busy.find((b) => b.id === el.dataset.booking))));
}

// Durations that fit from a start minute: until the hall closes or the next booking begins.
export function durationsFrom(day, hall, start, max = 8 * 60) {
  const close = Math.max(0, ...hall.hours.filter((x) => minutesOf(x.open_time) <= start && start < minutesOf(x.close_time)).map((x) => minutesOf(x.close_time)));
  const nextBusy = Math.min(1440, ...hall.busy.map((b) => minutesOf(b.start_at.slice(11))).filter((m) => m > start));
  const limit = Math.min(close, nextBusy, start + max);
  const out = [];
  for (let d = day.slotMinutes; start + d <= limit; d += day.slotMinutes) out.push(d);
  return out;
}

export const durationLabel = (d) => (d % 60 ? `${Math.floor(d / 60) ? Math.floor(d / 60) + " ч " : ""}${d % 60} мин` : `${d / 60} ч`);

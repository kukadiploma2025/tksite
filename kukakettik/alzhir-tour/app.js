(() => {
  "use strict";
  const cfg = window.ALZHIR_CONFIG;
  const role = document.body.dataset.role;
  const admin = role === "admin";
  const KEY = "alzhir_token_" + role; // у каждого кабинета своя сессия

  const STATUS = { pending: "Ожидает подтверждения", approved: "Подтверждено", rejected: "Отклонено", cancelled: "Отменено", completed: "Завершено" };
  const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
  const TIMES = ["10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00"];

  let token = sessionStorage.getItem(KEY) || "";
  let tab = admin ? "list" : "new";
  let data = null, days = [], month = "", selected = "", pick = null;
  let filter = { status: "", source: "", q: "" };

  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ru = d => d.split("-").reverse().join(".");
  const hm = t => String(t).slice(0, 5);
  const isFree = d => { const x = new Date(d + "T12:00:00Z"), n = new Date(x); n.setUTCDate(n.getUTCDate() + 7); return x.getUTCDay() === 4 && n.getUTCMonth() !== x.getUTCMonth(); };
  const freeTag = d => isFree(d) ? '<span class="tag free">Бесплатный день</span>' : "";
  const say = (text, ok = false, id = "appMsg") => { const el = $(id); el.textContent = text; el.className = "msg" + (ok ? " ok" : ""); };

  async function api(action, body = {}) {
    if (!cfg?.SUPABASE_URL || !cfg?.SUPABASE_KEY) throw new Error("Не загружен config.js. Обновите страницу (Ctrl+F5).");
    let res;
    try {
      res = await fetch(`${cfg.SUPABASE_URL}/functions/v1/${cfg.API_FUNCTION || "booking-api"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: cfg.SUPABASE_KEY },
        body: JSON.stringify({ action, token, ...body })
      });
    } catch {
      throw new Error("Нет связи с сервером. Проверьте интернет и что функция booking-api развёрнута.");
    }
    const out = await res.json().catch(() => ({}));
    if (res.status === 401 && action !== "login") { logout(out.error); throw new Error(out.error); }
    if (!res.ok) throw new Error(out.error || out.message || `Ошибка сервера (${res.status})`);
    return out;
  }

  function logout(text) {
    token = ""; data = null; sessionStorage.removeItem(KEY);
    $("view").innerHTML = "";
    $("app").hidden = true; $("login").hidden = false;
    say(text || "Вы вышли из системы.", !text, "loginMsg");
  }

  const allRows = () => [
    ...(data.bookings || []).map(r => ({ ...r, table: "bookings", source: "Музей" })),
    ...data.kuka_orders.map(r => ({ ...r, table: "kuka_orders", source: data.operators?.find(o => o.id === r.operator_key)?.name || data.operator_name || "KETTIK KUKA" }))
  ].sort((a, b) => (a.visit_date + a.start_time).localeCompare(b.visit_date + b.start_time));

  async function refresh() {
    data = await api("data");
    month ||= data.today.slice(0, 7);
    if (tab === "calendar" || tab === "new") days = (await api("calendar", { month })).days;
    render();
  }

  // ---------- карточки заявок ----------
  function actions(r) {
    const b = (status, label, cls = "") => `<button type="button" class="${cls}" data-act="status" data-status="${status}">${label}</button>`;
    let html = "";
    if (admin) {
      if (r.status === "pending") html = b("approved", "Подтвердить") + b("rejected", "Отклонить", "secondary") + b("cancelled", "Отменить", "danger");
      // «Завершить» доступно в день посещения и позже; точное время проверяет сервер
      if (r.status === "approved") html = (r.visit_date <= data.today ? b("completed", "Завершить") : "") + b("cancelled", "Отменить", "danger");
    } else if (["pending", "approved"].includes(r.status)) {
      // время Астаны UTC+5; окончательное решение принимает сервер
      const left = Date.parse(`${r.visit_date}T${hm(r.start_time)}:00+05:00`) - Date.now();
      if (left > data.settings.cancel_hours * 3600000) html = b("cancelled", "Отменить заявку", "danger");
    }
    return html + (admin || r.table === "kuka_orders" ? '<button type="button" class="secondary" data-act="comment">Комментарий</button>' : "");
  }

  const card = r => `
    <article class="booking s-${esc(r.status)}" data-id="${esc(r.id)}" data-table="${r.table}">
      <div class="head">
        <h3>${esc(r.organization || "Частное посещение")}</h3>
        <span class="badge ${esc(r.status)}">${STATUS[r.status] || esc(r.status)}</span>
      </div>
      <div><b>${ru(r.visit_date)}, ${hm(r.start_time)}</b> · ${esc(r.visitor_count)} чел. ${freeTag(r.visit_date)}</div>
      <div>${esc(r.contact_name)} · <a href="tel:${esc(r.phone)}">${esc(r.phone)}</a></div>
      ${admin ? `<div class="meta">Источник: ${esc(r.source)}</div>` : ""}
      ${r.comment ? `<div class="meta note">${esc(r.comment)}</div>` : ""}
      <div class="actions">${actions(r)}</div>
    </article>`;

  const cards = rows => rows.length ? `<div class="cards">${rows.map(card).join("")}</div>` : '<div class="panel">Заявок нет.</div>';

  function listRows() {
    const q = filter.q.toLowerCase();
    return allRows().filter(r => (!filter.status || r.status === filter.status) && (!filter.source || r.table === filter.source)
      && (!q || `${r.organization} ${r.contact_name} ${r.phone}`.toLowerCase().includes(q)));
  }

  // ---------- календарь ----------
  function calendar() {
    const [y, m] = month.split("-").map(Number);
    const offset = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
    const rows = allRows().filter(r => ["pending", "approved", "completed"].includes(r.status));
    const cells = days.map(d => {
      const left = d.slots.reduce((s, x) => s + (x.open ? Math.max(x.capacity - x.taken, 0) : 0), 0);
      const past = d.date < data.today;
      const state = d.monday ? "off" : past ? "past" : left ? "open" : "full";
      const mine = rows.filter(r => r.visit_date === d.date).length;
      const note = d.monday ? "выходной" : past ? "" : left ? `мест: ${left}` : "нет мест";
      return `<button type="button" class="day ${state}${d.free ? " isfree" : ""}${d.date === selected ? " sel" : ""}" data-act="day" data-date="${d.date}">
        <b>${Number(d.date.slice(8))}</b><small>${note}</small>${mine ? `<i>${mine}</i>` : ""}</button>`;
    }).join("");
    return `<div class="panel">
      <div class="calhead">
        <button type="button" class="secondary" data-act="month" data-step="-1" aria-label="Предыдущий месяц">‹</button>
        <h2>${MONTHS[m - 1]} ${y}</h2>
        <button type="button" class="secondary" data-act="month" data-step="1" aria-label="Следующий месяц">›</button>
      </div>
      <div class="cal">${["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map(x => `<span>${x}</span>`).join("")}
        ${"<span></span>".repeat(offset)}${cells}</div>
      <p class="meta">«Мест» — сколько групп ещё можно записать за день. Зелёная рамка — последний четверг (бесплатно, по записи). Число в кружке — заявки.</p>
    </div>`;
  }

  function dayDetails() {
    const d = days.find(x => x.date === selected);
    if (!d) return "";
    const rows = allRows().filter(r => r.visit_date === selected);
    return `<div class="panel"><h2>${ru(d.date)} ${freeTag(d.date)}</h2>
      <div class="slots">${d.monday ? "Понедельник — выходной." : d.slots.map(s =>
        `<span class="slot">${s.time}<small>${s.capacity ? `занято ${s.taken} из ${s.capacity}` : "закрыто"}</small></span>`).join("")}</div>
    </div>${cards(rows)}`;
  }

  // ---------- форма записи ----------
  function bookingForm() {
    const d = days.find(x => x.date === selected);
    const slots = !d ? "<p>Выберите дату в календаре.</p>" : d.monday ? "<p>Понедельник — выходной.</p>" :
      `<div class="slots">${d.slots.map(s => {
        const left = Math.max(s.capacity - s.taken, 0), ok = s.open && left > 0;
        return `<button type="button" class="slot${pick === s.time ? " sel" : ""}" data-act="slot" data-time="${s.time}" ${ok ? "" : "disabled"}>
          ${s.time}<small>${ok ? `свободно групп: ${left}` : "недоступно"}</small></button>`;
      }).join("")}</div>`;
    return `${calendar()}
      <form id="bookingForm" class="panel">
        <h2>${admin ? "Записать посетителей" : "Новая заявка"}</h2>
        <p>${d ? `Дата: <b>${ru(selected)}</b> ${freeTag(selected)}` : ""}</p>
        ${slots}
        <div class="formgrid">
          <label>Количество посетителей (до 20)<input name="visitor_count" type="number" min="1" max="20" required></label>
          <label>Организация<input name="organization" maxlength="200"></label>
          <label>Контактное лицо<input name="contact_name" minlength="2" maxlength="120" required></label>
          <label>Телефон<input name="phone" type="tel" maxlength="30" placeholder="+7 700 000 00 00" required></label>
          <label class="wide">Комментарий<textarea name="comment" rows="3" maxlength="1000"></textarea></label>
        </div>
        <button type="submit">Отправить заявку</button>
        <div id="formMsg" class="msg" role="status"></div>
      </form>`;
  }

  // ---------- разделы администратора ----------
  function schedule() {
    const s = data.settings;
    return `<form id="settingsForm" class="panel"><h2>Общие правила</h2>
        <p>Музей работает вторник–воскресенье, запись каждый час с 10:00 до 17:00, в группе до 20 человек.</p>
        <div class="formgrid">
          <label>Групп одновременно<input name="max_groups" type="number" min="1" max="50" value="${s.max_groups}" required></label>
          <label>Туроператор может отменить не позднее, чем за (часов)<input name="cancel_hours" type="number" min="0" max="720" value="${s.cancel_hours}" required></label>
          <label>Запись открыта на (дней вперёд)<input name="horizon_days" type="number" min="1" max="730" value="${s.horizon_days}" required></label>
        </div><button>Сохранить</button></form>
      <form id="overrideForm" class="panel"><h2>Особые дни и часы</h2>
        <div class="formgrid">
          <label>Дата<input name="date" type="date" min="${data.today}" required></label>
          <label>Время<select name="time"><option value="">Весь день</option>${TIMES.map(t => `<option>${t}</option>`).join("")}</select></label>
          <label>Групп одновременно (0 — закрыто)<input name="groups" type="number" min="0" max="50" value="0" required></label>
          <label>Причина<input name="note" maxlength="200"></label>
        </div><button>Применить</button>
        <p class="meta">Уже созданные заявки не отменяются — при необходимости отмените их в разделе «Заявки».</p></form>
      <div class="panel"><h2>Действующие исключения</h2>${data.overrides.length ? data.overrides.map(o =>
        `<div class="line"><span>${ru(o.visit_date)} · ${o.start_time ? hm(o.start_time) : "весь день"} · ${o.max_groups ? `групп: ${o.max_groups}` : "закрыто"} ${esc(o.note || "")}</span>
         <button type="button" class="secondary" data-act="unoverride" data-date="${o.visit_date}" data-time="${o.start_time ? hm(o.start_time) : ""}">Убрать</button></div>`).join("") : "Нет."}</div>`;
  }

  function stats() {
    const rows = allRows();
    const good = rows.filter(r => ["approved", "completed"].includes(r.status));
    const people = list => list.reduce((s, r) => s + r.visitor_count, 0);
    const num = (n, label) => `<div class="stat"><b>${n}</b><span>${label}</span></div>`;
    const months = {};
    good.forEach(r => (months[r.visit_date.slice(0, 7)] ||= []).push(r));
    return `<div class="stats">${num(rows.length, "всего заявок")}${Object.entries(STATUS).map(([k, v]) => num(rows.filter(r => r.status === k).length, v)).join("")}
        ${num(people(rows.filter(r => r.status === "completed")), "посетителей побывало")}</div>
      <div class="panel"><h2>Подтверждённые и завершённые по месяцам</h2>
        <table><tr><th>Месяц</th><th>Групп</th><th>Посетителей</th></tr>${Object.keys(months).sort().reverse().map(k =>
          `<tr><td>${MONTHS[Number(k.slice(5)) - 1]} ${k.slice(0, 4)}</td><td>${months[k].length}</td><td>${people(months[k])}</td></tr>`).join("")}</table></div>`;
  }

  function operators() {
    const form = o => `<form class="panel operatorForm" data-id="${esc(o?.id || "")}">
      <h2>${o ? esc(o.name) + (o.active ? "" : " — отключён") : "Новый туроператор"}</h2>
      <div class="formgrid">
        <label>Название<input name="name" value="${esc(o?.name || "")}" minlength="2" maxlength="100" required></label>
        <label>${o ? "Новый код (пусто — не менять)" : "Код входа (от 6 символов)"}<input name="code" type="password" autocomplete="new-password" minlength="6" maxlength="64" ${o ? "" : "required"}></label>
      </div>
      ${o ? `<label class="check"><input name="active" type="checkbox" ${o.active ? "checked" : ""}> Доступ разрешён</label>` : ""}
      <button>${o ? "Сохранить" : "Добавить"}</button></form>`;
    return data.operators.map(form).join("") + form(null);
  }

  const history = () => `<div class="panel">${data.log.length ? data.log.map(l => {
    const b = allRows().find(r => r.id === l.booking_id);
    const who = l.actor === "admin" ? "Администратор" : data.operators.find(o => o.id === l.actor)?.name || l.actor;
    const details = String(l.details || "").replace(/\b(pending|approved|rejected|cancelled|completed)\b/g, s => STATUS[s]);
    return `<div class="line"><span><b>${esc(l.action)}</b> — ${esc(details)}${b ? `<br><small>${esc(b.organization || b.contact_name)}, ${ru(b.visit_date)} ${hm(b.start_time)}</small>` : ""}</span>
      <small>${esc(who)}<br>${new Date(l.created_at).toLocaleString("ru-RU", { timeZone: "Asia/Almaty" })}</small></div>`;
  }).join("") : "Записей пока нет."}</div>`;

  function render() {
    document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
    const views = {
      list: () => `<div class="panel filters">
          <select id="fStatus"><option value="">Все статусы</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${filter.status === k ? "selected" : ""}>${v}</option>`).join("")}</select>
          ${admin ? `<select id="fSource"><option value="">Все источники</option><option value="bookings" ${filter.source === "bookings" ? "selected" : ""}>Музей</option><option value="kuka_orders" ${filter.source === "kuka_orders" ? "selected" : ""}>Туроператоры</option></select>` : ""}
          <input id="fQ" type="search" placeholder="Поиск: организация, имя, телефон" value="${esc(filter.q)}">
        </div><div id="listRows">${cards(listRows())}</div>`,
      calendar: () => calendar() + dayDetails(),
      new: bookingForm, schedule, stats, operators, log: history
    };
    // введённое в форму записи не теряется при выборе даты и времени
    const keep = $("bookingForm") ? [...new FormData($("bookingForm"))] : [];
    $("view").innerHTML = views[tab]();
    keep.forEach(([k, v]) => { const el = $("bookingForm")?.elements[k]; if (el) el.value = v; });
  }

  // выполнить действие, обновить экран и показать результат
  async function run(fn, done, msgId = "appMsg") {
    const buttons = [...$("app").querySelectorAll("button:not([disabled])")];
    buttons.forEach(b => b.disabled = true);
    try {
      say("Подождите…", true, msgId);
      await fn();
      await refresh();
      say(done || "", true);
    } catch (e) {
      if (token) say(e.message, false, $(msgId) ? msgId : "appMsg");
    } finally {
      buttons.forEach(b => b.disabled = false);
    }
  }

  $("view").addEventListener("click", e => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const act = b.dataset.act;
    const item = b.closest("[data-id]");
    if (act === "status") {
      if (["rejected", "cancelled"].includes(b.dataset.status) && !confirm("Подтвердите: это действие нельзя отменить.")) return;
      run(() => api("status", { table: item.dataset.table, id: item.dataset.id, status: b.dataset.status }), "Статус обновлён.");
    } else if (act === "comment") {
      const text = prompt("Комментарий к заявке:");
      if (text?.trim()) run(() => api("comment", { table: item.dataset.table, id: item.dataset.id, text }), "Комментарий отправлен.");
    } else if (act === "month") {
      const [y, m] = month.split("-").map(Number);
      month = new Date(Date.UTC(y, m - 1 + Number(b.dataset.step), 1)).toISOString().slice(0, 7);
      selected = ""; pick = null;
      run(async () => {});
    } else if (act === "day") {
      selected = b.dataset.date; pick = null; render();
    } else if (act === "slot") {
      pick = b.dataset.time; render();
    } else if (act === "unoverride") {
      run(() => api("override", { date: b.dataset.date, time: b.dataset.time, groups: null }), "Исключение убрано.");
    }
  });

  $("view").addEventListener("input", e => {
    const key = { fStatus: "status", fSource: "source", fQ: "q" }[e.target.id];
    if (key) { filter[key] = e.target.value; $("listRows").innerHTML = cards(listRows()); }
  });

  $("view").addEventListener("submit", e => {
    e.preventDefault();
    const form = e.target;
    const f = Object.fromEntries(new FormData(form));
    if (form.id === "bookingForm") {
      if (!selected || !pick) return say("Выберите дату и время посещения.", false, "formMsg");
      run(async () => {
        await api("create", { booking: { ...f, visitor_count: Number(f.visitor_count), visit_date: selected, start_time: pick } });
        form.reset(); pick = null;
      }, "Заявка отправлена и ожидает подтверждения.", "formMsg");
    } else if (form.id === "settingsForm") {
      run(() => api("settings", { max_groups: Number(f.max_groups), cancel_hours: Number(f.cancel_hours), horizon_days: Number(f.horizon_days) }), "Настройки сохранены.");
    } else if (form.id === "overrideForm") {
      run(() => api("override", { ...f, groups: Number(f.groups) }), "Расписание обновлено.");
    } else {
      run(() => api("operator", { id: form.dataset.id, name: f.name, code: f.code, active: form.elements.active ? form.elements.active.checked : null }), "Туроператор сохранён.");
    }
  });

  document.querySelectorAll("[data-tab]").forEach(b => b.addEventListener("click", () => {
    tab = b.dataset.tab; pick = null;
    run(async () => {});
  }));
  $("reload").addEventListener("click", () => run(async () => {}, "Данные обновлены."));
  $("logout").addEventListener("click", () => logout());

  async function start() {
    $("login").hidden = true; $("app").hidden = false;
    await run(async () => {});
  }

  $("loginForm").addEventListener("submit", async e => {
    e.preventDefault();
    say("Проверяем код…", true, "loginMsg");
    try {
      token = (await api("login", { role, code: $("accessCode").value.trim() })).token;
      sessionStorage.setItem(KEY, token);
      $("accessCode").value = "";
      say("", true, "loginMsg");
      await start();
    } catch (err) {
      say(err.message, false, "loginMsg");
    }
  });

  if (token) start();
})();


(() => {
  "use strict";

  let cfg = null;
  let token = sessionStorage.getItem("alzhir_token") || "";
  let panelRole = "admin";
  let currentTab = "museum";

  const $ = id => document.getElementById(id);

  const esc = value =>
    String(value ?? "").replace(/[&<>"']/g, char => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[char]));

  function message(id, text, success = false) {
    const el = $(id);
    if (!el) return;

    el.textContent = text;
    el.className = "msg" + (success ? " ok" : "");
  }

  function showApp() {
    $("login").hidden = true;
    $("app").hidden = false;
  }

  function showLogin() {
    $("login").hidden = false;
    $("app").hidden = true;
  }

  // Загружаем настройки Supabase
  async function loadConfig() {
    if (
      window.ALZHIR_CONFIG &&
      window.ALZHIR_CONFIG.SUPABASE_URL &&
      window.ALZHIR_CONFIG.SUPABASE_KEY
    ) {
      cfg = window.ALZHIR_CONFIG;
      return true;
    }

    const paths = [
      "./config.js",
      "/tksite/kukakettik/alzhir-tour/config.js"
    ];

    for (const path of paths) {
      try {
        await new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = path + "?v=" + Date.now();
          script.onload = resolve;
          script.onerror = reject;
          document.head.appendChild(script);
        });

        if (
          window.ALZHIR_CONFIG &&
          window.ALZHIR_CONFIG.SUPABASE_URL &&
          window.ALZHIR_CONFIG.SUPABASE_KEY
        ) {
          cfg = window.ALZHIR_CONFIG;
          return true;
        }
      } catch (error) {
        console.warn("Не удалось загрузить:", path);
      }
    }

    return false;
  }

  // Запрос к Supabase Edge Function
  async function api(action, data = {}) {
    if (!cfg) {
      throw new Error(
        "Не удалось загрузить config.js. Проверьте расположение файла."
      );
    }

    const response = await fetch(
      `${cfg.SUPABASE_URL}/functions/v1/${cfg.API_FUNCTION || "booking-api"}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": cfg.SUPABASE_KEY,
          "Authorization": `Bearer ${cfg.SUPABASE_KEY}`
        },
        body: JSON.stringify({
          action,
          token,
          ...data
        })
      }
    );

    const result = await response.json().catch(() => ({
      error: "Сервер вернул некорректный ответ."
    }));

    if (!response.ok) {
      throw new Error(result.error || "Ошибка Supabase.");
    }

    return result;
  }

  // Получение заявок
  async function load() {
    message("appMsg", "Загружаем заявки...");

    const data = await api("list");

    const rows = panelRole === "admin"
      ? (currentTab === "museum"
          ? data.bookings
          : data.kuka_orders)
      : data.kuka_orders;

    if (!Array.isArray(rows)) {
      throw new Error("Не удалось получить список заявок.");
    }

    $("items").innerHTML = rows.length
      ? rows.map(booking => `
        <article class="booking">
          <h3>
            ${esc(booking.organization || "Частное посещение")}
            — ${esc(booking.status)}
          </h3>

          <div class="meta">
            ${esc(booking.visit_date)}
            · ${esc(String(booking.start_time).slice(0, 5))}
            · ${esc(booking.visitor_count)} посетителей
          </div>

          <div>
            ${esc(booking.contact_name)}
            · ${esc(booking.phone)}
          </div>

          <div class="meta">
            ${esc(booking.comment || "")}
          </div>

          ${panelRole === "admin" ? `
            <div class="actions">
              <button data-id="${esc(booking.id)}"
                data-status="approved">Подтвердить</button>

              <button class="secondary"
                data-id="${esc(booking.id)}"
                data-status="rejected">Отклонить</button>

              <button class="danger"
                data-id="${esc(booking.id)}"
                data-status="cancelled">Отменить</button>

              <button class="secondary"
                data-id="${esc(booking.id)}"
                data-status="completed">Завершить</button>
            </div>
          ` : ""}
        </article>
      `).join("")
      : '<div class="panel">Заявок пока нет.</div>';

    $("items").querySelectorAll("button[data-id]").forEach(button => {
      button.addEventListener("click", async () => {
        try {
          button.disabled = true;

          await api("update", {
            table: currentTab === "museum"
              ? "bookings"
              : "kuka_orders",
            id: button.dataset.id,
            status: button.dataset.status
          });

          await load();

        } catch (error) {
          message("appMsg", error.message);
          button.disabled = false;
        }
      });
    });

    message("appMsg", "Данные обновлены.", true);
  }

  // Вход и запуск панели
  window.initPanel = async function(role) {
    panelRole = role;

    const configLoaded = await loadConfig();

    if (!configLoaded) {
      message(
        "loginMsg",
        "Не найден config.js. Проверьте папку alzhir-tour."
      );
    }

    $("loginForm").addEventListener("submit", async event => {
      event.preventDefault();

      if (!cfg) {
        const loaded = await loadConfig();

        if (!loaded) {
          message("loginMsg", "Не удалось загрузить config.js.");
          return;
        }
      }

      const code = $("accessCode").value.trim();

      if (!code) {
        message("loginMsg", "Введите код доступа.");
        return;
      }

      message("loginMsg", "Проверяем код...");

      try {
        const result = await api("login", {
          code,
          role: panelRole
        });

        if (!result.token) {
          throw new Error("Сервер не выдал токен доступа.");
        }

        token = result.token;
        sessionStorage.setItem("alzhir_token", token);

        $("accessCode").value = "";
        showApp();

        await load();

      } catch (error) {
        message("loginMsg", error.message);
      }
    });

    $("logout").addEventListener("click", () => {
      token = "";
      sessionStorage.removeItem("alzhir_token");
      showLogin();
      message("loginMsg", "Вы вышли из системы.", true);
    });

    $("reload").addEventListener("click", () => {
      load().catch(error => message("appMsg", error.message));
    });

    document.querySelectorAll("[data-tab]").forEach(tab => {
      tab.addEventListener("click", () => {
        currentTab = tab.dataset.tab;

        document.querySelectorAll("[data-tab]").forEach(item => {
          item.classList.toggle("active", item === tab);
        });

        load().catch(error => message("appMsg", error.message));
      });
    });

    if (panelRole === "operator") {
      $("bookingForm").addEventListener("submit", async event => {
        event.preventDefault();

        const payload = {
          visit_date: $("visit_date").value,
          start_time: $("start_time").value,
          visitor_count: Number($("visitor_count").value),
          organization: $("organization").value,
          contact_name: $("contact_name").value,
          phone: $("phone").value,
          comment: $("comment").value
        };

        try {
          message("formMsg", "Отправляем заявку...");

          await api("create", payload);

          $("bookingForm").reset();

          message("formMsg", "Заявка успешно отправлена.", true);

          await load();

        } catch (error) {
          message("formMsg", error.message);
        }
      });
    }

    // Проверяем сохранённую сессию
    if (token && cfg) {
      showApp();

      load().catch(error => {
        token = "";
        sessionStorage.removeItem("alzhir_token");
        showLogin();
        message("loginMsg", error.message);
      });
    }
  };

})();

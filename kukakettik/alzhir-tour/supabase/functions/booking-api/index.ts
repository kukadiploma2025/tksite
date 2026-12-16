// booking-api: вход по коду и все операции. Бизнес-правила — в SQL-функциях alzhir_*.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

const enc = new TextEncoder();
const b64 = (s: string) => btoa(s).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");

async function hmac(text: string, secret: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)))));
}
function same(a: string, b: string) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return diff === 0;
}
async function readToken(token: string, secret: string) {
  try {
    const [data, sig] = token.split(".");
    if (!same(sig, await hmac(data, secret))) return null;
    const p = JSON.parse(atob(data.replace(/-/g, "+").replace(/_/g, "/")));
    return p.exp > Date.now() ? p as { role: "admin" | "operator"; sub: string } : null;
  } catch {
    return null;
  }
}

class UserError extends Error {}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Метод не поддерживается" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const adminCode = Deno.env.get("ADMIN_ACCESS_CODE");
  const operatorCode = Deno.env.get("OPERATOR_ACCESS_CODE");
  const secret = Deno.env.get("SESSION_SECRET");
  if (!url || !serviceKey || !adminCode || !operatorCode || !secret || secret.length < 32) {
    return json({ error: "Сервер не настроен: проверьте секреты функции" }, 500);
  }
  const db = createClient(url, serviceKey, { auth: { persistSession: false } });
  const rpc = async (name: string, args: Record<string, unknown> = {}) => {
    const { data, error } = await db.rpc(name, args);
    if (error) {
      if (error.code === "P0001") throw new UserError(error.message); // наши raise exception
      throw error;
    }
    return data;
  };

  try {
    let body: any;
    try { body = await req.json(); } catch { return json({ error: "Некорректный запрос" }, 400); }

    if (body.action === "login") {
      const ip = (req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "?").split(",")[0].trim();
      if (!await rpc("alzhir_login_allowed", { p_ip: ip })) {
        return json({ error: "Слишком много попыток. Подождите 15 минут." }, 429);
      }
      const code = typeof body.code === "string" ? body.code.slice(0, 64) : "";
      let sub: string | null = null;
      if (body.role === "admin") {
        if (same(code, adminCode)) sub = "admin";
      } else if (body.role === "operator") {
        sub = await rpc("alzhir_find_operator", { p_hash: await hmac("code:" + code, secret) });
        if (!sub && same(code, operatorCode) && (await rpc("alzhir_operator_state", { p_id: "kettik-kuka" })).with_default) {
          sub = "kettik-kuka";
        }
      }
      if (!sub) return json({ error: "Неверный код доступа" }, 401);
      await rpc("alzhir_login_ok", { p_ip: ip });
      const data = b64(JSON.stringify({ role: body.role, sub, exp: Date.now() + 8 * 3600_000 }));
      return json({ token: `${data}.${await hmac(data, secret)}` });
    }

    const session = await readToken(String(body.token || ""), secret);
    if (!session) return json({ error: "Сессия истекла. Войдите снова." }, 401);
    const { role, sub } = session;
    let operatorName = "";
    if (role === "operator") {
      const state = await rpc("alzhir_operator_state", { p_id: sub });
      if (!state.active) return json({ error: "Доступ отключён администратором" }, 401);
      operatorName = state.name;
    }
    const who = { p_role: role, p_operator: sub };
    const booking = () => {
      if (!["bookings", "kuka_orders"].includes(body.table) || !UUID.test(body.id)) throw new UserError("Заявка не найдена");
      return { ...who, p_table: body.table as string, p_id: body.id as string };
    };
    const adminOnly = () => { if (role !== "admin") throw new UserError("Недостаточно прав"); };

    switch (body.action) {
      case "data":
        return json({ ...await rpc("alzhir_data", who), operator_name: operatorName });
      case "calendar":
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(body.month)) throw new UserError("Неверный месяц");
        return json({ days: await rpc("alzhir_calendar", { p_month: body.month + "-01" }) });
      case "create":
        return json({ id: await rpc("alzhir_create", { ...who, d: body.booking ?? {} }) }, 201);
      case "status":
        if (!["approved", "rejected", "cancelled", "completed"].includes(body.status)) throw new UserError("Недопустимый статус");
        await rpc("alzhir_set_status", { ...booking(), p_status: body.status });
        return json({ ok: true });
      case "comment":
        await rpc("alzhir_comment", { ...booking(), p_text: String(body.text ?? "") });
        return json({ ok: true });
      case "settings":
        adminOnly();
        if (![body.max_groups, body.cancel_hours, body.horizon_days].every(Number.isInteger)) throw new UserError("Проверьте значения настроек");
        await rpc("alzhir_save_settings", { p_max_groups: body.max_groups, p_cancel_hours: body.cancel_hours, p_horizon_days: body.horizon_days });
        return json({ ok: true });
      case "override":
        adminOnly();
        if (!DATE.test(body.date) || (body.time && !TIME.test(body.time)) || (body.groups !== null && !Number.isInteger(body.groups))) {
          throw new UserError("Проверьте дату, время и количество групп");
        }
        await rpc("alzhir_save_override", { p_date: body.date, p_time: body.time || null, p_groups: body.groups, p_note: String(body.note ?? "") });
        return json({ ok: true });
      case "operator": {
        adminOnly();
        const code = String(body.code ?? "");
        if (code && (code.length < 6 || code.length > 64)) throw new UserError("Код: от 6 до 64 символов");
        if (code && (same(code, adminCode) || same(code, operatorCode))) throw new UserError("Этот код уже занят, придумайте другой");
        await rpc("alzhir_save_operator", {
          p_id: body.id || null,
          p_name: String(body.name ?? ""),
          p_hash: code ? await hmac("code:" + code, secret) : null,
          p_active: typeof body.active === "boolean" ? body.active : null,
        });
        return json({ ok: true });
      }
      default:
        return json({ error: "Неизвестное действие" }, 400);
    }
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    console.error(e);
    return json({ error: "Ошибка сервера. Попробуйте ещё раз." }, 500);
  }
});

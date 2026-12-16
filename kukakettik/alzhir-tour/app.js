(() => {
  const cfg = window.ALZHIR_CONFIG || {};
  let token = sessionStorage.getItem("alzhir_token") || "";
  let panelRole = "admin", currentTab = "museum";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  async function api(action, data={}) {
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_KEY || cfg.SUPABASE_KEY.includes("ВСТАВЬТЕ_")) throw new Error("Сначала заполните config.js");
    const res = await fetch(`${cfg.SUPABASE_URL}/functions/v1/${cfg.API_FUNCTION}`, {
      method:"POST", headers:{"Content-Type":"application/json","apikey":cfg.SUPABASE_KEY,"Authorization":`Bearer ${cfg.SUPABASE_KEY}`},
      body:JSON.stringify({action, token, ...data})
    });
    const body = await res.json().catch(()=>({error:"Некорректный ответ сервера"}));
    if (!res.ok) throw new Error(body.error || "Ошибка запроса");
    return body;
  }
  function message(id, text, ok=false){ const el=$(id); if(el){el.textContent=text;el.className="msg"+(ok?" ok":"");} }
  function showApp(){ $("login").hidden=true; $("app").hidden=false; }
  function showLogin(){ $("login").hidden=false; $("app").hidden=true; }
  async function load(){
    const data=await api("list");
    const rows=panelRole==="admin" ? (currentTab==="museum"?data.bookings:data.kuka_orders) : data.kuka_orders;
    $("items").innerHTML = rows.length ? rows.map(b=>`
      <article class="booking"><h3>${esc(b.organization || "Частное посещение")} — ${esc(b.status)}</h3>
      <div class="meta">${esc(b.visit_date)} · ${esc(String(b.start_time).slice(0,5))} · ${esc(b.visitor_count)} посетителей</div>
      <div>${esc(b.contact_name)} · ${esc(b.phone)}</div><div class="meta">${esc(b.comment || "")}</div>
      ${panelRole==="admin" ? `<div class="actions"><button data-id="${esc(b.id)}" data-status="approved">Подтвердить</button><button class="secondary" data-id="${esc(b.id)}" data-status="rejected">Отклонить</button><button class="danger" data-id="${esc(b.id)}" data-status="cancelled">Отменить</button><button class="secondary" data-id="${esc(b.id)}" data-status="completed">Завершить</button></div>` : ""}
      </article>`).join("") : '<div class="panel">Заявок пока нет.</div>';
    $("items").querySelectorAll("button[data-id]").forEach(btn=>btn.addEventListener("click",async()=>{
      try{await api("update",{table:currentTab==="museum"?"bookings":"kuka_orders",id:btn.dataset.id,status:btn.dataset.status});await load();}
      catch(e){message("appMsg",e.message);}
    }));
    message("appMsg","Данные обновлены",true);
  }
  window.initPanel = role => {
    panelRole=role;
    $("loginForm").addEventListener("submit",async e=>{
      e.preventDefault(); message("loginMsg","Проверяем код...");
      try{const r=await api("login",{code:$("accessCode").value,role});token=r.token;sessionStorage.setItem("alzhir_token",token);showApp();await load();}
      catch(err){message("loginMsg",err.message);}
    });
    $("logout").addEventListener("click",()=>{token="";sessionStorage.removeItem("alzhir_token");showLogin();});
    $("reload").addEventListener("click",()=>load().catch(e=>message("appMsg",e.message)));
    document.querySelectorAll("[data-tab]").forEach(t=>t.addEventListener("click",()=>{currentTab=t.dataset.tab;document.querySelectorAll("[data-tab]").forEach(x=>x.classList.toggle("active",x===t));load().catch(e=>message("appMsg",e.message));}));
    if(role==="operator") $("bookingForm").addEventListener("submit",async e=>{
      e.preventDefault();const payload={visit_date:$("visit_date").value,start_time:$("start_time").value,visitor_count:Number($("visitor_count").value),organization:$("organization").value,contact_name:$("contact_name").value,phone:$("phone").value,comment:$("comment").value};
      try{await api("create",payload);$("bookingForm").reset();message("formMsg","Заявка отправлена",true);await load();}
      catch(err){message("formMsg",err.message);}
    });
    if(token){showApp();load().catch(()=>{token="";sessionStorage.removeItem("alzhir_token");showLogin();});}
  };
})();
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (data: unknown, status=200) => new Response(JSON.stringify(data), {
  status, headers: {...cors, "Content-Type":"application/json"}
});
const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")+"===".slice((s.length+3)%4)), c=>c.charCodeAt(0));
async function sign(payload: object, secret: string) {
  const data=b64url(enc.encode(JSON.stringify(payload)));
  const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const sig=new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(data)));
  return `${data}.${b64url(sig)}`;
}
async function verify(token: string, secret: string) {
  try {
    const [data,sig]=token.split(".");
    const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
    const valid=await crypto.subtle.verify("HMAC",key,fromB64url(sig),enc.encode(data));
    if(!valid)return null;
    const p=JSON.parse(new TextDecoder().decode(fromB64url(data)));
    return p.exp>Date.now() ? p : null;
  } catch { return null; }
}
Deno.serve(async req => {
  if(req.method==="OPTIONS") return new Response("ok",{headers:cors});
  if(req.method!=="POST") return json({error:"Method not allowed"},405);
  const url=Deno.env.get("SUPABASE_URL")!;
  const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const adminCode=Deno.env.get("ADMIN_ACCESS_CODE")!;
  const operatorCode=Deno.env.get("OPERATOR_ACCESS_CODE")!;
  const secret=Deno.env.get("SESSION_SECRET")!;
  if(!url||!serviceKey||!adminCode||!operatorCode||!secret) return json({error:"Сервер не настроен"},500);
  const db=createClient(url,serviceKey,{auth:{persistSession:false}});
  try {
    const body=await req.json();
    if(body.action==="login"){
      const role=body.role;
      const expected=role==="admin"?adminCode:role==="operator"?operatorCode:null;
      if(!expected || typeof body.code!=="string" || body.code!==expected) return json({error:"Неверный код доступа"},401);
      const token=await sign({role,sub:role==="operator"?"kettik-kuka":"admin",exp:Date.now()+8*60*60*1000},secret);
      return json({token});
    }
    const session=await verify(String(body.token||""),secret);
    if(!session) return json({error:"Сессия истекла. Войдите снова."},401);
    if(body.action==="list"){
      if(session.role==="admin"){
        const [{data:bookings,error:e1},{data:kuka_orders,error:e2}]=await Promise.all([
          db.from("bookings").select("*").order("visit_date",{ascending:true}),
          db.from("kuka_orders").select("*").order("visit_date",{ascending:true})
        ]);
        if(e1||e2) throw e1||e2;
        return json({bookings,kuka_orders});
      }
      const {data,error}=await db.from("kuka_orders").select("*").eq("operator_id","kettik-kuka").order("visit_date",{ascending:true});
      if(error) throw error;
      return json({kuka_orders:data});
    }
    if(body.action==="create" && session.role==="operator"){
      const allowed=["visit_date","start_time","visitor_count","organization","contact_name","phone","comment"];
      const row:any={operator_id:"kettik-kuka",status:"pending"};
      for(const k of allowed) row[k]=body[k];
      if(!row.visit_date||!row.start_time||!row.contact_name||!row.phone||!Number.isInteger(row.visitor_count)||row.visitor_count<1||row.visitor_count>20) return json({error:"Проверьте заполнение формы и количество посетителей (1–20)"},400);
      const {data,error}=await db.from("kuka_orders").insert(row).select().single();
      if(error) throw error;
      return json({booking:data},201);
    }
    if(body.action==="update" && session.role==="admin"){
      if(!["bookings","kuka_orders"].includes(body.table)||!["pending","approved","rejected","cancelled","completed"].includes(body.status)) return json({error:"Недопустимое действие"},400);
      const {data,error}=await db.from(body.table).update({status:body.status,updated_at:new Date().toISOString()}).eq("id",body.id).select().single();
      if(error) throw error;
      return json({booking:data});
    }
    return json({error:"Недостаточно прав или неизвестное действие"},403);
  } catch(e) {
    console.error(e);
    return json({error:"Ошибка обработки запроса"},500);
  }
});
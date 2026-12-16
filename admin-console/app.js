const $ = (id) => document.getElementById(id);
const state = { view: "messages", appId: new URLSearchParams(location.search).get("appId") || "", offset: 0, limit: 50, total: 0 };
$("app-id").value = state.appId;
const esc = (value) => String(value ?? "—").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const date = (value) => value ? new Intl.DateTimeFormat("fa-IR",{dateStyle:"medium",timeStyle:"short"}).format(new Date(value)) : "—";
function setStatus(ok, text) { $("status-dot").classList.toggle("muted", !ok); $("status-text").textContent=text; $("metric-status").textContent=ok?"متصل":"قطع"; }
function setError(message="") { $("error").hidden=!message; $("error").textContent=message; }
function render(rows) {
  const messages = state.view === "messages";
  $("table-head").innerHTML = messages
    ? "<tr><th>فرستنده</th><th>شناسه تلگرام</th><th>نام کاربری اجتماعی</th><th>متن پیام</th><th>شناسه گفت‌وگو</th><th>زمان</th></tr>"
    : "<tr><th>شرکت‌کننده اول</th><th>تلگرام اول</th><th>شرکت‌کننده دوم</th><th>تلگرام دوم</th><th>آخرین پیام</th><th>تعداد پیام</th><th>آخرین فعالیت</th></tr>";
  if (!rows.length) { $("table-body").innerHTML='<tr><td class="empty" colspan="7">موردی پیدا نشد.</td></tr>'; }
  else $("table-body").innerHTML=rows.map(row => messages
    ? `<tr><td>${esc(row.senderName)}</td><td dir="ltr">${esc(row.telegramId)}</td><td dir="ltr">${esc(row.socialUsername)}</td><td class="message-cell">${esc(row.body)}</td><td dir="ltr">${esc(row.conversationId)}</td><td>${esc(date(row.createdAt))}</td></tr>`
    : `<tr><td>${esc(row.participantOneName)}</td><td dir="ltr">${esc(row.participantOneTelegramId)}</td><td>${esc(row.participantTwoName)}</td><td dir="ltr">${esc(row.participantTwoTelegramId)}</td><td class="message-cell">${esc(row.lastMessage)}</td><td>${esc(row.messageCount)}</td><td>${esc(date(row.lastMessageAt || row.updatedAt))}</td></tr>`
  ).join("");
  $("metric-count").textContent=String(rows.length);
  $("page-info").textContent=`صفحه ${Math.floor(state.offset/state.limit)+1}`;
  $("prev").disabled=state.offset===0;
  $("next").disabled=rows.length<state.limit;
}
async function load() {
  state.appId=$("app-id").value.trim();
  if (!state.appId) { setError("شناسه برنامه را وارد کنید."); return; }
  setError(""); $("connect-btn").disabled=true; $("search-btn").disabled=true;
  try {
    const params=new URLSearchParams({limit:String(state.limit),offset:String(state.offset)});
    const search=$("search").value.trim(); if(search) params.set("search",search);
    if(state.view==="messages") {
      if($("from-date").value) params.set("from",new Date($("from-date").value+"T00:00:00").toISOString());
      if($("to-date").value) params.set("to",new Date($("to-date").value+"T23:59:59.999").toISOString());
    }
    const response=await fetch(`/admin/apps/${encodeURIComponent(state.appId)}/${state.view}?${params}`,{method:"GET",credentials:"same-origin",headers:{"Accept":"application/json"}});
    const payload=await response.json().catch(()=>({}));
    if(response.status===401) throw new Error("نشست مدیر معتبر نیست؛ ابتدا از طریق سامانه میزبان وارد شوید.");
    if(response.status===403) throw new Error("این مدیر به برنامه انتخاب‌شده دسترسی ندارد.");
    if(!response.ok) throw new Error(payload.error || `خطای سرور (${response.status})`);
    const page=payload.data;
    if(!page || !Array.isArray(page.items)) throw new Error("ساختار پاسخ API معتبر نیست.");
    render(page.items); setStatus(true,"اتصال برقرار است");
  } catch(error) { setStatus(false,"خطا در اتصال"); setError(error.message || "خطای نامشخص"); }
  finally { $("connect-btn").disabled=false; $("search-btn").disabled=false; }
}
document.querySelectorAll("[data-view]").forEach(button=>button.addEventListener("click",()=>{
  state.view=button.dataset.view; state.offset=0;
  document.querySelectorAll("[data-view]").forEach(item=>item.classList.toggle("active",item===button));
  const title=state.view==="messages"?"پیام‌ها":"گفت‌وگوها";
  $("page-title").textContent=title; $("table-title").textContent=state.view==="messages"?"آخرین پیام‌ها":"گفت‌وگوها";
  $("metric-view").textContent=title; $("from-date").disabled=state.view!=="messages"; $("to-date").disabled=state.view!=="messages";
  load();
}));
$("connect-btn").addEventListener("click",()=>{state.offset=0;load()});
$("search-btn").addEventListener("click",()=>{state.offset=0;load()});
$("search").addEventListener("keydown",event=>{if(event.key==="Enter"){state.offset=0;load()}});
$("prev").addEventListener("click",()=>{state.offset=Math.max(0,state.offset-state.limit);load()});
$("next").addEventListener("click",()=>{state.offset+=state.limit;load()});
$("metric-view").textContent="پیام‌ها";

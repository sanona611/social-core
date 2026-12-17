const $=id=>document.getElementById(id);
const S={view:"messages",appId:new URLSearchParams(location.search).get("appId")||"",offset:0,limit:50,users:[]};
$("app-id").value=S.appId;
const esc=v=>String(v??"—").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const dt=v=>v?new Intl.DateTimeFormat(window.AdminI18n?.locale||"fa-IR",{dateStyle:"medium",timeStyle:"short"}).format(new Date(v)):"—";
document.addEventListener("admin-language-change",()=>{if(S.appId)load();});
function err(m=""){$("error").hidden=!m;$("error").textContent=m}
function status(ok,t){$("status-dot").classList.toggle("muted",!ok);$("status-text").textContent=t;$("metric-status").textContent=ok?"متصل":"قطع"}
async function api(path,p=new URLSearchParams()){const r=await fetch(path+(p.size?"?"+p:""),{credentials:"same-origin"}),j=await r.json().catch(()=>({}));if(!r.ok)throw Error(j.error||"HTTP "+r.status);return j.data}
const base=()=>'/admin/apps/'+encodeURIComponent(S.appId);
async function users(){const page=await api(base()+'/users?limit=100&offset=0'),a=page.items,s=$("user-filter"),v=s.value;S.users=a;s.innerHTML='<option value="">همه کاربران</option>'+a.map(x=>'<option value="'+esc(x.appUserId)+'">'+esc(x.displayName)+(x.telegramUsername?' (@'+esc(x.telegramUsername)+')':'')+'</option>').join("");if(a.some(x=>x.appUserId===v))s.value=v}
function render(a){
 const m=S.view==="messages",c=S.view==="conversations",u=S.view==="users";
 $("table-head").innerHTML=m?"<tr><th>فرستنده</th><th>شناسه تلگرام</th><th>یوزرنیم تلگرام</th><th>نام کاربری اجتماعی</th><th>متن پیام</th><th>گفت‌وگو</th><th>زمان</th></tr>":c?"<tr><th>شرکت‌کننده اول</th><th>شناسه تلگرام</th><th>یوزرنیم تلگرام</th><th>شرکت‌کننده دوم</th><th>شناسه تلگرام</th><th>یوزرنیم تلگرام</th><th>آخرین پیام</th><th>تعداد</th><th>آخرین فعالیت</th></tr>":"<tr><th>نام نمایشی</th><th>یوزرنیم تلگرام</th><th>شناسه تلگرام</th><th>نام کاربری اجتماعی</th><th>شناسه داخلی</th><th>آخرین بروزرسانی</th><th>جزئیات</th></tr>";
 $("table-body").innerHTML=a.length?a.map(x=>m?'<tr><td>'+esc(x.senderName)+'</td><td dir="ltr">'+esc(x.telegramId)+'</td><td dir="ltr">'+(x.telegramUsername?'@'+esc(x.telegramUsername):'—')+'</td><td dir="ltr">'+esc(x.socialUsername)+'</td><td class="message-cell">'+esc(x.body)+'</td><td dir="ltr">'+esc(x.conversationId)+'</td><td>'+esc(dt(x.createdAt))+'</td></tr>':c?'<tr><td>'+esc(x.participantOneName)+'</td><td dir="ltr">'+esc(x.participantOneTelegramId)+'</td><td dir="ltr">'+(x.participantOneTelegramUsername?'@'+esc(x.participantOneTelegramUsername):'—')+'</td><td>'+esc(x.participantTwoName)+'</td><td dir="ltr">'+esc(x.participantTwoTelegramId)+'</td><td dir="ltr">'+(x.participantTwoTelegramUsername?'@'+esc(x.participantTwoTelegramUsername):'—')+'</td><td>'+esc(x.lastMessage)+'</td><td>'+esc(x.messageCount)+'</td><td>'+esc(dt(x.lastMessageAt||x.updatedAt))+'</td></tr>':'<tr class="user-row"><td>'+esc(x.displayName)+'</td><td dir="ltr">'+(x.telegramUsername?'@'+esc(x.telegramUsername):'—')+'</td><td dir="ltr">'+esc(x.telegramId)+'</td><td dir="ltr">'+esc(x.socialUsername)+'</td><td class="id-cell" dir="ltr">'+esc(x.appUserId)+'</td><td>'+esc(dt(x.updatedAt))+'</td><td><button class="open-user" data-user="'+esc(x.appUserId)+'">مشاهده پرونده</button></td></tr>').join(""):'<tr><td class="empty" colspan="'+(m?7:c?9:7)+'">موردی پیدا نشد.</td></tr>';
 if(u){$("table-body").querySelectorAll("[data-user]").forEach(el=>el.addEventListener("click",e=>{const id=e.currentTarget.dataset.user;if(id)showUser(id)}))}
 $("metric-count").textContent=a.length;$("page-info").textContent='صفحه '+(S.offset/S.limit+1);$("prev").disabled=!S.offset;$("next").disabled=a.length<S.limit;
}
async function load(){
 S.appId=$("app-id").value.trim();if(!S.appId)return err("شناسه برنامه را وارد کنید.");err("");
 try{
  const p=new URLSearchParams({limit:S.limit,offset:S.offset}),s=$("search").value.trim(),u=$("user-filter").value,sf=$("search-field").value;
  if(s&&!sf)return err("ابتدا ستون موردنظر برای جست‌وجو را انتخاب کنید.");
  if(s)p.set("search",s);if(s)p.set("searchField",sf);if(u&&S.view!=="users")p.set("userId",u);
  if(S.view==="messages"){if($("from-date").value)p.set("from",new Date($("from-date").value+"T00:00:00").toISOString());if($("to-date").value)p.set("to",new Date($("to-date").value+"T23:59:59.999").toISOString())}
  const data=await api(base()+'/'+S.view,p);render(data.items);status(true,"اتصال برقرار است");
 }catch(e){status(false,"خطا در اتصال");err(e.message)}
}
function setView(view){
 S.view=view;S.offset=0;$("detail-panel").hidden=true;$("list-panel").hidden=false;
 document.querySelectorAll("[data-view]").forEach(x=>x.classList.toggle("active",x.dataset.view===view));
 const labels={messages:"پیام‌ها",conversations:"گفت‌وگوها",users:"کاربران"};
 $("page-title").textContent=$("table-title").textContent=labels[view];$("metric-view").textContent=labels[view];
 $("table-hint").textContent=view==="users"?"برای مشاهده پرونده کامل روی کاربر کلیک کنید.":"فیلتر بر اساس کاربر، جست‌وجو و بازه زمانی";
 $("user-filter").hidden=view==="users";$("search-field").querySelector('option[value="messageText"]').disabled=view==="users";if(view==="users"&&$("search-field").value==="messageText")$("search-field").value="";$("from-date").hidden=$("to-date").hidden=view!=="messages";
 $("from-date").disabled=$("to-date").disabled=view!=="messages";load();
}
async function showUser(id){
 err("");$("list-panel").hidden=true;$("detail-panel").hidden=false;$("detail-content").innerHTML='<p class="loading">در حال دریافت پرونده کاربر...</p>';
 try{
  const d=await api(base()+'/users/'+encodeURIComponent(id)),p=d.profile;
  $("detail-title").textContent=p.displayName;$("detail-subtitle").textContent='شناسه داخلی: '+p.appUserId;
  const stats='<div class="detail-stats"><article><span>دوستان</span><strong>'+d.stats.friendCount+'</strong></article><article><span>پیام‌های اخیر</span><strong>'+d.stats.messageCount+'</strong></article><article><span>گفت‌وگوها</span><strong>'+d.stats.conversationCount+'</strong></article></div>';
  const profile='<section class="detail-section"><h3>اطلاعات حساب</h3><div class="profile-grid">'+[['نام نمایشی',p.displayName],['یوزرنیم تلگرام',p.telegramUsername?'@'+p.telegramUsername:'—'],['شناسه تلگرام',p.telegramId],['نام کاربری Social Core',p.socialUsername?'@'+p.socialUsername:'—'],['شناسه کاربر',p.appUserId],['بیوگرافی',p.bio],['تاریخ ایجاد',dt(p.createdAt)],['آخرین بروزرسانی',dt(p.updatedAt)]].map(([k,v])=>'<div><small>'+esc(k)+'</small><strong>'+esc(v)+'</strong></div>').join('')+'</div></section>';
  const friends='<section class="detail-section"><h3>دوستان ('+d.friends.length+')</h3>'+(d.friends.length?'<div class="table-wrap"><table><thead><tr><th>نام</th><th>یوزرنیم تلگرام</th><th>نام کاربری Social Core</th><th>از تاریخ</th></tr></thead><tbody>'+d.friends.map(f=>'<tr><td>'+esc(f.displayName)+'</td><td dir="ltr">'+(f.telegramUsername?'@'+esc(f.telegramUsername):'—')+'</td><td dir="ltr">'+(f.socialUsername?'@'+esc(f.socialUsername):'—')+'</td><td>'+esc(dt(f.since))+'</td></tr>').join('')+'</tbody></table></div>':'<p class="empty">هنوز دوستی ثبت نشده است.</p>')+'</section>';
  const messages='<section class="detail-section"><h3>تاریخچه پیام‌ها (۱۰۰ پیام اخیر)</h3>'+(d.messages.length?'<div class="history">'+d.messages.map(m=>'<article class="history-item '+(m.senderId===p.appUserId?'mine':'theirs')+'"><header><strong>'+esc(m.senderName)+'</strong><span>گفت‌وگو با '+esc(m.otherUserName)+'</span><time>'+esc(dt(m.createdAt))+'</time></header><p>'+esc(m.body)+'</p><small dir="ltr">'+esc(m.conversationId)+'</small></article>').join('')+'</div>':'<p class="empty">پیامی برای این کاربر ثبت نشده است.</p>')+'</section>';
  $("detail-content").innerHTML=stats+profile+friends+messages;status(true,"اتصال برقرار است");
 }catch(e){$("detail-content").innerHTML='<div class="error">'+esc(e.message)+'</div>'}
}
document.querySelectorAll("[data-view]").forEach(b=>b.onclick=()=>setView(b.dataset.view));
$("connect-btn").onclick=async()=>{S.offset=0;S.appId=$("app-id").value.trim();try{await users();await load()}catch(e){err(e.message)}};
$("search-btn").onclick=()=>{S.offset=0;load()};$("search").oninput=updateSuggestions;$("search-field").onchange=()=>{updateSuggestions();$("search").placeholder=searchPlaceholder()};$("search").onkeydown=e=>{if(e.key==="Enter"){S.offset=0;load()}};
$("user-filter").onchange=()=>{S.offset=0;load()};$("prev").onclick=()=>{S.offset=Math.max(0,S.offset-S.limit);load()};$("next").onclick=()=>{S.offset+=S.limit;load()};
$("back-users").onclick=()=>{setView("users")};$("metric-view").textContent="پیام‌ها";

function searchPlaceholder(){return ({name:"نام کاربر را وارد کنید...",telegramId:"شناسه تلگرام را وارد کنید...",telegramUsername:"یوزرنیم تلگرام را وارد کنید...",messageText:"بخشی از متن پیام را وارد کنید..."})[$("search-field").value]||"ابتدا ستون جست‌وجو را انتخاب کنید..."}
function updateSuggestions(){const field=$("search-field").value,q=$("search").value.trim().toLocaleLowerCase();if(!field){$("search-suggestions").innerHTML="";return}const values=S.users.map(x=>field==="name"?x.displayName:field==="telegramId"?x.telegramId:field==="telegramUsername"?(x.telegramUsername?"@"+x.telegramUsername:null):null).filter(Boolean);const unique=[...new Set(values)].filter(v=>String(v).toLocaleLowerCase().includes(q)).slice(0,12);$("search-suggestions").innerHTML=unique.map(v=>'<option value="'+esc(v)+'"></option>').join("")}

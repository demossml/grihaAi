/**
 * HTML templates for Telegram Widgets (Bot API 10.4).
 * One self-contained offline document per widget: no external resources, no
 * network APIs, no secrets. State is read from TelegramWidget.chatData and
 * refreshed through TelegramWidget.request().
 */
import type { TelegramWidgetKind, TelegramWidgetState } from "./TelegramWidgetService.js";

export interface RenderedWidget {
  html: string;
  caption: string;
}

const BASE_CSS = `
body{margin:0;padding:10px 12px;font:13px/1.35 system-ui,sans-serif;color:var(--tg-theme-text-color);background:transparent}
h3{margin:0 0 8px;font-size:15px}
.row{display:flex;justify-content:space-between;gap:8px;margin:4px 0}
.muted{color:var(--tg-theme-hint-color);font-size:12px}
.bar{height:6px;border-radius:3px;background:var(--tg-theme-secondary-bg-color);overflow:hidden;margin:2px 0 7px}
.bar>i{display:block;height:100%;background:var(--tg-theme-button-color)}
button{margin:5px 6px 0 0;padding:6px 10px;border-radius:8px;border:0;background:var(--tg-theme-button-color);color:var(--tg-theme-button-text-color);font:inherit}
button.sec{background:var(--tg-theme-secondary-bg-color);color:var(--tg-theme-text-color)}
`.trim();

const BASE_SCRIPT = `
const W=window.TelegramWidget;
function S(){try{return JSON.parse(W.chatData||"{}")}catch(e){return {}}}
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]))}
function money(n,c){return Number(n||0).toFixed(2)+" "+(c||"₽")}
function act(d){W.request(d).then(()=>{}).catch(()=>{})}
`.trim();

function financeHtml(state: Extract<TelegramWidgetState, { v: 1; kind: "finance" }>): string {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}</style></head><body>
<h3>Финансы</h3><div id="root">Загрузка…</div>
<button onclick="act('refresh')">Обновить</button>
<script>${BASE_SCRIPT}
function render(){
 const s=S();const c=s.categories||[];const total=Number(s.total||0);const budget=Number(s.budget||0);
 let h='<div class="row"><span>Расходы</span><b>'+esc(money(total,s.currency))+'</b></div>';
 if(budget>0){const p=Math.min(100,Math.round(total/budget*100));h+='<div class="muted">Бюджет '+esc(money(budget,s.currency))+' · '+p+'%</div><div class="bar"><i style="width:'+p+'%"></i></div>';}
 const max=Math.max(1,...c.map(x=>Number(x.amount||0)));
 for(const x of c){const p=Math.round(Number(x.amount||0)/max*100);h+='<div class="row"><span>'+esc(x.name)+'</span><span>'+esc(money(x.amount,s.currency))+'</span></div><div class="bar"><i style="width:'+p+'%"></i></div>';}
 if(c.length===0)h+='<div class="muted">Расходов за период нет.</div>';
 document.getElementById("root").innerHTML=h;
}
W.onEvent&&W.onEvent("chatDataChanged",render);render();
</script></body></html>`;
  return html;
}

function approvalHtml(state: Extract<TelegramWidgetState, { v: 1; kind: "approval" }>): RenderedWidget {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}</style></head><body>
<h3>Согласования</h3><div id="root">Загрузка…</div>
<script>${BASE_SCRIPT}
function render(){
 const s=S();const items=s.items||[];let h="";
 for(const x of items){
  const st=x.status==="pending"?"ожидает":x.status==="approved"?"одобрено":x.status==="denied"?"отклонено":esc(x.status);
  h+='<div class="row"><span>'+esc(x.title)+'</span><span class="muted">'+esc(st)+'</span></div>';
  if(x.status==="pending")h+='<button onclick="act(\\'approve:'+esc(x.id)+'\\')">Одобрить</button><button class="sec" onclick="act(\\'deny:'+esc(x.id)+'\\')">Отклонить</button>';
 }
 if(items.length===0)h+='<div class="muted">Нет ожидающих согласований.</div>';
 h+='<div><button class="sec" onclick="act(\\'refresh\\')">Обновить</button></div>';
 document.getElementById("root").innerHTML=h;
}
W.onEvent&&W.onEvent("chatDataChanged",render);render();
</script></body></html>`;
  const pending = state.items.filter((item) => item.status === "pending").length;
  return { html, caption: `Согласования: ${pending} ожидает, всего ${state.items.length}` };
}

function receiptHtml(state: Extract<TelegramWidgetState, { v: 1; kind: "receipt" }>): RenderedWidget {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}</style></head><body>
<h3>Сверка чеков</h3><div id="root">Загрузка…</div>
<script>${BASE_SCRIPT}
function render(){
 const s=S();const items=s.items||[];let h="";
 for(const x of items){
  h+='<div class="row"><span>'+esc(x.merchant)+'</span><span>'+esc(money(x.amount,x.currency))+'</span></div>';
  h+='<div class="muted">'+esc(x.status||"needs_review")+'</div>';
  if(x.status==="needs_review")h+='<button onclick="act(\\'confirm:'+esc(x.id)+'\\')">Подтвердить</button><button class="sec" onclick="act(\\'skip:'+esc(x.id)+'\\')">Пропустить</button>';
 }
 if(items.length===0)h+='<div class="muted">Нет чеков для сверки.</div>';
 h+='<div><button class="sec" onclick="act(\\'refresh\\')">Обновить</button></div>';
 document.getElementById("root").innerHTML=h;
}
W.onEvent&&W.onEvent("chatDataChanged",render);render();
</script></body></html>`;
  return { html, caption: `Сверка чеков: ${state.items.length} позиций` };
}

function groupStatusHtml(state: Extract<TelegramWidgetState, { v: 1; kind: "group_status" }>): RenderedWidget {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}</style></head><body>
<h3>Статус групп</h3><div id="root">Загрузка…</div>
<button onclick="act('refresh')">Обновить</button>
<script>${BASE_SCRIPT}
function render(){
 const s=S();const g=s.groups||[];
 let h='<div class="row"><span>Очередь</span><b>'+esc(s.queue||0)+'</b></div><div class="row"><span>Handoff</span><b>'+esc(s.handoffs||0)+'</b></div>';
 for(const x of g)h+='<div class="row"><span>'+esc(x.title)+'</span><span class="muted">'+esc(x.messages||0)+' сообщений</span></div>';
 if(g.length===0)h+='<div class="muted">Нет активных групп.</div>';
 document.getElementById("root").innerHTML=h;
}
W.onEvent&&W.onEvent("chatDataChanged",render);render();
</script></body></html>`;
  return {
    html,
    caption: `Статус: ${state.groups.length} групп, очередь ${state.queue}, handoff ${state.handoffs}`,
  };
}

export function renderWidget(kind: TelegramWidgetKind, state: TelegramWidgetState): RenderedWidget {
  if (kind === "finance" && state.kind === "finance") {
    const html = financeHtml(state);
    return {
      html,
      caption: `Финансы: ${state.total.toFixed(2)} ${state.currency ?? "₽"}${
        state.budget ? ` из ${state.budget.toFixed(2)}` : ""
      }`,
    };
  }
  if (kind === "approval" && state.kind === "approval") return approvalHtml(state);
  if (kind === "receipt" && state.kind === "receipt") return receiptHtml(state);
  if (kind === "group_status" && state.kind === "group_status") return groupStatusHtml(state);
  throw new Error(`widget state kind mismatch: ${kind}`);
}

export function fallbackWidgetText(kind: TelegramWidgetKind, state: TelegramWidgetState): string {
  return renderWidget(kind, state).caption;
}

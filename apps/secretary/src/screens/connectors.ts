/** OAuth connectors, linked environments and MCP catalog screens (pure renderers). */
import { esc } from "../lib/html.js";

export interface ConnectorSummary {
  provider: string;
  title: string;
  description: string;
  configured: boolean;
  connected: boolean;
  status: string;
  scopes: string[];
  accountLabel?: string;
  supportsCalendar: boolean;
  supportsEmail: boolean;
}

export interface ConnectorResult {
  title: string;
  lines: string[];
}

export interface EnvironmentSummary {
  id: string;
  name: string;
  baseUrl: string;
  modeCeiling: string;
  scopes: string[];
  hasToken: boolean;
  createdAt: string;
}

export interface McpToolSummary {
  name: string;
  description: string;
}

export function connectorsScreenHtml(input: { connectors: ConnectorSummary[]; result: ConnectorResult | null }): string {
  const cards = input.connectors.map((item) => {
    const status = !item.configured ? "Не настроен на сервере" : item.connected ? "Подключён" : "Не подключён";
    const actions: string[] = [];
    if (!item.connected) {
      actions.push(`<button class="btn small" data-action="connector-connect" data-provider="${esc(item.provider)}">Подключить</button>`);
    } else {
      actions.push(`<button class="btn small sec" data-action="connector-disconnect" data-provider="${esc(item.provider)}">Отключить</button>`);
      if (item.supportsCalendar) {
        actions.push(`<button class="btn small sec" data-action="connector-calendar" data-provider="${esc(item.provider)}">События</button>`);
      }
      if (item.supportsEmail) {
        actions.push(`<button class="btn small sec" data-action="connector-email" data-provider="${esc(item.provider)}">Письма</button>`);
      }
    }
    return `<div class="card flat" style="margin-bottom:8px">
      <div class="card-title">${esc(item.title)}</div>
      <div class="tiny">${esc(item.description)}</div>
      <div class="kv-line"><span>Статус</span><span>${esc(status)}</span></div>
      ${item.accountLabel ? `<div class="kv-line"><span>Аккаунт</span><span>${esc(item.accountLabel)}</span></div>` : ""}
      <div class="btn-row" style="margin-top:8px">${actions.join("")}</div>
    </div>`;
  }).join("");
  return `<div class="card">
      <div class="card-title">OAuth-коннекторы</div>
      <div class="tiny">Календарь и почта подключаются с OAuth; токены хранятся зашифрованно, доступ только на чтение.</div>
      <div style="margin-top:10px">${cards || `<div class="empty"><div class="tiny">Коннекторы недоступны</div></div>`}</div>
    </div>
    ${input.result ? `<div class="card"><div class="card-title">${esc(input.result.title)}</div>${input.result.lines.map((line) => `<div class="kv-line"><span>${esc(line)}</span></div>`).join("")}</div>` : ""}`;
}

export function environmentsScreenHtml(input: { environments: EnvironmentSummary[]; mcpTools: McpToolSummary[] }): string {
  const envs = input.environments.length
    ? input.environments.map((env) => `<div class="card flat" style="margin-bottom:8px">
        <div class="row between"><b>${esc(env.name)}</b><span class="chip ok">${esc(env.modeCeiling)}</span></div>
        <div class="tiny">${esc(env.baseUrl)}</div>
        <div class="kv-line"><span>Scopes</span><span>${esc(env.scopes.join(", "))}</span></div>
        <div class="row-actions"><button class="btn small sec" data-action="environment-revoke" data-id="${esc(env.id)}">Отключить</button></div>
      </div>`).join("")
    : `<div class="empty"><div class="tiny">Linked environments не добавлены</div></div>`;
  const tools = input.mcpTools.length
    ? input.mcpTools.map((tool) => `<div class="kv-line"><span>${esc(tool.name)}</span><span class="tiny">${esc(tool.description)}</span></div>`).join("")
    : `<div class="tiny">MCP-каталог недоступен</div>`;
  return `<div class="card">
      <div class="card-title">Linked environments</div>
      <div class="tiny">Другие инсталляции Гриши: связь по scoped-token и mode ceiling, токен хранится на сервере.</div>
      <div style="margin-top:10px">${envs}</div>
    </div>
    <div class="card">
      <label class="field-label">Название окружения</label><input id="env-name" type="text" placeholder="office-vps" />
      <label class="field-label" style="margin-top:8px">Base URL</label><input id="env-url" type="url" placeholder="https://griha.example.com" />
      <label class="field-label" style="margin-top:8px">Scoped token</label><input id="env-token" type="password" placeholder="token" autocomplete="off" />
      <label class="field-label" style="margin-top:8px">Mode ceiling</label>
      <select id="env-mode"><option value="standard">standard</option><option value="read">read</option><option value="supervised">supervised</option><option value="full">full</option></select>
      <div class="btn-row" style="margin-top:10px"><button class="btn small" data-action="environment-add">Добавить окружение</button></div>
    </div>
    <div class="card">
      <div class="card-title">MCP-инструменты</div>
      <div class="tiny">JSON-RPC endpoint: <code>/mcp</code> · доступ по scoped OAuth/API key</div>
      <div style="margin-top:8px">${tools}</div>
    </div>`;
}

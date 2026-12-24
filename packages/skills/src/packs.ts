/**
 * Curated skill packs: named sets of bundled skills that space owners/admins
 * can enable or disable for a space in a single operation.
 */
export interface SkillPack {
  id: string;
  name: string;
  description: string;
  skills: readonly string[];
}

export const SKILL_PACKS: readonly SkillPack[] = [
  {
    id: "executive",
    name: "Руководитель",
    description: "Ежедневные сводки, делегирование, контакты и контроль договорённостей.",
    skills: [
      "daily-briefing",
      "owner-daily-brief",
      "delegation-triage",
      "contact-context-briefing",
      "commitment-tracking",
      "focus-time-protection",
    ],
  },
  {
    id: "meetings",
    name: "Встречи",
    description: "Подготовка, заметки, протоколы и follow-up по встречам.",
    skills: [
      "meeting-prep",
      "meeting-notes",
      "meeting-minutes",
      "meeting-followup",
      "commitment-tracking",
      "calendar-scheduling",
    ],
  },
  {
    id: "finance",
    name: "Финансы",
    description: "Расходы, счета, OCR документов, категоризация и финансовые отчёты.",
    skills: [
      "expenses",
      "document-intake-ocr",
      "expense-invoice-tracking",
      "transaction-categorization",
      "invoice-followup",
      "financial-report",
      "anomaly-watch",
      "approval-thresholds",
    ],
  },
  {
    id: "sales",
    name: "Продажи и клиенты",
    description: "Заметки о клиентах, отчёты продаж, документы и брифинги перед контактом.",
    skills: [
      "client-notes-crm",
      "sales-report",
      "document-drafting",
      "contact-context-briefing",
      "calendar-scheduling",
    ],
  },
];

export function listSkillPacks(): SkillPack[] {
  return SKILL_PACKS.map((pack) => ({ ...pack, skills: [...pack.skills] }));
}

export function getSkillPack(id: string): SkillPack | undefined {
  return SKILL_PACKS.find((pack) => pack.id === id);
}

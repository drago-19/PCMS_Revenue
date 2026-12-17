import { query, queryOne, type Queryable } from "./db";

const SETTING_KEY = "accounting_auto_journal";

export interface AccountingAutoJournalSettings {
  /** สร้างสมุดรายวัน UV/PV อัตโนมัติจากบิลค่าใช้จ่าย (ค่าเริ่มต้น = เปิด) */
  autoJournalFromExpenses: boolean;
}

const DEFAULT_SETTINGS: AccountingAutoJournalSettings = {
  autoJournalFromExpenses: true,
};

export async function getAccountingAutoJournalSettings(
  db?: Queryable,
): Promise<AccountingAutoJournalSettings> {
  try {
    const row = await queryOne<{ value_json: unknown }>(
      "SELECT value_json FROM app_settings WHERE setting_key = $1",
      [SETTING_KEY],
      db,
    );
    if (!row?.value_json) return DEFAULT_SETTINGS;
    const parsed =
      typeof row.value_json === "string"
        ? (JSON.parse(row.value_json) as Record<string, unknown>)
        : (row.value_json as Record<string, unknown>);
    return {
      autoJournalFromExpenses:
        typeof parsed.autoJournalFromExpenses === "boolean"
          ? parsed.autoJournalFromExpenses
          : DEFAULT_SETTINGS.autoJournalFromExpenses,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveAccountingAutoJournalSettings(
  input: Partial<AccountingAutoJournalSettings>,
  actor = "admin",
): Promise<AccountingAutoJournalSettings> {
  const current = await getAccountingAutoJournalSettings();
  const next: AccountingAutoJournalSettings = {
    autoJournalFromExpenses:
      typeof input.autoJournalFromExpenses === "boolean"
        ? input.autoJournalFromExpenses
        : current.autoJournalFromExpenses,
  };
  await query(
    `CREATE TABLE IF NOT EXISTS app_settings (
       setting_key TEXT PRIMARY KEY,
       value_json JSONB NOT NULL DEFAULT '{}',
       updated_by TEXT NOT NULL DEFAULT 'system',
       updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
     )`,
    [],
  );
  await query(
    `INSERT INTO app_settings (setting_key, value_json, updated_by, updated_at)
     VALUES ($1, $2::jsonb, $3, now())
     ON CONFLICT (setting_key) DO UPDATE SET
       value_json = EXCLUDED.value_json,
       updated_by = EXCLUDED.updated_by,
       updated_at = now()`,
    [SETTING_KEY, JSON.stringify(next), actor],
  );
  return next;
}

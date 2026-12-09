import { getCalendarWeeksForMonth, monthKeyFor, monthPartsFromKey, parseDateOnly } from "./harbor-domain";
import { buildProjectedAmounts } from "./schedule";
import type { AppSettings, DockItemState, SpendLogEntry } from "./types";

export function monthKey(date: Date) {
  return monthKeyFor(date.getFullYear(), date.getMonth());
}

export function monthKeys(start: string, end: string) {
  const { year, month } = monthPartsFromKey(start);
  const keys: string[] = [];
  for (const date = new Date(year, month, 1); monthKey(date) <= end; date.setMonth(date.getMonth() + 1)) {
    keys.push(monthKey(date));
  }
  return keys;
}

function groupByMonth<T extends { monthKey: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const month = groups.get(row.monthKey);
    if (month) month.push(row);
    else groups.set(row.monthKey, [row]);
  }
  return groups;
}

export function cardLogsByForecastMonth(logs: SpendLogEntry[]) {
  const grouped = new Map<string, SpendLogEntry[]>();
  for (const log of logs) {
    if (log.paymentMethod === "checking") continue;
    const date = parseDateOnly(log.date);
    const purchaseMonth = date ? monthKey(date) : log.monthKey;
    const keys = purchaseMonth === log.monthKey ? [log.monthKey] : [log.monthKey, purchaseMonth];
    for (const key of keys) {
      const rows = grouped.get(key);
      if (rows) rows.push(log);
      else grouped.set(key, [log]);
    }
  }
  return grouped;
}

export function buildActivityPlans(
  settings: AppSettings,
  keys: string[],
  amounts: Record<string, Record<string, Record<number, number>>>,
) {
  return keys.map(key => {
    const { year, month } = monthPartsFromKey(key);
    const weeks = getCalendarWeeksForMonth(year, month);
    return { monthKey: key, year, month, weeks, amounts: buildProjectedAmounts(settings, weeks, month, amounts[key] ?? {}) };
  });
}

export function attachMonthActivity(plans: ReturnType<typeof buildActivityPlans>, logs: SpendLogEntry[], states: DockItemState[]) {
  const logsByMonth = groupByMonth(logs);
  const statesByMonth = groupByMonth(states);
  return plans.map(plan => ({
    ...plan,
    spendLogs: logsByMonth.get(plan.monthKey) ?? [],
    dockStates: statesByMonth.get(plan.monthKey) ?? [],
  }));
}

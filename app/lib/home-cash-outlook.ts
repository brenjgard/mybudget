import { budgetRepo } from "./repositories/budget-repo";
import { buildDockForecast, getCalendarWeeksForRange, parseDateOnly } from "./harbor-domain";
import { currentDockWeekOffset, pastOccurrenceStates } from "./dock-reconciliation";
import type { AppSettings, DockItemState } from "./types";
import type { HarborCashEvent, HarborWeekForecast } from "./harbor-domain";

export function lowestDockPoint(weeks: HarborWeekForecast[], balance: number, anchor: Date) {
  return weeks.reduce((low, week) => week.lowest < low.balance ? { balance: week.lowest, date: week.lowestDate } : low,
    { balance: weeks[0]?.lowest ?? balance, date: weeks[0]?.lowestDate ?? anchor });
}

type CheckingAnchor = { balance: number | null; updatedAt?: string };

export function homeCashWindow(checking: CheckingAnchor, today: Date) {
  const anchor = parseDateOnly(checking.updatedAt) ?? new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const offset = currentDockWeekOffset(anchor, today);
  const weeks = getCalendarWeeksForRange(anchor, offset + 8);
  return { anchor, offset, weeks, end: weeks[weeks.length - 1].end };
}

export function buildHomeCashOutlook(settings: AppSettings, checking: CheckingAnchor, window: ReturnType<typeof homeCashWindow>, events: HarborCashEvent[]) {
  const { anchor, offset, weeks, end } = window;
  const balance = checking.balance ?? settings.checkingBalance;
  const forecast = buildDockForecast(events.filter(event => event.date >= anchor), balance, weeks).slice(offset);
  return { balance, updatedAt: checking.updatedAt, end, events, forecast,
    lowest: lowestDockPoint(forecast, balance, anchor), ending: forecast.at(-1)?.ending ?? balance };
}

// Both Home and Dock preserve unresolved history before advancing the checking snapshot.
export async function saveReconciledChecking(balance: number, events: HarborCashEvent[], saveState: (state: DockItemState) => Promise<unknown> = budgetRepo.saveDockItemState) {
  if (!Number.isFinite(balance)) throw new Error("Enter a valid checking balance.");
  const now = new Date();
  const past = pastOccurrenceStates(events, new Date(now.getFullYear(), now.getMonth(), now.getDate()));
  for (const state of past) await saveState(state);
  const saved = await budgetRepo.saveCheckingAnchor(balance);
  return { saved, past };
}

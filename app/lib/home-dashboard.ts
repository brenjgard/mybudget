import { budgetRepo } from "./repositories/budget-repo";
import { needsOnboarding } from "./onboarding-state";
import { attachMonthActivity, buildActivityPlans, cardLogsByForecastMonth, monthKey, monthKeys } from "./activity-forecast";
import {
  buildCardObligations, buildCashEvents, buildCurrentForwardBudgetSummary, buildScheduledCardPaymentEvents,
  cardCycleForDate, parseDateOnly,
} from "./harbor-domain";
import { mergeDockEvents } from "./dock-view";
import { forecastHistoryStart } from "./forecast-history";
import { buildHomeCashOutlook, homeCashWindow } from "./home-cash-outlook";

function sameRows<T>(left: T[], right: T[]) {
  return left.length === right.length && left.every((row, index) => row === right[index]);
}

export async function loadHomeDashboard(today = new Date()) {
  const { settings, setup, oldest, checking, buoys, loadActivity } = await budgetRepo.loadHomeContext();
  if (!settings || needsOnboarding(settings, setup)) return null;

  const current = monthKey(today);
  const cashWindow = homeCashWindow(checking, today);
  const cashStart = monthKey(forecastHistoryStart(cashWindow.anchor, settings, oldest));
  const cashEnd = monthKey(cashWindow.end);
  const cycles = settings.creditCards.map(card => cardCycleForDate(card, parseDateOnly(card.currentBalanceUpdatedAt) ?? today));
  const cardStart = [monthKey(new Date(today.getFullYear(), today.getMonth() - 2, 1)), ...cycles.map(cycle => monthKey(cycle.cycleStart)), ...(oldest ? [oldest] : [])].sort()[0];
  const cardEnd = [monthKey(new Date(today.getFullYear(), today.getMonth() + 2, 1)), ...cycles.map(cycle => monthKey(cycle.dueDate))].sort().at(-1)!;
  const hasCards = cycles.length > 0;
  const first = [cashStart, current, ...(hasCards ? [cardStart] : [])].sort()[0];
  const last = [cashEnd, current, ...(hasCards ? [cardEnd] : [])].sort().at(-1)!;
  const keys = monthKeys(first, last);
  const { amounts, logs, states } = await loadActivity(keys);
  const records = attachMonthActivity(buildActivityPlans(settings, keys, amounts), logs, states);
  const currentMonth = records.find(record => record.monthKey === current)!;
  const summary = buildCurrentForwardBudgetSummary({ ...currentMonth, settings, today }).thisWeek;

  const cashRecords = records.filter(record => record.monthKey >= cashStart && record.monthKey <= cashEnd);
  const cardRecords = hasCards ? records.filter(record => record.monthKey >= cardStart && record.monthKey <= cardEnd) : [];
  const cashStates = cashRecords.flatMap(record => record.dockStates);
  const cardStates = cardRecords.flatMap(record => record.dockStates);
  const cashPayments = cashStates.filter(state => state.itemKind === "credit_card_payment");
  const cardPayments = cardStates.filter(state => state.itemKind === "credit_card_payment");
  const samePayments = sameRows(cashPayments, cardPayments);
  const cardLogs = cardRecords.flatMap(record => record.spendLogs);
  const cashLogsByForecastMonth = cardLogsByForecastMonth(cashRecords.flatMap(record => record.spendLogs));
  const cardLogsByMonth = cardLogsByForecastMonth(cardLogs);
  const cashCardEvents = new Map(cashRecords.map(record => [
    record.monthKey,
    hasCards || cashPayments.length > 0 ? buildScheduledCardPaymentEvents({
      ...record, settings, cardSpendLogs: cashLogsByForecastMonth.get(record.monthKey) ?? [], cardPaymentStates: cashPayments,
    }) : [],
  ]));
  const events = mergeDockEvents(cashRecords.flatMap(record => [
    ...buildCashEvents({ ...record, settings, buoys, includeCardPayments: false }),
    ...(cashCardEvents.get(record.monthKey) ?? []),
  ]), cashStates);
  const cardEvents = mergeDockEvents(cardRecords.flatMap(record => {
    const cardSpendLogs = cardLogsByMonth.get(record.monthKey) ?? [];
    // Reuse overlapping projections when both views see the same purchases and payments.
    const shared = samePayments && sameRows(cashLogsByForecastMonth.get(record.monthKey) ?? [], cardSpendLogs)
      ? cashCardEvents.get(record.monthKey) : undefined;
    return shared ?? buildScheduledCardPaymentEvents({ ...record, settings, cardSpendLogs, cardPaymentStates: cardPayments });
  }), cardStates);
  const obligations = buildCardObligations(settings, cardLogs, cardEvents, today);

  return {
    settings, setup, summary,
    checking: buildHomeCashOutlook(settings, checking, cashWindow, events),
    cards: { obligations, logs: cardLogs, states: cardStates },
  };
}

export type HomeDashboard = NonNullable<Awaited<ReturnType<typeof loadHomeDashboard>>>;

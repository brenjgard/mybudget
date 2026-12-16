import { allocatedCardBalance, cardPaymentRecords } from "./card-payments";
import { calendarDate } from "./calendar-date";
import type { Buoy } from "./local-repo";
import { getItemBehavior, getRipplePlanType } from "./ripple-type";
import { lineItemAppliesToWeek, lineItemOccurrenceDatesForWeek } from "./schedule";
import type { AppSettings, CreditCardAccount, DockItemState, LineItem, PaymentMethod, SpendLogEntry } from "./types";

export type HarborWeek = {
  start: Date;
  end: Date;
  label: string;
};

export type HarborCashEventKind = "income" | "checkingPayment" | "cardPayment" | "transfer";

export type HarborCashEvent = {
  id: string;
  date: Date;
  label: string;
  amount: number;
  kind: HarborCashEventKind;
  status: "upcoming" | "done";
  sourceMonthKey: string;
  itemId: string;
  itemKind: DockItemState["itemKind"];
  weekIndex: number;
  cardId?: PaymentMethod;
  chart?: string;
  sourceLabel?: string;
  state?: DockItemState;
};

export type HarborDockDay = {
  date: Date;
  events: HarborCashEvent[];
  ending: number;
};

export type HarborWeekForecast = {
  week: HarborWeek;
  starting: number;
  inflows: number;
  outflows: number;
  ending: number;
  lowest: number;
  lowestDate: Date;
  events: HarborCashEvent[];
  days: HarborDockDay[];
  points: HarborProjectionPoint[];
};

export type HarborProjectionPoint = {
  date: Date;
  balance: number;
  event?: HarborCashEvent;
};

export type HarborCardObligation = {
  card: CreditCardAccount;
  dueDate: Date;
  amount: number;
};

const moneyFormatter = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function formatMoney(value: number) {
  return moneyFormatter.format(value);
}

export function formatShortDate(date: Date) {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function formatDateRange(start: Date, end: Date) {
  return `${formatShortDate(start)}-${formatShortDate(end)}`;
}

export function isoDate(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

export function monthKeyFor(year: number, month: number) {
  return `${year}-${String(month + 1).padStart(2, "0")}`;
}

export function monthPartsFromKey(value: string) {
  const [year, month] = value.split("-").map(Number);
  return { year, month: month - 1 };
}

export function addMonths(year: number, month: number, delta: number) {
  const date = new Date(year, month + delta, 1);
  return { year: date.getFullYear(), month: date.getMonth(), monthKey: monthKeyFor(date.getFullYear(), date.getMonth()) };
}

export function parseDateOnly(value?: string) {
  return calendarDate(value);
}

export function getCalendarWeeksForMonth(year: number, month: number): HarborWeek[] {
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  const firstWeekStart = new Date(firstDay);
  firstWeekStart.setDate(firstDay.getDate() - firstDay.getDay());

  const weeks: HarborWeek[] = [];
  for (const start = new Date(firstWeekStart); start <= lastDay; start.setDate(start.getDate() + 7)) {
    const weekStart = new Date(start);
    const weekEnd = new Date(start);
    weekEnd.setDate(weekEnd.getDate() + 6);
    weeks.push({ start: weekStart, end: weekEnd, label: formatDateRange(weekStart, weekEnd) });
  }
  return weeks;
}

export function getCalendarWeeksForRange(startDate: Date, weekCount: number): HarborWeek[] {
  const firstWeekStart = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
  firstWeekStart.setDate(firstWeekStart.getDate() - firstWeekStart.getDay());

  return Array.from({ length: weekCount }, (_, index) => {
    const start = new Date(firstWeekStart);
    start.setDate(firstWeekStart.getDate() + index * 7);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { start, end, label: formatDateRange(start, end) };
  });
}

export function weekIndexForDate(weeks: HarborWeek[], date: Date) {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  return weeks.findIndex((week) => day >= week.start && day <= week.end);
}

export function isCardMethod(method: PaymentMethod) {
  return method !== "checking";
}

export function paymentMethodLabel(method: PaymentMethod, settings: AppSettings) {
  if (method === "checking") return "Checking";
  return settings.creditCards.find((card) => card.id === method)?.label ?? "Credit card";
}

export function amountForWeek(amounts: Record<string, Record<number, number>>, item: LineItem, weekIndex: number) {
  return Number(amounts[item.id]?.[weekIndex] ?? 0);
}

export function hasWeekAmount(amounts: Record<string, Record<number, number>>, item: LineItem, weekIndex: number) {
  return amounts[item.id]?.[weekIndex] !== undefined;
}

export function budgetedForItemWeek(amounts: Record<string, Record<number, number>>, item: LineItem, week: HarborWeek, weekIndex: number, month: number, totalWeeks: number, year?: number) {
  const planType = getRipplePlanType(item);
  if (planType === "weekly_allowance") {
    const applies = item.recurrence
      ? lineItemAppliesToWeek(item, weekIndex, week.start, week.end, month, totalWeeks) || hasWeekAmount(amounts, item, weekIndex)
      : true;
    return applies ? amounts[item.id]?.[weekIndex] ?? item.defaultAmount : 0;
  }
  if (planType === "monthly_allowance") {
    const oneTimeDate = parseDateOnly(item.oneTimeDate);
    if (oneTimeDate && (oneTimeDate.getMonth() !== month || (year !== undefined && oneTimeDate.getFullYear() !== year))) return 0;
    if (item.waveType === "oneTime") return weekIndexForDate([week], oneTimeDate ?? week.start) === 0 ? amounts[item.id]?.[weekIndex] ?? item.defaultAmount : 0;
    const applies = lineItemAppliesToWeek(item, weekIndex, week.start, week.end, month, totalWeeks) || hasWeekAmount(amounts, item, weekIndex);
    return applies ? amounts[item.id]?.[weekIndex] ?? item.defaultAmount : 0;
  }

  const applies = lineItemAppliesToWeek(item, weekIndex, week.start, week.end, month, totalWeeks) || hasWeekAmount(amounts, item, weekIndex);
  return applies ? amountForWeek(amounts, item, weekIndex) : 0;
}

export function stateKey(itemId: string, weekIndex: number) {
  return `${itemId}-${weekIndex}`;
}

function lastDayOfMonth(year: number, month: number) {
  return new Date(year, month + 1, 0).getDate();
}

function dateForMonthDay(year: number, month: number, day: number) {
  return new Date(year, month, Math.min(day, lastDayOfMonth(year, month)));
}

function projectedPaymentDateForCycleEnd(card: CreditCardAccount, cycleEnd: Date) {
  const dueDay = card.paymentDueDay;
  if (!dueDay) return null;

  const dueMonthOffset = dueDay <= (card.statementClosingDay ?? 31) ? 1 : 0;
  const dueMonth = addMonths(cycleEnd.getFullYear(), cycleEnd.getMonth(), dueMonthOffset);

  if (card.preferredPaymentTiming === "specific_day" && card.preferredPaymentDay) {
    return dateForMonthDay(dueMonth.year, dueMonth.month, card.preferredPaymentDay);
  }

  const dueDate = dateForMonthDay(dueMonth.year, dueMonth.month, dueDay);
  if (card.preferredPaymentTiming === "days_before_due") {
    const date = new Date(dueDate);
    date.setDate(date.getDate() - (card.preferredPaymentDaysBeforeDue ?? 0));
    return date;
  }

  return dueDate;
}

export function cardCycleForDate(card: CreditCardAccount, date: Date) {
  const closeDay = card.statementClosingDay ?? lastDayOfMonth(date.getFullYear(), date.getMonth());
  const cycleEndMonth = date.getDate() <= closeDay
    ? { year: date.getFullYear(), month: date.getMonth() }
    : addMonths(date.getFullYear(), date.getMonth(), 1);
  const cycleEnd = dateForMonthDay(cycleEndMonth.year, cycleEndMonth.month, closeDay);
  const previousCycleEndMonth = addMonths(cycleEndMonth.year, cycleEndMonth.month, -1);
  const previousCycleEnd = dateForMonthDay(previousCycleEndMonth.year, previousCycleEndMonth.month, closeDay);
  const cycleStart = new Date(previousCycleEnd);
  cycleStart.setDate(cycleStart.getDate() + 1);
  const dueDate = projectedPaymentDateForCycleEnd(card, cycleEnd) ?? cycleEnd;
  return { cycleStart, cycleEnd, dueDate };
}

const WEEK_WRAP_PREFIX = "one-time-cash:week-wrap:";

export function weekWrapItemId(monthKey: string, weekIndex: number) {
  return `${WEEK_WRAP_PREFIX}${monthKey}:${weekIndex}`;
}

export function getWeekWrap(states: DockItemState[], weekIndex: number) {
  return states.find((state) => state.weekIndex === weekIndex && state.itemId.startsWith(WEEK_WRAP_PREFIX))
    // Older savings entries were stored against the following week.
    ?? states.find((state) => state.weekIndex === weekIndex + 1
      && state.itemId.startsWith("one-time-cash:") && !state.itemId.startsWith(WEEK_WRAP_PREFIX)
      && state.note === "Save under-budget money");
}

function cashDatesForCheckingItem(item: LineItem, state: DockItemState | undefined, weekIndex: number, week: HarborWeek, month: number, totalWeeks: number) {
  const doneDate = state?.status === "cleared" ? parseDateOnly(state.clearedAt) : null;
  if (doneDate) return [doneDate];

  const scheduledDate = parseDateOnly(state?.pendingUntil);
  if (scheduledDate) return [scheduledDate];

  const preferredDate = parseDateOnly(item.preferredPaymentDate);
  if (preferredDate) return [preferredDate];

  const dueDate = parseDateOnly(item.paymentDueDate);
  if (dueDate) return [dueDate];

  return lineItemOccurrenceDatesForWeek(item, weekIndex, week.start, week.end, month, totalWeeks);
}

function cashEventImpact(event: HarborCashEvent) {
  return event.kind === "income" ? event.amount : -event.amount;
}

function eventSortValue(event: HarborCashEvent) {
  return event.kind === "income" ? 0 : 1;
}

function scheduledCardIdFromState(state: DockItemState, cards: CreditCardAccount[]) {
  const [, cardId] = state.itemId.match(/^(?:scheduled-card-payment|opening-card-payment|card-statement):([^:]+):/) ?? [];
  if (cardId) return cardId as PaymentMethod;

  const note = state.note?.trim().toLowerCase() ?? "";
  return cards.find((card) => note.includes(card.label.trim().toLowerCase()))?.id;
}

function dateIsInMonth(date: Date, year: number, month: number) {
  return date.getFullYear() === year && date.getMonth() === month;
}

function cardBudgetForecastByDueDate({
  items,
  cards,
  weeks,
  month,
  amounts,
  actualByItemWeekDueDate,
  dockStates,
}: {
  items: LineItem[];
  cards: Map<string, { card: CreditCardAccount; anchorDate: Date | null }>;
  weeks: HarborWeek[];
  month: number;
  amounts: Record<string, Record<number, number>>;
  actualByItemWeekDueDate: Record<string, number>;
  dockStates: DockItemState[];
}) {
  const stateByItemWeek = new Map(dockStates.map(state => [stateKey(state.itemId, state.weekIndex), state]));

  const wrappedWeeks = new Set(weeks.flatMap((_, index) => getWeekWrap(dockStates, index) ? [index] : []));

  return items.reduce<Record<string, number>>((totals, item) => {
    if (item.isIncome || getItemBehavior(item) === "credit_card_payment" || !isCardMethod(item.paymentMethod)) return totals;

    const source = cards.get(item.paymentMethod);
    if (!source) return totals;
    const { card, anchorDate } = source;
    const allowance = getRipplePlanType(item) !== "scheduled_expense";

    weeks.forEach((week, weekIndex) => {
      const state = stateByItemWeek.get(stateKey(item.id, weekIndex));
      if (state?.status === "skipped" || (allowance && state?.status !== "cleared" && wrappedWeeks.has(weekIndex))) return;

      const planned = state?.actualAmount ?? state?.plannedAmount
        ?? budgetedForItemWeek(amounts, item, week, weekIndex, month, weeks.length, weeks[0]?.end.getFullYear());
      if (planned <= 0) return;

      const savedDate = (state?.status === "cleared" ? parseDateOnly(state.clearedAt) : null)
        ?? parseDateOnly(state?.pendingUntil);
      const occurrenceDates = savedDate ? [savedDate]
        : lineItemOccurrenceDatesForWeek(item, weekIndex, week.start, week.end, month, weeks.length);
      occurrenceDates.forEach((occurrenceDate) => {
        if (anchorDate && occurrenceDate <= anchorDate) return;

        const dueDateKey = isoDate(cardCycleForDate(card, occurrenceDate).dueDate);
        const itemWeekDueKey = `${item.id}:${weekIndex}:${card.id}:${dueDateKey}`;
        const actualForOccurrence = actualByItemWeekDueDate[itemWeekDueKey] ?? 0;
        const remainingForecast = Math.max(planned - actualForOccurrence, 0);
        if (remainingForecast <= 0) return;

        const cardDueKey = `${card.id}:${dueDateKey}`;
        totals[cardDueKey] = (totals[cardDueKey] ?? 0) + remainingForecast;
      });
    });

    return totals;
  }, {});
}

export function buildScheduledCardPaymentEvents({
  settings,
  monthKey,
  weeks,
  month,
  amounts,
  spendLogs,
  cardSpendLogs = spendLogs,
  dockStates,
  cardPaymentStates = dockStates,
}: {
  settings: AppSettings;
  monthKey: string;
  weeks: HarborWeek[];
  month: number;
  amounts: Record<string, Record<number, number>>;
  spendLogs: SpendLogEntry[];
  cardSpendLogs?: SpendLogEntry[];
  dockStates: DockItemState[];
  cardPaymentStates?: DockItemState[];
}) {
  const sourceMonth = monthPartsFromKey(monthKey);
  const paymentEventFromState = (state: DockItemState) => {
    const date = parseDateOnly(state.pendingUntil);
    const amount = Number(state.actualAmount ?? state.plannedAmount ?? 0);
    if (state.status === "skipped") return null;
    return date && amount > 0 ? {
      id: state.itemId,
      date,
      label: state.note || "Card payment",
      amount,
      kind: "cardPayment" as const,
      status: state.status === "cleared" ? "done" as const : "upcoming" as const,
      sourceMonthKey: state.monthKey,
      itemId: state.itemId,
      itemKind: "credit_card_payment" as const,
      weekIndex: state.weekIndex,
      state,
      cardId: scheduledCardIdFromState(state, settings.creditCards),
      chart: "Credit Card",
      sourceLabel: "Checking",
    } : null;
  };
  const manualPayments = cardPaymentRecords(cardPaymentStates)
    .filter((state) => state.monthKey === monthKey && !state.itemId.startsWith("projected-card-payment:"))
    .map(paymentEventFromState)
    .filter((event): event is NonNullable<typeof event> => Boolean(event));

  const cards = new Map(settings.creditCards.map(card => [card.id, { card, anchorDate: parseDateOnly(card.currentBalanceUpdatedAt) }]));
  const cardSpendByCardDueDate: Record<string, number> = {};
  const actualByItemWeekDueDate: Record<string, number> = {};
  for (const entry of cardSpendLogs) {
    const source = cards.get(entry.paymentMethod);
    if (!source) continue;
    const purchaseDate = parseDateOnly(entry.date);
    if (!purchaseDate) continue;
    const countsAsNewSpending = dateIsInMonth(purchaseDate, sourceMonth.year, sourceMonth.month)
      && (!source.anchorDate || purchaseDate > source.anchorDate);
    if (entry.monthKey !== monthKey && !countsAsNewSpending) continue;
    const dueDate = isoDate(cardCycleForDate(source.card, purchaseDate).dueDate);
    if (entry.monthKey === monthKey) {
      const key = `${entry.rippleId}:${entry.weekIndex}:${source.card.id}:${dueDate}`;
      actualByItemWeekDueDate[key] = (actualByItemWeekDueDate[key] ?? 0) + entry.amount;
    }
    if (countsAsNewSpending) {
      const key = `${source.card.id}:${dueDate}`;
      cardSpendByCardDueDate[key] = (cardSpendByCardDueDate[key] ?? 0) + entry.amount;
    }
  }
  const cardBudgetForecastByCardDueDate = cardBudgetForecastByDueDate({
    items: settings.lineItems, cards, weeks, month, amounts, actualByItemWeekDueDate, dockStates,
  });

  const projectedPayments = [...cards.values()].flatMap(({ card, anchorDate }) => {
    const anchorCycle = anchorDate ? cardCycleForDate(card, anchorDate) : null;
    const projectedEntries = new Map<string, { date: Date; amount: number }>();
    if (anchorCycle && dateIsInMonth(anchorCycle.cycleEnd, sourceMonth.year, sourceMonth.month)) {
      const dueDate = isoDate(anchorCycle.dueDate);
      const allocated = allocatedCardBalance(card, cardPaymentStates, dueDate);
      const amount = Math.max(0, Number(card.currentBalance ?? 0) - allocated);
      if (amount > 0) projectedEntries.set(dueDate, { date: anchorCycle.dueDate, amount });
    }

    for (const totals of [cardSpendByCardDueDate, cardBudgetForecastByCardDueDate]) {
      for (const [key, amount] of Object.entries(totals)) {
        if (!key.startsWith(`${card.id}:`) || amount <= 0) continue;
        const dueDate = key.split(":").at(-1)!;
        const existing = projectedEntries.get(dueDate);
        if (existing) existing.amount += amount;
        else {
          const date = parseDateOnly(dueDate);
          if (date) projectedEntries.set(dueDate, { date, amount });
        }
      }
    }

    return [...projectedEntries.values()].flatMap(({ date, amount }) => {
      const projectedId = `projected-card-payment:${card.id}:${isoDate(date)}`;
      const projectedState = cardPaymentStates.find((state) => state.itemId === projectedId && state.itemKind === "credit_card_payment");
      if (projectedState?.status === "skipped") return [];
      return [{
        id: projectedId,
        date,
        label: `${card.label} payment`,
        amount,
        kind: "cardPayment" as const,
        status: projectedState?.status === "cleared" ? "done" as const : "upcoming" as const,
        sourceMonthKey: monthKey,
        itemId: projectedId,
        itemKind: "credit_card_payment" as const,
        weekIndex: 0,
        state: projectedState,
        cardId: card.id,
        chart: "Credit Card",
        sourceLabel: "Checking",
      }];
    });
  });

  return [...manualPayments, ...projectedPayments];
}

export type BudgetWeekRow = {
  item: LineItem;
  budgeted: number;
  spent: number;
  remaining: number;
  planned: number;
  dockState?: DockItemState;
};

function budgetedAmount(planned: number, state?: DockItemState) {
  if (state?.status === "skipped") return 0;
  if (state?.status === "cleared") return Number(state.plannedAmount ?? planned);
  return Number(state?.actualAmount ?? planned);
}

export function buildBudgetMonth({
  settings,
  weeks,
  month,
  year,
  amounts,
  spendLogs,
  dockStates = [],
  today = new Date(),
}: {
  settings: AppSettings;
  weeks: HarborWeek[];
  month: number;
  year: number;
  amounts: Record<string, Record<number, number>>;
  spendLogs: SpendLogEntry[];
  dockStates?: DockItemState[];
  today?: Date;
}) {
  const monthStart = new Date(year, month, 1);
  const nextMonthStart = new Date(year, month + 1, 1);
  const currentWeekIndex = today >= monthStart && today < nextMonthStart ? weekIndexForDate(weeks, today) : -1;
  const actionableWeekIndexes = weeks
    .map((_, index) => index)
    .filter((index) => {
      if (currentWeekIndex >= 0) return index >= currentWeekIndex;
      return monthStart > today;
    });
  const historicalWeekIndexes = weeks
    .map((_, index) => index)
    .filter((index) => {
      if (currentWeekIndex >= 0) return index < currentWeekIndex;
      return today >= nextMonthStart;
    });

  const spendingItems = settings.lineItems.filter((item) => !item.isIncome && getItemBehavior(item) !== "credit_card_payment");
  const incomeItems = settings.lineItems.filter((item) => item.isIncome);

  const selectedMonth = monthKeyFor(year, month);
  const statesByKey = new Map(dockStates.filter(state => state.monthKey === selectedMonth)
    .map(state => [`${state.itemKind}:${stateKey(state.itemId, state.weekIndex)}`, state]));
  const loggedByItemWeek = new Map<string, number>();
  const loggedByItem = new Map<string, number>();
  const loggedByWeek = new Map<number, number>();
  const historyByItem = new Map<string, SpendLogEntry[]>();
  const recentSpendLogs = [...spendLogs].sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  for (const log of recentSpendLogs) {
    const key = stateKey(log.rippleId, log.weekIndex);
    loggedByItemWeek.set(key, (loggedByItemWeek.get(key) ?? 0) + log.amount);
    loggedByItem.set(log.rippleId, (loggedByItem.get(log.rippleId) ?? 0) + log.amount);
    loggedByWeek.set(log.weekIndex, (loggedByWeek.get(log.weekIndex) ?? 0) + log.amount);
    const history = historyByItem.get(log.rippleId);
    if (history) history.push(log);
    else historyByItem.set(log.rippleId, [log]);
  }

  const datedPlans = new Map<string, number>();
  for (const item of spendingItems) {
    const date = parseDateOnly(item.preferredPaymentDate ?? item.paymentDueDate);
    if (date && dateIsInMonth(date, year, month)) datedPlans.set(item.id, weekIndexForDate(weeks, date));
  }

  const plannedByItem = new Map<string, number>();
  const budgetWeeks = weeks.map((week, weekIndex) => {
    const rows: BudgetWeekRow[] = [];
    let budgeted = 0;
    let spent = loggedByWeek.get(weekIndex) ?? 0;
    for (const item of spendingItems) {
      const key = stateKey(item.id, weekIndex);
      // The month and week identify the saved occurrence, including after a Dock date change.
      const dockState = statesByKey.get(`ripple:${key}`);
      const datedWeek = datedPlans.get(item.id);
      const planned = datedWeek === undefined ? budgetedForItemWeek(amounts, item, week, weekIndex, month, weeks.length, year)
        : datedWeek === weekIndex ? item.defaultAmount : 0;
      const rowBudgeted = budgetedAmount(planned, dockState);
      const logged = loggedByItemWeek.get(key);
      const completed = logged === undefined && dockState?.status === "cleared"
        ? Number(dockState.actualAmount ?? dockState.plannedAmount ?? planned) : 0;
      const rowSpent = logged ?? completed;
      budgeted += rowBudgeted;
      spent += completed;
      plannedByItem.set(item.id, (plannedByItem.get(item.id) ?? 0) + planned);
      if (planned > 0 || rowBudgeted > 0 || rowSpent !== 0 || dockState?.status === "skipped") {
        rows.push({ item, planned, budgeted: rowBudgeted, spent: rowSpent, remaining: rowBudgeted - rowSpent, dockState });
      }
    }
    return { rows, performance: { budgeted, spent, remaining: budgeted - spent } };
  });

  const totalFor = (indexes: number[], field: "budgeted" | "spent") =>
    indexes.reduce((sum, index) => sum + budgetWeeks[index].performance[field], 0);
  const allIndexes = weeks.map((_, index) => index);
  const plannedSpending = totalFor(allIndexes, "budgeted");
  const spentSoFar = totalFor(allIndexes, "spent");
  const remainingPlannedSpending = totalFor(actionableWeekIndexes, "budgeted");
  const remainingExpectedIncome = actionableWeekIndexes.reduce((sum, index) => sum + incomeItems.reduce((income, item) => {
    const planned = budgetedForItemWeek(amounts, item, weeks[index], index, month, weeks.length, year);
    return income + budgetedAmount(planned, statesByKey.get(`wave:${stateKey(item.id, index)}`));
  }, 0), 0);
  const historicalBudgeted = totalFor(historicalWeekIndexes, "budgeted");
  const historicalSpent = totalFor(historicalWeekIndexes, "spent");
  const forwardSpent = totalFor(actionableWeekIndexes, "spent");

  return {
    weeks: budgetWeeks,
    plannedByItem,
    loggedByItem,
    historyByItem,
    recentSpendLogs,
    summary: {
      currentWeekIndex,
      earlierWeekCount: historicalWeekIndexes.length,
      thisWeek: budgetWeeks[currentWeekIndex]?.performance ?? { budgeted: 0, spent: 0, remaining: 0 },
      restOfMonth: {
        remainingPlannedSpending,
        spent: forwardSpent,
        remainingExpectedIncome,
        availablePosition: remainingPlannedSpending - forwardSpent,
      },
      monthPosition: {
        plannedSpending,
        spentSoFar,
        historicalBudgeted,
        historicalSpent,
        remainingPlannedSpending,
        recordedRemaining: plannedSpending - spentSoFar,
      },
    },
  };
}

export function buildCurrentForwardBudgetSummary(input: Parameters<typeof buildBudgetMonth>[0]) {
  return buildBudgetMonth(input).summary;
}

export function buildCashEvents({
  settings,
  weeks,
  month,
  monthKey,
  amounts,
  spendLogs,
  cardSpendLogs,
  dockStates,
  cardPaymentStates,
  buoys,
  includeCardPayments = true,
}: {
  settings: AppSettings;
  weeks: HarborWeek[];
  month: number;
  monthKey: string;
  amounts: Record<string, Record<number, number>>;
  spendLogs: SpendLogEntry[];
  cardSpendLogs?: SpendLogEntry[];
  dockStates: DockItemState[];
  cardPaymentStates?: DockItemState[];
  buoys: Buoy[];
  includeCardPayments?: boolean;
}) {
  const stateByItemWeek = new Map<string, DockItemState>();
  dockStates.forEach((state) => stateByItemWeek.set(stateKey(state.itemId, state.weekIndex), state));

  const spendByItemWeek = new Map<string, SpendLogEntry[]>();
  spendLogs.forEach((entry) => {
    const key = stateKey(entry.rippleId, entry.weekIndex);
    spendByItemWeek.set(key, [...(spendByItemWeek.get(key) ?? []), entry]);
  });

  const events: HarborCashEvent[] = [];
  const addEvent = (event: HarborCashEvent) => events.push(event);

  weeks.forEach((week, weekIndex) => {
    const wrapped = Boolean(getWeekWrap(dockStates, weekIndex));
    settings.lineItems.forEach((item) => {
      if (getItemBehavior(item) === "credit_card_payment") return;
      const planType = getRipplePlanType(item);
      if (!item.isIncome && planType !== "scheduled_expense") {
        const actualCheckingEntries = spendByItemWeek.get(stateKey(item.id, weekIndex))?.filter((entry) => entry.paymentMethod === "checking") ?? [];
        if (actualCheckingEntries.length > 0) {
          actualCheckingEntries.forEach((entry) => {
            const date = parseDateOnly(entry.date);
            if (!date) return;
            addEvent({
              id: `${monthKey}:${entry.id}:checking`,
              date,
              label: entry.note?.trim() || item.name,
              amount: entry.amount,
              kind: "checkingPayment",
              status: "done",
              sourceMonthKey: monthKey,
              itemId: item.id,
              itemKind: "ripple",
              weekIndex,
              chart: item.category,
              sourceLabel: "Checking",
            });
          });
          return;
        }
        if (item.includeInCashForecast && !isCardMethod(item.paymentMethod)) {
          const applies = lineItemAppliesToWeek(item, weekIndex, week.start, week.end, month, weeks.length) || hasWeekAmount(amounts, item, weekIndex);
          const state = stateByItemWeek.get(stateKey(item.id, weekIndex));
          const amount = Number(state?.actualAmount ?? amountForWeek(amounts, item, weekIndex));
          if (!applies || state?.status === "skipped" || (wrapped && state?.status !== "cleared") || amount <= 0) return;
          cashDatesForCheckingItem(item, state, weekIndex, week, month, weeks.length).forEach((date) => addEvent({
            id: `${monthKey}:${item.id}:${weekIndex}:${isoDate(date)}:checking-allowance`,
            date,
            label: item.name,
            amount,
            kind: "checkingPayment",
            status: state?.status === "cleared" ? "done" : "upcoming",
            sourceMonthKey: monthKey,
            itemId: item.id,
            itemKind: "ripple",
            weekIndex,
            state,
            chart: item.category,
            sourceLabel: "Checking",
          }));
        }
        return;
      }
      const applies = lineItemAppliesToWeek(item, weekIndex, week.start, week.end, month, weeks.length) || hasWeekAmount(amounts, item, weekIndex);
      if (!applies) return;
      const state = stateByItemWeek.get(stateKey(item.id, weekIndex));
      if (state?.status === "skipped") return;
      const amount = Number(state?.actualAmount ?? amountForWeek(amounts, item, weekIndex));
      if (amount <= 0) return;

      if (item.isIncome) {
        cashDatesForCheckingItem(item, state, weekIndex, week, month, weeks.length).forEach((date) => addEvent({
          id: `${monthKey}:${item.id}:${weekIndex}:${isoDate(date)}:income`,
          date,
          label: item.name,
          amount,
          kind: "income",
          status: state?.status === "cleared" ? "done" : "upcoming",
          sourceMonthKey: monthKey,
          itemId: item.id,
          itemKind: "wave",
          weekIndex,
          state,
          chart: item.category,
          sourceLabel: "Checking",
        }));
        return;
      }

      if (isCardMethod(item.paymentMethod)) return;

      const actualCheckingEntries = spendByItemWeek.get(stateKey(item.id, weekIndex))?.filter((entry) => entry.paymentMethod === "checking") ?? [];
      if (actualCheckingEntries.length > 0) {
        actualCheckingEntries.forEach((entry) => {
          const date = parseDateOnly(entry.date);
          if (!date) return;
          addEvent({
            id: `${monthKey}:${entry.id}:checking`,
            date,
            label: entry.note?.trim() || item.name,
            amount: entry.amount,
            kind: "checkingPayment",
            status: "done",
            sourceMonthKey: monthKey,
            itemId: item.id,
            itemKind: "ripple",
            weekIndex,
            state,
            chart: item.category,
            sourceLabel: "Checking",
          });
        });
        return;
      }

      cashDatesForCheckingItem(item, state, weekIndex, week, month, weeks.length).forEach((date) => addEvent({
        id: `${monthKey}:${item.id}:${weekIndex}:${isoDate(date)}:checking`,
        date,
        label: item.name,
        amount,
        kind: "checkingPayment",
        status: state?.status === "cleared" ? "done" : "upcoming",
        sourceMonthKey: monthKey,
        itemId: item.id,
        itemKind: "ripple",
        weekIndex,
        state,
        chart: item.category,
        sourceLabel: "Checking",
      }));
    });
  });

  dockStates
    .filter((state) => state.itemId.startsWith("one-time-cash:") || state.itemId.startsWith("one-time-income:"))
    .forEach((state) => {
      const date = parseDateOnly(state.pendingUntil);
      const amount = Number(state.actualAmount ?? state.plannedAmount ?? 0);
      if (!date || amount <= 0 || state.status === "skipped") return;
      const income = state.itemId.startsWith("one-time-income:");
      addEvent({
        id: state.itemId,
        date,
        label: state.note || (income ? "One-time income" : "One-time cash item"),
        amount,
        kind: income ? "income" : "checkingPayment",
        status: state.status === "cleared" ? "done" : "upcoming",
        sourceMonthKey: monthKey,
        itemId: state.itemId,
        itemKind: income ? "wave" : "ripple",
        weekIndex: state.weekIndex,
        state,
        chart: income ? "Income" : "Cash",
        sourceLabel: "Checking",
      });
    });

  if (includeCardPayments) {
    buildScheduledCardPaymentEvents({ settings, monthKey, weeks, month, amounts, spendLogs, cardSpendLogs, dockStates, cardPaymentStates }).forEach(addEvent);
  }

  buoys.forEach((buoy) => {
    const sourceMonth = monthPartsFromKey(monthKey);
    if (!buoy.autoSaveDay) return;
    const plannedDate = dateForMonthDay(sourceMonth.year, sourceMonth.month, buoy.autoSaveDay);
    const sourceWeekIndex = weekIndexForDate(weeks, plannedDate);
    const state = stateByItemWeek.get(stateKey(`transfer:${buoy.id}`, sourceWeekIndex));
    const amount = Number(state?.actualAmount ?? buoy.autoSave ?? 0);
    if (amount <= 0 || state?.status === "skipped") return;
    const date = parseDateOnly(state?.pendingUntil) ?? plannedDate;
    addEvent({
      id: `${monthKey}:${buoy.id}:transfer`, date, label: `${buoy.name} transfer`, amount,
      kind: "transfer", status: state?.status === "cleared" ? "done" : "upcoming",
      sourceMonthKey: monthKey, itemId: `transfer:${buoy.id}`, itemKind: "ripple",
      weekIndex: sourceWeekIndex, state, chart: "Buoy", sourceLabel: "Checking",
    });
  });

  return events.sort((a, b) => (
    a.date.getTime() - b.date.getTime()
    || eventSortValue(a) - eventSortValue(b)
    || a.label.localeCompare(b.label)
  ));
}

export function buildDockForecast(events: HarborCashEvent[], startingChecking: number, weeks: HarborWeek[]): HarborWeekForecast[] {
  let running = startingChecking;
  const upcomingByDate = new Map<string, HarborCashEvent[]>();
  for (const event of events) {
    if (event.status === "done") continue;
    const key = isoDate(event.date);
    const group = upcomingByDate.get(key);
    if (group) group.push(event);
    else upcomingByDate.set(key, [event]);
  }

  return weeks.map((week) => {
    const weekEvents: HarborCashEvent[] = [];
    const starting = running;
    let inflows = 0;
    let outflows = 0;
    let lowest = running;
    let lowestDate = week.start;
    const days: HarborDockDay[] = [];
    const points: HarborProjectionPoint[] = [{ date: week.start, balance: starting }];
    const firstDay = new Date(week.start.getFullYear(), week.start.getMonth(), week.start.getDate());

    for (const day = firstDay; day <= week.end; day.setDate(day.getDate() + 1)) {
      const eventsForDay = upcomingByDate.get(isoDate(day));
      if (!eventsForDay) continue;
      const dayEvents = eventsForDay.filter(event => event.date >= week.start && event.date <= week.end);
      if (!dayEvents.length) continue;
      dayEvents.sort((a, b) => a.date.getTime() - b.date.getTime() || eventSortValue(a) - eventSortValue(b) || a.label.localeCompare(b.label));
      for (const event of dayEvents) {
        weekEvents.push(event);
        const impact = cashEventImpact(event);
        if (impact > 0) inflows += impact;
        else outflows += Math.abs(impact);
        running += impact;
        points.push({ date: event.date, balance: running, event });
        if (running < lowest) {
          lowest = running;
          lowestDate = event.date;
        }
      }
      days.push({ date: new Date(day), events: dayEvents, ending: running });
    }

    return { week, starting, inflows, outflows, ending: running, lowest, lowestDate, events: weekEvents, days, points };
  });
}

export function buildCardObligations(
  settings: AppSettings,
  spendLogs: SpendLogEntry[],
  cashEvents: HarborCashEvent[],
  today = new Date(),
): HarborCardObligation[] {
  const projections = new Map<string, number>();
  const paymentStates: DockItemState[] = [];
  for (const event of cashEvents) {
    if (event.kind !== "cardPayment") continue;
    if (event.itemId.startsWith("projected-card-payment:")) projections.set(event.itemId, event.amount);
    if (event.state) paymentStates.push(event.state);
  }

  return settings.creditCards.map(card => {
    const anchorDate = parseDateOnly(card.currentBalanceUpdatedAt) ?? today;
    const { dueDate } = cardCycleForDate(card, anchorDate);
    const dueKey = isoDate(dueDate);
    const projected = projections.get(`projected-card-payment:${card.id}:${dueKey}`);
    if (projected !== undefined) return { card, dueDate, amount: projected };

    const allocated = allocatedCardBalance(card, paymentStates, dueKey);
    const anchorAmount = Math.max(0, Number(card.currentBalance ?? 0) - allocated);
    let newSpending = 0;
    for (const entry of spendLogs) {
      if (entry.paymentMethod !== card.id) continue;
      const date = parseDateOnly(entry.date);
      if (date && date > anchorDate && cardCycleForDate(card, date).dueDate.getTime() === dueDate.getTime()) {
        newSpending += entry.amount;
      }
    }
    return { card, dueDate, amount: anchorAmount + newSpending };
  });
}

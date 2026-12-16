"use client";

import { ActionSheet } from "../components/ActionSheet";
import { FinancialInput } from "../components/FinancialInput";


import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { budgetActions } from "../lib/budget-actions";
import { DisclosureHeader } from "../components/DisclosureHeader";
import { HarborLoading } from "../components/HarborLoading";
import { useRouter } from "next/navigation";
import { budgetRepo, type ActivityReader } from "../lib/repositories/budget-repo";
import { getItemBehavior } from "../lib/ripple-type";
import { buildProjectedAmounts } from "../lib/schedule";
import type { AppSettings, DockItemState, LineItem, PaymentMethod, SpendLogEntry } from "../lib/types";
import {
  addMonths,
  buildBudgetMonth,
  type BudgetWeekRow,
  formatMoney,
  formatShortDate,
  getCalendarWeeksForMonth,
  getWeekWrap,
  isCardMethod,
  isoDate,
  monthKeyFor,
  paymentMethodLabel,
  weekIndexForDate,
  weekWrapItemId,
} from "../lib/harbor-domain";

const emptyHistory = new Map<string, SpendLogEntry[]>();
const BudgetHistoryContext = createContext<ReadonlyMap<string, SpendLogEntry[]>>(emptyHistory);

type SpendTarget = { itemId: string; weekIndex?: number } | "global";
type WeekStatus = "left" | "saved" | "over";

type SpendDraft = {
  itemId: string;
  amount: string;
  paymentMethod: PaymentMethod;
  date: string;
  note: string;
};

type WeekPerformance = {
  budgeted: number;
  spent: number;
  remaining: number;
};

function todayISODate() {
  return isoDate(new Date());
}

export default function BudgetPage() {
  const router = useRouter();
  const [showAddMenu, setShowAddMenu] = useState(false);
  const now = useMemo(() => new Date(), []);
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth());
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [amounts, setAmounts] = useState<Record<string, Record<number, number>>>({});
  const [spendLogs, setSpendLogs] = useState<SpendLogEntry[]>([]);
  const [dockStates, setDockStates] = useState<DockItemState[]>([]);
  const [loadActivity, setLoadActivity] = useState<ActivityReader | null>(null);
  const [loadedMonth, setLoadedMonth] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [activeSpend, setActiveSpend] = useState<SpendTarget | null>(null);
  const spendOrigin = useRef<{ top: number; viewportHeight: number; focus: HTMLElement | null } | null>(null);
  const addBudgetButton = useRef<HTMLButtonElement>(null);
  const wrapWeekPicker = useRef<HTMLSelectElement>(null);
  const [expandedWeeks, setExpandedWeeks] = useState<Record<number, boolean>>({});
  const [showEarlierWeeks, setShowEarlierWeeks] = useState(false);
  const [wrappingWeek, setWrappingWeek] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [spendError, setSpendError] = useState<string | null>(null);
  const [savingSpend, setSavingSpend] = useState(false);
  const [savingRowIds, setSavingRowIds] = useState<Record<string, boolean>>({});
  const [deletingSpendIds, setDeletingSpendIds] = useState<Record<string, boolean>>({});
  const [savingWrapWeek, setSavingWrapWeek] = useState<number | null>(null);
  const [summaryScope, setSummaryScope] = useState<"week" | "month">("week");
  const [spendDraft, setSpendDraft] = useState<SpendDraft>({
    itemId: "",
    amount: "",
    paymentMethod: "checking",
    date: todayISODate(),
    note: "",
  });

  const monthKey = monthKeyFor(year, month);
  const monthReady = loadedMonth === monthKey;
  const monthLoading = !monthReady && !loadError;
  const monthName = useMemo(() => new Date(year, month, 1).toLocaleString("en-US", { month: "long", year: "numeric" }), [month, year]);
  const weeks = useMemo(() => getCalendarWeeksForMonth(year, month), [month, year]);
  const today = useMemo(() => new Date(now.getFullYear(), now.getMonth(), now.getDate()), [now]);
  const monthStart = useMemo(() => new Date(year, month, 1), [month, year]);
  const monthEnd = useMemo(() => new Date(year, month + 1, 0), [month, year]);
  const defaultSpendDate = useMemo(() => (
    today >= monthStart && today <= monthEnd ? todayISODate() : isoDate(monthStart)
  ), [monthEnd, monthStart, today]);

  const budgetRows = useMemo(() => settings?.lineItems.filter((item) => !item.isIncome && getItemBehavior(item) !== "credit_card_payment") ?? [], [settings]);
  const rowsById = useMemo(() => new Map(budgetRows.map((item) => [item.id, item])), [budgetRows]);
  const currentWeekIndex = today >= monthStart && today <= monthEnd ? weekIndexForDate(weeks, today) : -1;
  const selectedItem = rowsById.get(spendDraft.itemId) ?? budgetRows[0];

  const weekIndices = weeks.map((_, index) => index);
  const earlierWeekIndices = currentWeekIndex >= 0
    ? weekIndices.filter((index) => index < currentWeekIndex).reverse()
    : monthEnd < today ? [...weekIndices].reverse() : [];
  const futureWeekIndices = currentWeekIndex >= 0
    ? weekIndices.filter((index) => index > currentWeekIndex)
    : monthStart > today ? weekIndices : [];
  const budget = useMemo(() => settings && monthReady ? buildBudgetMonth({
    settings, weeks, month, year, amounts, spendLogs, dockStates, today,
  }) : null, [amounts, dockStates, month, monthReady, settings, spendLogs, today, weeks, year]);
  const currentForward = budget?.summary;
  const laterThisMonthWeekIndices = futureWeekIndices.filter(index => weekRows(index).length > 0);
  const recentSpendLogs = budget?.recentSpendLogs ?? [];
  const writing = savingSpend || savingWrapWeek !== null
    || Object.values(savingRowIds).some(Boolean) || Object.values(deletingSpendIds).some(Boolean);
  const totals = {
    budgeted: currentForward?.monthPosition.plannedSpending ?? 0,
    spent: currentForward?.monthPosition.spentSoFar ?? 0,
    remaining: currentForward?.monthPosition.recordedRemaining ?? 0,
  };
  const shouldUseForwardSummary = Boolean(currentForward && monthEnd >= today);

  function budgetRowKey(item: LineItem, weekIndex: number | undefined) {
    return `${item.id}:${weekIndex ?? "month"}`;
  }

  useEffect(() => {
    let cancelled = false;
    async function loadInitial() {
      const { settings: savedSettings, loadActivity } = await budgetRepo.loadBudgetContext();
      if (cancelled) return;
      if (!savedSettings) {
        router.push("/setup");
        return;
      }
      const firstBudgetRow = savedSettings.lineItems.find((item) => !item.isIncome);
      setSettings(savedSettings);
      setSpendDraft((draft) => ({
        ...draft,
        itemId: firstBudgetRow?.id ?? "",
        paymentMethod: firstBudgetRow?.paymentMethod ?? savedSettings.creditCards[0]?.id ?? "checking",
      }));
      const request = new URLSearchParams(window.location.search);
      const requestedItem = savedSettings.lineItems.find((item) => item.id === request.get("spend") && !item.isIncome);
      const requestedDate = request.get("date") ?? todayISODate();
      if (requestedItem && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
        const date = new Date(`${requestedDate}T00:00:00`);
        if (!Number.isNaN(date.getTime())) {
          setYear(date.getFullYear()); setMonth(date.getMonth());
          setSpendDraft({ itemId: requestedItem.id, amount: "", paymentMethod: requestedItem.paymentMethod, date: requestedDate, note: "" });
          spendOrigin.current = { top: 0, viewportHeight: window.visualViewport?.height ?? window.innerHeight, focus: null };
          setActiveSpend("global");
          window.history.replaceState(null, "", window.location.pathname);
        }
      }
      setLoadActivity(() => loadActivity);
    }
    void loadInitial().catch(error => {
      if (!cancelled) setLoadError(error instanceof Error ? error.message : "Budget could not be loaded.");
    });
    return () => {
      cancelled = true;
    };
  }, [router]);

  useEffect(() => {
    if (!settings || !loadActivity) return;
    let cancelled = false;
    async function loadMonth(read: ActivityReader, activeSettings: AppSettings) {
      setLoadError(null);
      try {
        const { amounts, logs, states } = await read([monthKey]);
        if (cancelled) return;
        setAmounts(buildProjectedAmounts(activeSettings, weeks, month, amounts[monthKey] ?? {}));
        setSpendLogs(logs);
        setDockStates(states);
        setLoadedMonth(monthKey);
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : "The selected budget month could not be loaded.");
      }
    }
    void loadMonth(loadActivity, settings);
    return () => { cancelled = true; };
  }, [loadActivity, loadAttempt, month, monthKey, settings, weeks]);

  useEffect(() => {
    if (!monthReady) return;
    if (activeSpend) {
      const frame = window.requestAnimationFrame(() => {
        const form = document.getElementById("budget-spend-form");
        form?.querySelector<HTMLInputElement>("[data-spend-amount]")?.focus({ preventScroll: true });
        form?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return () => window.cancelAnimationFrame(frame);
    }

    const origin = spendOrigin.current;
    if (!origin) return;
    spendOrigin.current = null;
    const restore = () => window.scrollTo({ top: origin.top, behavior: "instant" });
    const frame = window.requestAnimationFrame(() => {
      if (origin.focus?.isConnected) origin.focus.focus({ preventScroll: true });
      restore();
    });

    // On mobile the keyboard can finish closing after the form has unmounted.
    const viewport = window.visualViewport;
    if (!viewport || viewport.height >= origin.viewportHeight - 80) {
      return () => window.cancelAnimationFrame(frame);
    }
    const afterKeyboard = () => {
      if (viewport && viewport.height >= origin.viewportHeight - 80) {
        restore();
        viewport.removeEventListener("resize", afterKeyboard);
      }
    };
    viewport.addEventListener("resize", afterKeyboard);
    const timeout = window.setTimeout(() => viewport.removeEventListener("resize", afterKeyboard), 500);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
      viewport.removeEventListener("resize", afterKeyboard);
    };
  }, [activeSpend, monthReady]);

  function rememberSpendOrigin(focus: HTMLElement | null) {
    if (spendOrigin.current) return;
    spendOrigin.current = { top: window.scrollY, viewportHeight: window.visualViewport?.height ?? window.innerHeight, focus };
  }

  function closeSpendForm() {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.closest("#budget-spend-form")) focused.blur();
    setActiveSpend(null);
  }

  function changeMonth(value: string) {
    const [nextYear, nextMonth] = value.split("-").map(Number);
    if (!nextYear || !nextMonth || (nextYear === year && nextMonth - 1 === month)) return;
    setYear(nextYear);
    setMonth(nextMonth - 1);
    resetTransientUi();
  }

  function nudgeMonth(delta: number) {
    const next = addMonths(year, month, delta);
    setYear(next.year);
    setMonth(next.month);
    resetTransientUi();
  }

  function toggleWeek(weekIndex: number) {
    const hasSpendForm = activeSpend !== null && activeSpend !== "global" && activeSpend.weekIndex === weekIndex;
    const expanded = (expandedWeeks[weekIndex] ?? weekIndex === currentWeekIndex) || hasSpendForm;
    if (expanded && hasSpendForm) closeSpendForm();
    setExpandedWeeks((current) => ({ ...current, [weekIndex]: !expanded }));
  }

  function resetTransientUi() {
    spendOrigin.current = null;
    setLoadedMonth(null);
    setLoadError(null);
    setActiveSpend(null);
    setExpandedWeeks({});
    setShowEarlierWeeks(false);
    setWrappingWeek(null);
  }

  function defaultDateForWeek(weekIndex: number) {
    const week = weeks[weekIndex];
    if (!week) return defaultSpendDate;
    if (weekIndex === currentWeekIndex) return defaultSpendDate;
    const inMonthStart = week.start < monthStart ? monthStart : week.start;
    return isoDate(inMonthStart);
  }

  function defaultAmountForItem(item: LineItem, weekIndex?: number) {
    if (weekIndex === undefined) {
      const budgeted = budget?.plannedByItem.get(item.id) || item.defaultAmount;
      const spent = budget?.loggedByItem.get(item.id) ?? 0;
      return Math.max(budgeted - spent, 0).toFixed(2);
    }

    const row = weekRows(weekIndex).find((candidate) => candidate.item.id === item.id);
    const budgeted = row?.budgeted ?? item.defaultAmount;
    const spent = row?.spent ?? 0;
    return Math.max(budgeted - spent, 0).toFixed(2);
  }

  function openSpendForm(item: LineItem, weekIndex?: number) {
    const focused = document.activeElement;
    rememberSpendOrigin(focused instanceof HTMLElement && !focused.closest("dialog") ? focused : null);
    setSpendError(null);
    setSpendDraft({
      itemId: item.id,
      amount: defaultAmountForItem(item, weekIndex),
      paymentMethod: item.paymentMethod,
      date: weekIndex !== undefined ? defaultDateForWeek(weekIndex) : defaultSpendDate,
      note: "",
    });
    setActiveSpend({ itemId: item.id, weekIndex });
    if (weekIndex !== undefined) {
      setExpandedWeeks((current) => ({ ...current, [weekIndex]: true }));
    }
  }

  function openGlobalSpend() {
    const item = selectedItem ?? budgetRows[0];
    if (!item) return;
    rememberSpendOrigin(addBudgetButton.current);
    setSpendError(null);
    const date = defaultSpendDate;
    setSpendDraft({
      itemId: item.id,
      amount: "",
      paymentMethod: item.paymentMethod,
      date,
      note: "",
    });
    setActiveSpend("global");
  }

  async function logSpend() {
    const item = rowsById.get(spendDraft.itemId);
    const amount = Number(spendDraft.amount);
    const date = new Date(`${spendDraft.date}T00:00:00`);
    const weekIndex = weekIndexForDate(weeks, date);
    if (!monthReady || savingSpend || !settings || !item || !Number.isFinite(amount) || amount <= 0 || weekIndex < 0) return;

    setSavingSpend(true);
    setSpendError(null);
    try {
      const saved = await budgetRepo.saveSpendLog({
        id: crypto.randomUUID(),
        monthKey,
        weekIndex,
        rippleId: item.id,
        amount,
        paymentMethod: spendDraft.paymentMethod,
        date: spendDraft.date,
        note: spendDraft.note.trim() || item.name,
        createdAt: new Date().toISOString(),
      });
      setSpendLogs((current) => [saved, ...current]);
      setSpendDraft((draft) => ({ ...draft, amount: "", note: "" }));
      setExpandedWeeks((current) => ({ ...current, [weekIndex]: true }));
      closeSpendForm();
    } catch (error) {
      setSpendError(error instanceof Error ? error.message : "Spending could not be saved. Check the amount and try again.");
    } finally {
      setSavingSpend(false);
    }
  }

  async function deleteSpend(entry: SpendLogEntry) {
    if (!monthReady || deletingSpendIds[entry.id]) return;
    setActionError(null);
    setDeletingSpendIds((current) => ({ ...current, [entry.id]: true }));
    try {
      await budgetRepo.deleteSpendLog(entry.monthKey, entry.id);
      setSpendLogs((current) => current.filter((candidate) => candidate.id !== entry.id));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Spending could not be deleted.");
    } finally {
      setDeletingSpendIds((current) => ({ ...current, [entry.id]: false }));
    }
  }

  async function wrapWeek(weekIndex: number, outcome: WeekStatus) {
    const week = weeks[weekIndex];
    if (!week || !monthReady || savingWrapWeek !== null || savedStatusForWeek(weekIndex)) return;
    const amount = outcome === "saved" ? Math.round(weekPerformance(weekIndex).remaining * 100) / 100 : 0;
    if (outcome === "saved" && amount <= 0) return;
    const nextWeekStart = new Date(week.end);
    nextWeekStart.setDate(nextWeekStart.getDate() + 1);
    const savingsDate = nextWeekStart > today ? nextWeekStart : today;
    setActionError(null);
    setSavingWrapWeek(weekIndex);
    try {
      const saved = await budgetRepo.saveDockItemState({
        monthKey,
        weekIndex,
        itemId: weekWrapItemId(monthKey, weekIndex),
        itemKind: "ripple",
        behaviorType: "fixed_bill",
        status: outcome === "saved" ? "upcoming" : "cleared",
        plannedAmount: amount,
        actualAmount: amount,
        pendingUntil: outcome === "saved" ? isoDate(savingsDate) : undefined,
        note: outcome === "saved" ? "Save under-budget money" : wrapOutcomeLabel(outcome, amount),
      });
      setDockStates((current) => [...current.filter((state) => state.itemId !== saved.itemId || state.weekIndex !== saved.weekIndex), saved]);
      setWrappingWeek(null);
      if (weekIndex !== currentWeekIndex) setShowEarlierWeeks(true);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not wrap this week. Please try again.");
    } finally {
      setSavingWrapWeek(null);
    }
  }

  async function markBudgetRow(item: LineItem, weekIndex: number | undefined, status: "cleared" | "skipped" | "upcoming") {
    const rowKey = budgetRowKey(item, weekIndex);
    const date = weekIndex !== undefined ? defaultDateForWeek(weekIndex) : defaultSpendDate;
    const parsedDate = new Date(`${date}T00:00:00`);
    const targetWeekIndex = weekIndex ?? weekIndexForDate(weeks, parsedDate);
    if (!monthReady || targetWeekIndex < 0) return;
    const sourceMonthKey = monthKeyFor(parsedDate.getFullYear(), parsedDate.getMonth());
    const sourceWeeks = getCalendarWeeksForMonth(parsedDate.getFullYear(), parsedDate.getMonth());
    const sourceWeekIndex = Math.max(0, weekIndexForDate(sourceWeeks, parsedDate));
    const row = weekRows(targetWeekIndex).find((candidate) => candidate.item.id === item.id)
      ?? { item, budgeted: item.defaultAmount, spent: 0, remaining: item.defaultAmount, planned: item.defaultAmount, dockState: undefined };
    const actions = budgetActions(item, row.dockState, row.spent, row.remaining);
    if (savingRowIds[rowKey] || (status === "skipped" && !actions.skip) || (status === "cleared" && !actions.done) || (status === "upcoming" && !actions.restore)) return;
    const amount = Math.max(row?.remaining ?? row?.budgeted ?? item.defaultAmount, 0);
    setActionError(null);
    setSavingRowIds((current) => ({ ...current, [rowKey]: true }));
    try {
      const saved = await budgetRepo.saveDockItemState({
        monthKey: sourceMonthKey,
        weekIndex: sourceWeekIndex,
        itemId: item.id,
        itemKind: "ripple",
        behaviorType: getItemBehavior(item),
        status: status === "upcoming" ? "adjusted" : status,
        plannedAmount: status === "upcoming" ? row.dockState?.plannedAmount ?? row.planned : row.budgeted,
        actualAmount: status === "cleared" ? amount : status === "skipped" ? 0 : row.dockState?.plannedAmount ?? row.planned,
        pendingUntil: date,
        clearedAt: status === "cleared" ? new Date().toISOString() : undefined,
        note: item.name,
      });
      setDockStates((current) => {
        const without = current.filter((state) => !(state.monthKey === saved.monthKey && state.weekIndex === saved.weekIndex && state.itemId === saved.itemId && state.itemKind === saved.itemKind));
        return [...without, saved];
      });
      if (weekIndex !== undefined) setExpandedWeeks((current) => ({ ...current, [weekIndex]: true }));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not save this occurrence. Please try again.");
    } finally {
      setSavingRowIds((current) => ({ ...current, [rowKey]: false }));
    }
  }

  async function adjustBudgetRow(item: LineItem, weekIndex: number | undefined, amount: number) {
    if (!Number.isFinite(amount) || amount < 0) return;
    const rowKey = budgetRowKey(item, weekIndex);
    const date = weekIndex !== undefined ? defaultDateForWeek(weekIndex) : defaultSpendDate;
    const parsedDate = new Date(`${date}T00:00:00`);
    const targetWeekIndex = weekIndex ?? weekIndexForDate(weeks, parsedDate);
    if (!monthReady || targetWeekIndex < 0) return;
    const sourceMonthKey = monthKeyFor(parsedDate.getFullYear(), parsedDate.getMonth());
    const sourceWeeks = getCalendarWeeksForMonth(parsedDate.getFullYear(), parsedDate.getMonth());
    const sourceWeekIndex = Math.max(0, weekIndexForDate(sourceWeeks, parsedDate));
    const row = weekRows(targetWeekIndex).find((candidate) => candidate.item.id === item.id)
      ?? { item, budgeted: item.defaultAmount, spent: 0, remaining: item.defaultAmount, planned: item.defaultAmount, dockState: undefined };
    setActionError(null);
    setSavingRowIds((current) => ({ ...current, [rowKey]: true }));
    try {
      const saved = await budgetRepo.saveDockItemState({
        ...row?.dockState,
        monthKey: sourceMonthKey,
        weekIndex: sourceWeekIndex,
        itemId: item.id,
        itemKind: "ripple",
        behaviorType: getItemBehavior(item),
        status: "adjusted",
        plannedAmount: row?.planned ?? row?.budgeted ?? item.defaultAmount,
        actualAmount: amount,
        pendingUntil: date,
        note: item.name,
      });
      setDockStates((current) => {
        const without = current.filter((state) => !(state.monthKey === saved.monthKey && state.weekIndex === saved.weekIndex && state.itemId === saved.itemId && state.itemKind === saved.itemKind));
        return [...without, saved];
      });
      if (weekIndex !== undefined) setExpandedWeeks((current) => ({ ...current, [weekIndex]: true }));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not save this occurrence. Please try again.");
    } finally {
      setSavingRowIds((current) => ({ ...current, [rowKey]: false }));
    }
  }

  function weekRows(weekIndex: number) {
    return budget?.weeks[weekIndex]?.rows ?? [];
  }

  function weekPerformance(weekIndex: number) {
    return budget?.weeks[weekIndex]?.performance ?? { budgeted: 0, spent: 0, remaining: 0 };
  }

  function savedStatusForWeek(weekIndex: number): WeekStatus | undefined {
    const wrap = getWeekWrap(dockStates, weekIndex);
    if (!wrap) return undefined;
    if (wrap.note === "Overspend acknowledged") return "over";
    return wrap.note === "Left in checking" ? "left" : "saved";
  }

  const wrappableWeeks = !monthReady ? [] : [...earlierWeekIndices, ...(currentWeekIndex >= 0 ? [currentWeekIndex] : [])]
    .filter((index) => !savedStatusForWeek(index) && weekRows(index).length > 0);

  function openEarlierWeekWrap(weekIndex: number) {
    setWrappingWeek(weekIndex);
    window.requestAnimationFrame(() => {
      wrapWeekPicker.current?.focus({ preventScroll: true });
      wrapWeekPicker.current?.scrollIntoView({ block: "center" });
    });
  }

  if (!loadActivity || !settings) {
    return (
      <main className="flex flex-1 items-center justify-center bg-harbor-offwhite text-harbor-navy">
        <div className="rounded-lg border border-harbor-teal-light bg-white px-5 py-4 text-sm shadow-sm">{loadError ? <><p role="alert">{loadError}</p><button onClick={() => window.location.reload()} className="mt-3 min-h-11 rounded-lg border px-4">Retry loading Budget</button></> : <HarborLoading label="Loading Budget" />}</div>
      </main>
    );
  }

  return (
    <BudgetHistoryContext.Provider value={budget?.historyByItem ?? emptyHistory}>
    <main className="harbor-page flex-1 p-3 text-harbor-navy sm:p-4">
      <div className="mx-auto max-w-[1120px] space-y-4 sm:space-y-6">
        <header className="grid grid-cols-[1fr_auto] items-center gap-2 sm:grid-cols-[auto_1fr_auto]">
          <h1 className="text-2xl font-bold">Budget</h1>
          <button ref={addBudgetButton} type="button" aria-label="Add to Budget" aria-haspopup="dialog" onClick={() => setShowAddMenu(true)} className="col-start-2 row-start-1 min-h-11 min-w-11 rounded-xl border border-harbor-teal-light bg-white text-2xl text-harbor-teal sm:col-start-3">+</button>
          <div className="col-span-2 flex flex-wrap items-center justify-center gap-1 sm:col-span-1 sm:col-start-2 sm:row-start-1">
            <div className="flex w-full items-center justify-between gap-1 sm:w-auto">
              <button type="button" aria-label="Previous month" disabled={monthLoading || writing} onClick={() => nudgeMonth(-1)} className="min-h-11 min-w-11 rounded-lg text-2xl text-harbor-teal hover:bg-white disabled:opacity-45">&lsaquo;</button>
              <label className="relative flex min-h-11 min-w-0 items-center rounded-lg bg-white px-4 font-semibold focus-within:outline-2 focus-within:outline-harbor-teal">
                <span aria-hidden="true">{monthName}</span>
                <input aria-label="Choose budget month" type="month" disabled={monthLoading || writing} value={monthKey} onClick={(event) => { try { event.currentTarget.showPicker(); } catch { /* Native input fallback. */ } }} onChange={(event) => changeMonth(event.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0 focus:opacity-100 focus:bg-white" />
              </label>
              <button type="button" aria-label="Next month" disabled={monthLoading || writing} onClick={() => nudgeMonth(1)} className="min-h-11 min-w-11 rounded-lg text-2xl text-harbor-teal hover:bg-white disabled:opacity-45">&rsaquo;</button>
            </div>
            {monthKey !== monthKeyFor(now.getFullYear(), now.getMonth()) && <button type="button" disabled={monthLoading || writing} onClick={() => changeMonth(monthKeyFor(now.getFullYear(), now.getMonth()))} className="min-h-11 px-2 text-sm font-semibold text-harbor-teal">This month</button>}
          </div>
        </header>
        <ActionSheet open={showAddMenu} title="Add to Budget" onClose={() => setShowAddMenu(false)}>
          <button type="button" disabled={!monthReady} onClick={() => { setShowAddMenu(false); openGlobalSpend(); }} className="bg-harbor-teal/10 font-semibold text-harbor-teal">Log Spend</button>
          <Link href="/settings?add=budget#ripples" onClick={() => setShowAddMenu(false)} className="bg-slate-50 font-semibold">Add Budget Item</Link>
          <Link href="/settings#ripples" className="text-sm text-harbor-navy/65">Manage budget items</Link>
        </ActionSheet>
        {actionError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-harbor-red">{actionError}</p>}
        {loadError && <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-harbor-red">{loadError}<button type="button" onClick={() => { setLoadError(null); setLoadAttempt(value => value + 1); }} className="ml-3 min-h-11 font-semibold underline">Retry month</button></div>}
        {monthLoading && (
          <div className="rounded-lg border border-harbor-teal-light bg-white px-4 py-3 text-sm font-semibold text-harbor-navy/50 shadow-sm">
            <HarborLoading compact label="Loading month" />
          </div>
        )}

        {monthReady && <>
        {wrappableWeeks.length > 0 && (
          <section className="rounded-xl border border-harbor-teal-light bg-white p-3">
            <button type="button" aria-expanded={wrappingWeek !== null} aria-controls="wrap-week-options"
              onClick={() => setWrappingWeek(wrappingWeek === null ? wrappableWeeks[0] : null)}
              disabled={savingWrapWeek !== null}
              className="min-h-11 rounded-md bg-harbor-teal px-4 text-sm font-semibold text-white disabled:opacity-50">
              Wrap Week
            </button>
            <div id="wrap-week-options" hidden={wrappingWeek === null}>
              {wrappingWeek !== null && (
                <>
                  <label className="mt-3 flex flex-wrap items-center gap-2 text-sm font-semibold">
                    Budget week
                    <select ref={wrapWeekPicker} value={wrappingWeek} disabled={savingWrapWeek !== null}
                      onChange={(event) => setWrappingWeek(Number(event.target.value))}
                      className="min-h-11 rounded-md border border-slate-200 bg-white px-2">
                      {wrappableWeeks.map((index) => (
                        <option key={index} value={index}>{index === currentWeekIndex ? "This Week · " : ""}{weeks[index].label}</option>
                      ))}
                    </select>
                  </label>
                  <WrapDecision
                    performance={weekPerformance(wrappingWeek)}
                    onSave={() => void wrapWeek(wrappingWeek, "saved")}
                    onLeave={() => void wrapWeek(wrappingWeek, "left")}
                    onOver={() => void wrapWeek(wrappingWeek, "over")}
                    onCancel={() => setWrappingWeek(null)}
                    saving={savingWrapWeek !== null}
                  />
                </>
              )}
            </div>
          </section>
        )}

        {shouldUseForwardSummary && currentForward ? (
          <section className="space-y-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1 shadow-sm">
              <button type="button" onClick={() => setSummaryScope("week")} className={`rounded-md px-3 py-1.5 text-xs font-semibold ${summaryScope === "week" ? "bg-harbor-teal text-white" : "text-harbor-navy/60"}`}>This Week</button>
              <button type="button" onClick={() => setSummaryScope("month")} className={`rounded-md px-3 py-1.5 text-xs font-semibold ${summaryScope === "month" ? "bg-harbor-teal text-white" : "text-harbor-navy/60"}`}>This Month</button>
            </div>
            {summaryScope === "week" ? (
              <section className="grid grid-cols-3 gap-1.5 sm:gap-3">
                <Metric label="Planned" value={currentForward.thisWeek.budgeted} detail="Budget for this week" />
                <Metric label="Spent" value={currentForward.thisWeek.spent} tone="red" detail="Already recorded" />
                <Metric label="Still Available" value={currentForward.thisWeek.remaining} tone={currentForward.thisWeek.remaining >= 0 ? "green" : "red"} detail="Planned minus spent" />
              </section>
            ) : (
              <section className="grid grid-cols-3 gap-1.5 sm:gap-3">
                <Metric label="Planned Left" value={currentForward.restOfMonth.remainingPlannedSpending} detail="Today through month end" />
                <Metric label="Spent So Far" value={currentForward.restOfMonth.spent} tone="red" detail="Recorded from today forward" />
                <Metric label="Still Available" value={currentForward.restOfMonth.availablePosition} tone={currentForward.restOfMonth.availablePosition >= 0 ? "green" : "red"} detail="Planned left minus spent" />
              </section>
            )}
          </section>
        ) : (
          <section className="grid grid-cols-3 gap-1.5 sm:gap-3">
            <Metric label="Budgeted" value={totals.budgeted} />
            <Metric label="Spent" value={totals.spent} tone="red" />
            <Metric label="Remaining" value={totals.remaining} tone={totals.remaining >= 0 ? "green" : "red"} />
          </section>
        )}

        {activeSpend === "global" && (
          <SpendForm
            title="Log Spend"
            draft={spendDraft}
            items={budgetRows}
            settings={settings}
            onChange={setSpendDraft}
            onSave={logSpend}
            onCancel={closeSpendForm}
            error={spendError}
            saving={savingSpend}
            onSelectItem={(item) => {
              const dateWeekIndex = weekIndexForDate(weeks, new Date(`${spendDraft.date}T00:00:00`));
              setSpendDraft((current) => ({
                ...current,
                itemId: item.id,
                amount: defaultAmountForItem(item, dateWeekIndex >= 0 ? dateWeekIndex : undefined),
                paymentMethod: item.paymentMethod,
              }));
            }}
            showPlan
          />
        )}

        {currentWeekIndex >= 0 && (
          <WeekSection
            title="This Week"
            weekIndex={currentWeekIndex}
            weekLabel={weeks[currentWeekIndex]?.label ?? ""}
            rows={weekRows(currentWeekIndex)}
            performance={weekPerformance(currentWeekIndex)}
            status={savedStatusForWeek(currentWeekIndex)}
            wrappedSavings={getWeekWrap(dockStates, currentWeekIndex)?.plannedAmount}
            isExpanded={(expandedWeeks[currentWeekIndex] ?? true) || activeSpend !== null && activeSpend !== "global" && activeSpend.weekIndex === currentWeekIndex}
            isFeatured
            isPast={false}
            activeSpend={activeSpend}
            settings={settings}
            spendDraft={spendDraft}
            rowsById={rowsById}
            onOpenSpend={openSpendForm}
            onMarkRow={markBudgetRow}
            onAdjustRow={adjustBudgetRow}
            onChangeSpend={setSpendDraft}
            onSaveSpend={logSpend}
            onCancelSpend={closeSpendForm}
            spendError={spendError}
            savingSpend={savingSpend}
            savingRowIds={savingRowIds}
            onToggle={() => toggleWeek(currentWeekIndex)}
          />
        )}

        {laterThisMonthWeekIndices.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-sm font-bold uppercase tracking-wide text-harbor-navy/50">Later This Month</h2>
            {laterThisMonthWeekIndices.map((weekIndex) => (
              <WeekSection
                key={weeks[weekIndex]?.label}
                title={weeks[weekIndex]?.label ?? ""}
                weekIndex={weekIndex}
                weekLabel={weeks[weekIndex]?.label ?? ""}
                rows={weekRows(weekIndex)}
                performance={weekPerformance(weekIndex)}
                status={savedStatusForWeek(weekIndex)}
                wrappedSavings={getWeekWrap(dockStates, weekIndex)?.plannedAmount}
                isExpanded={Boolean(expandedWeeks[weekIndex])}
                isFeatured={false}
                isPast={false}
                activeSpend={activeSpend}
                settings={settings}
                spendDraft={spendDraft}
                rowsById={rowsById}
                onOpenSpend={openSpendForm}
                onMarkRow={markBudgetRow}
                onAdjustRow={adjustBudgetRow}
                onChangeSpend={setSpendDraft}
                onSaveSpend={logSpend}
                onCancelSpend={closeSpendForm}
                spendError={spendError}
                savingSpend={savingSpend}
                savingRowIds={savingRowIds}
                onToggle={() => toggleWeek(weekIndex)}
              />
            ))}
          </section>
        )}

        {currentForward && (
          <MonthOverview
            monthName={monthName}
            summary={currentForward}
            showEarlierWeeks={showEarlierWeeks}
            onToggleEarlierWeeks={() => setShowEarlierWeeks((current) => !current)}
          />
        )}

        {showEarlierWeeks && earlierWeekIndices.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-sm font-bold uppercase tracking-wide text-harbor-navy/50">Earlier Weeks</h2>
            {earlierWeekIndices.map((weekIndex) => (
              <div key={weeks[weekIndex]?.label} className="space-y-1">
                <WeekSection
                  title={weeks[weekIndex]?.label ?? ""}
                  weekIndex={weekIndex}
                  weekLabel={weeks[weekIndex]?.label ?? ""}
                  rows={weekRows(weekIndex)}
                  performance={weekPerformance(weekIndex)}
                  status={savedStatusForWeek(weekIndex)}
                  wrappedSavings={getWeekWrap(dockStates, weekIndex)?.plannedAmount}
                  isExpanded={Boolean(expandedWeeks[weekIndex]) || activeSpend !== null && activeSpend !== "global" && activeSpend.weekIndex === weekIndex}
                  isFeatured={false}
                  isPast
                  activeSpend={activeSpend}
                  settings={settings}
                  spendDraft={spendDraft}
                  rowsById={rowsById}
                  onOpenSpend={openSpendForm}
                  onMarkRow={markBudgetRow}
                  onAdjustRow={adjustBudgetRow}
                  onChangeSpend={setSpendDraft}
                  onSaveSpend={logSpend}
                  onCancelSpend={closeSpendForm}
                  spendError={spendError}
                  savingSpend={savingSpend}
                  savingRowIds={savingRowIds}
                  onToggle={() => toggleWeek(weekIndex)}
                />
                {wrappableWeeks.includes(weekIndex) && (
                  <button type="button" aria-label={`Wrap week of ${weeks[weekIndex].label}`}
                    aria-controls="wrap-week-options" disabled={savingWrapWeek !== null}
                    onClick={() => openEarlierWeekWrap(weekIndex)}
                    className="min-h-11 rounded-md px-3 text-sm font-semibold text-harbor-teal disabled:opacity-50">
                    Wrap Week
                  </button>
                )}
              </div>
            ))}
          </section>
        )}

        {recentSpendLogs.length > 0 && (
          <details className="rounded-xl border border-slate-200 bg-white p-3">
          <summary className="-m-3 min-h-12 cursor-pointer rounded-xl p-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-harbor-teal">Spending Log | {recentSpendLogs.length} entries</summary>
          <SpendingLog
            entries={recentSpendLogs}
            rowsById={rowsById}
            settings={settings}
            onDelete={deleteSpend}
            deletingIds={deletingSpendIds}
          />
          </details>
        )}
        </>}
      </div>
    </main>
    </BudgetHistoryContext.Provider>
  );
}

function MonthOverview({
  monthName,
  summary,
  showEarlierWeeks,
  onToggleEarlierWeeks,
}: {
  monthName: string;
  summary: ReturnType<typeof buildBudgetMonth>["summary"];
  showEarlierWeeks: boolean;
  onToggleEarlierWeeks: () => void;
}) {
  return (
    <section className="border-t border-slate-200 pt-4">
      <div className="rounded-xl border border-indigo-100 bg-gradient-to-br from-indigo-50 to-white px-4 py-3 shadow-sm md:flex md:items-center md:justify-between">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-harbor-navy/45">{monthName} Overview</div>
          <p className="mt-1 text-sm text-harbor-navy/55">
            Planned {formatMoney(summary.monthPosition.plannedSpending)} | Recorded spending {formatMoney(summary.monthPosition.spentSoFar)} | Earlier weeks {summary.earlierWeekCount}
          </p>
        </div>
        {summary.earlierWeekCount > 0 && (
          <button type="button" onClick={onToggleEarlierWeeks} className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-harbor-teal">
            {showEarlierWeeks ? "Hide Earlier Weeks" : `Show ${summary.earlierWeekCount} Earlier Weeks`}
          </button>
        )}
      </div>
    </section>
  );
}

function Metric({ label, value, tone = "navy", detail }: { label: string; value: number; tone?: "navy" | "green" | "red"; detail?: string }) {
  const toneClass = tone === "red" ? "text-harbor-red" : tone === "green" ? "text-harbor-teal" : "text-harbor-navy";
  const accentClass = tone === "red" ? "from-red-50 to-white border-red-100" : tone === "green" ? "from-emerald-50 to-white border-emerald-100" : "from-cyan-50 to-white border-cyan-100";
  return (
    <div className={`min-w-0 rounded-lg border bg-gradient-to-br px-2 py-2.5 shadow-sm sm:px-4 sm:py-3 ${accentClass}`}>
      <div className="text-xs font-semibold uppercase tracking-wide text-harbor-navy/50">{label}</div>
      <div className={`mt-1 text-sm font-bold tabular-nums sm:text-2xl ${toneClass}`}>{formatMoney(value)}</div>
      {detail && <div className="mt-1 hidden text-xs text-harbor-navy/50 sm:block">{detail}</div>}
    </div>
  );
}

function WeekSection({
  title,
  weekIndex,
  weekLabel,
  rows,
  performance,
  status,
  wrappedSavings,
  isExpanded,
  isFeatured,
  isPast,
  activeSpend,
  settings,
  spendDraft,
  rowsById,
  onOpenSpend,
  onMarkRow,
  onAdjustRow,
  onChangeSpend,
  onSaveSpend,
  onCancelSpend,
  spendError,
  savingSpend,
  savingRowIds,
  onToggle,
}: {
  title: string;
  weekIndex: number;
  weekLabel: string;
  rows: BudgetWeekRow[];
  performance: WeekPerformance;
  status?: WeekStatus;
  wrappedSavings?: number;
  isExpanded: boolean;
  isFeatured: boolean;
  isPast: boolean;
  activeSpend: SpendTarget | null;
  settings: AppSettings;
  spendDraft: SpendDraft;
  rowsById: Map<string, LineItem>;
  onOpenSpend: (item: LineItem, weekIndex?: number) => void;
  onMarkRow: (item: LineItem, weekIndex: number | undefined, status: "cleared" | "skipped" | "upcoming") => void | Promise<void>;
  onAdjustRow: (item: LineItem, weekIndex: number | undefined, amount: number) => void | Promise<void>;
  onChangeSpend: React.Dispatch<React.SetStateAction<SpendDraft>>;
  onSaveSpend: () => void | Promise<void>;
  onCancelSpend: () => void;
  spendError: string | null;
  savingSpend: boolean;
  savingRowIds: Record<string, boolean>;
  onToggle: () => void;
}) {
  const grouped = groupRowsByChart(rows);
  const underOverLabel = performance.remaining >= 0 ? `${formatMoney(performance.remaining)} under` : `${formatMoney(Math.abs(performance.remaining))} over`;
  const activeInlineSpend = activeSpend !== null && activeSpend !== "global" && activeSpend.weekIndex === weekIndex ? activeSpend : null;
  const quietClass = isPast || status ? "border-slate-200 bg-white/70" : "border-white bg-white/85";

  return (
    <section className={`${isFeatured ? "border-harbor-teal bg-gradient-to-br from-white to-teal-50 shadow-sm" : quietClass} border ${isFeatured ? "rounded-xl p-3 sm:px-4" : "rounded-xl px-3 py-3 shadow-sm sm:px-4"}`}>
      <DisclosureHeader expanded={isExpanded} onToggle={onToggle} label={`${title} ${weekLabel}`} className="-m-3 rounded-xl p-3 sm:-mx-4 sm:px-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className={`${isFeatured ? "text-2xl" : "text-base"} font-bold`}>{title}</h2>
            {isFeatured && <span className="rounded-full bg-harbor-teal/10 px-2 py-0.5 text-xs font-semibold text-harbor-teal">{weekLabel}</span>}
            {status && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-harbor-navy/55">Wrapped</span>}
          </div>
          {!isFeatured && <p className="mt-1 text-sm font-semibold text-harbor-navy/70">{underOverLabel}</p>}
          <p className={`${isFeatured ? "mt-2 text-sm" : "text-xs"} text-harbor-navy/55`}>
            Budgeted {formatMoney(performance.budgeted)} | Spent {formatMoney(performance.spent)} | Remaining {formatMoney(performance.remaining)}
          </p>
          {status && <p className="mt-1 text-xs font-semibold text-harbor-navy/50">Outcome: {wrapOutcomeLabel(status, wrappedSavings ?? 0)}</p>}
        </div>

      </DisclosureHeader>

      {isExpanded && (
        <div className={`${isFeatured ? "mt-4" : "mt-3"} space-y-4`}>
          {rows.length === 0 ? (
            <p className="text-sm text-harbor-navy/45">No budget activity in this week.</p>
          ) : (
            Object.entries(grouped).map(([chart, chartRows]) => (
              <ChartRows key={chart} chart={chart} rows={chartRows} weekIndex={weekIndex} onOpenSpend={onOpenSpend} onMarkRow={onMarkRow} onAdjustRow={onAdjustRow} savingRowIds={savingRowIds} />
            ))
          )}
          {activeInlineSpend && (
            <SpendForm
              title={`${(rowsById.get(activeInlineSpend.itemId) ? budgetActions(rowsById.get(activeInlineSpend.itemId)!, undefined, 0).primaryLabel : "Log Spend")}: ${rowsById.get(activeInlineSpend.itemId)?.name ?? "Spending"}`}
              draft={spendDraft}
              items={[]}
              settings={settings}
              onChange={onChangeSpend}
              onSave={onSaveSpend}
              onCancel={onCancelSpend}
              error={spendError}
              saving={savingSpend}
            />
          )}
        </div>
      )}
    </section>
  );
}

function ChartRows({ chart, rows, weekIndex, onOpenSpend, onMarkRow, onAdjustRow, savingRowIds }: {
  chart: string;
  rows: BudgetWeekRow[];
  weekIndex?: number;
  onOpenSpend: (item: LineItem, weekIndex?: number) => void;
  onMarkRow: (item: LineItem, weekIndex: number | undefined, status: "cleared" | "skipped" | "upcoming") => void | Promise<void>;
  onAdjustRow: (item: LineItem, weekIndex: number | undefined, amount: number) => void | Promise<void>;
  savingRowIds: Record<string, boolean>;
}) {
  const history = useContext(BudgetHistoryContext);
  const [detailItemId, setDetailItemId] = useState<string | null>(null);
  const [allHistory, setAllHistory] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [menuItemId, setMenuItemId] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [amountDraft, setAmountDraft] = useState("");
  const subtotal = rows.reduce<WeekPerformance>((sum, row) => ({
    budgeted: sum.budgeted + row.budgeted,
    spent: sum.spent + row.spent,
    remaining: sum.remaining + row.remaining,
  }), { budgeted: 0, spent: 0, remaining: 0 });
  const accent = chartAccent(chart);

  return (
    <section className={`overflow-hidden rounded-xl border bg-white shadow-sm ${accent.border}`}>
      <DisclosureHeader expanded={expanded} onToggle={() => setExpanded((current) => !current)} label={chart} className={`px-4 py-3 ${expanded ? "border-b" : ""} ${accent.header}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-bold uppercase tracking-wide text-harbor-navy">{chart}</h3>
            <p className="mt-0.5 text-xs font-medium text-harbor-navy/55">
              {rows.length} item{rows.length === 1 ? "" : "s"} | {formatMoney(subtotal.budgeted)} planned | {formatMoney(subtotal.spent)} spent
            </p>
          </div>
          <div className="flex shrink-0 items-start gap-3">
            <div className={`text-right text-lg font-bold tabular-nums ${subtotal.remaining < 0 ? "text-harbor-red" : accent.amount}`}>
              {formatMoney(subtotal.remaining)}
              <div className="text-xs font-semibold text-harbor-navy/45">left</div>
            </div>

          </div>
        </div>
      </DisclosureHeader>
      {expanded && <div className="divide-y divide-slate-100 px-4">
        {rows.map((row) => {
          const itemHistory = history.get(row.item.id) ?? [];
          const actions = budgetActions(row.item, row.dockState, row.spent, row.remaining);
          const isEditing = editingItemId === row.item.id;
          const saving = Boolean(savingRowIds[`${row.item.id}:${weekIndex ?? "month"}`]);
          return (
          <div key={row.item.id} className="grid gap-2 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
            <div className="min-w-0 sm:pr-4">
              <div className="flex items-start justify-between gap-3"><button type="button" onClick={() => { setDetailItemId(row.item.id); setAllHistory(false); }} className="text-left text-base font-semibold text-harbor-navy hover:text-teal-700 sm:text-sm">{row.item.name}</button><span className="shrink-0 font-bold tabular-nums sm:hidden">{formatMoney(row.budgeted)}</span></div>
              <div className="mt-0.5 text-xs font-medium text-harbor-navy/50">
                {row.dockState?.status === "skipped"
                  ? "Skipped"
                  : row.dockState?.status === "adjusted"
                    ? `${formatMoney(row.planned)} planned | ${formatMoney(row.budgeted)} current`
                    : `${formatMoney(row.spent)} ${actions.recordedLabel.toLowerCase()} | ${formatMoney(row.remaining)} left`}
              </div>
              {actions.recordedLabel !== "Spent" && row.spent === 0 && (row.dockState?.pendingUntil || row.item.preferredPaymentDate || row.item.paymentDueDate) && <p className="mt-1 text-xs text-harbor-navy/55">Due {formatShortDate(new Date(`${row.dockState?.pendingUntil || row.item.preferredPaymentDate || row.item.paymentDueDate}T00:00:00`))}</p>}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 sm:justify-end">
              <div className={`hidden text-right text-base font-bold tabular-nums sm:block ${row.remaining < 0 ? "text-harbor-red" : "text-harbor-navy"}`}>
                {formatMoney(row.remaining)}
                <span className="ml-1 text-xs font-semibold text-harbor-navy/45">left</span>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {actions.done && <button type="button" disabled={saving} onClick={() => void onMarkRow(row.item, weekIndex, "cleared")} className="min-h-11 rounded-md bg-harbor-teal px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{saving ? "Saving..." : actions.primaryLabel}</button>}
                {actions.spend && <button type="button" disabled={saving} onClick={() => onOpenSpend(row.item, weekIndex)} className="min-h-11 rounded-md bg-harbor-teal px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{actions.primaryLabel}</button>}
                {(actions.edit || actions.skip) && <button type="button" aria-label={`More actions for ${row.item.name}`} aria-haspopup="dialog" disabled={saving} onClick={() => setMenuItemId(row.item.id)} className="min-h-11 min-w-11 rounded-lg bg-slate-50 text-lg">&#8226;&#8226;&#8226;</button>}
                {detailItemId === row.item.id && <ActionSheet open title={row.item.name} onClose={() => setDetailItemId(null)}>
                  <div className="text-center"><p className="text-xl font-bold">{formatMoney(row.budgeted)} planned</p><p className="mt-1 text-xs text-slate-500">{row.item.category} &middot; {actions.recordedLabel === "Spent" ? "Allowance" : "Bill"}</p></div>
                  <div className="my-2"><div className="h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-harbor-teal" style={{ width: `${row.budgeted > 0 ? Math.min(100, row.spent / row.budgeted * 100) : 0}%` }} /></div><p className="mt-2 text-xs text-slate-500">{formatMoney(row.spent)} {actions.recordedLabel.toLowerCase()} &middot; {formatMoney(row.remaining)} left</p></div>
                  {(actions.spend || actions.done) && <button disabled={saving} className="bg-harbor-teal font-semibold text-white" onClick={() => { setDetailItemId(null); if (actions.spend) onOpenSpend(row.item, weekIndex); else void onMarkRow(row.item, weekIndex, "cleared"); }}>{actions.primaryLabel}</button>}
                  <section className="mt-3 border-t pt-3"><h3 className="text-sm font-bold">Spending in this month</h3>{itemHistory.length ? <ul className="mt-2 divide-y divide-slate-100">{itemHistory.slice(0, allHistory ? undefined : 5).map((entry) => <li key={entry.id} className="flex items-center justify-between gap-3 py-2 text-xs"><span>{formatShortDate(new Date(`${entry.date}T00:00:00`))} &middot; {entry.note || row.item.name}</span><strong>{formatMoney(entry.amount)}</strong></li>)}</ul> : <p className="mt-2 text-xs text-slate-500">No recorded spending this month.</p>}{!allHistory && itemHistory.length > 5 && <button onClick={() => setAllHistory(true)} className="min-h-11 text-sm text-teal-700">View all spending</button>}</section>
                  {actions.edit && <button onClick={() => { setDetailItemId(null); setEditingItemId(row.item.id); setAmountDraft(row.budgeted.toFixed(2)); }} className="border-t text-sm">Edit this occurrence</button>}
                  {actions.skip && <button disabled={saving} onClick={() => { setDetailItemId(null); void onMarkRow(row.item, weekIndex, "skipped"); }} className="text-sm text-red-600">Skip this occurrence</button>}
                </ActionSheet>}
                <ActionSheet open={menuItemId === row.item.id} title={row.item.name} onClose={() => setMenuItemId(null)}>
                  {actions.edit && <button type="button" disabled={saving} onClick={() => { setMenuItemId(null); setEditingItemId(row.item.id); setAmountDraft(row.budgeted.toFixed(2)); }} className="bg-slate-50">Edit this occurrence</button>}
                  {actions.skip && <button type="button" disabled={saving} onClick={() => { setMenuItemId(null); void onMarkRow(row.item, weekIndex, "skipped"); }} className="text-harbor-red">Skip this occurrence</button>}
                </ActionSheet>
                {actions.restore && <button type="button" disabled={saving} onClick={() => void onMarkRow(row.item, weekIndex, "upcoming")} className="min-h-11 rounded-md border border-slate-200 px-3 text-xs font-semibold">Restore</button>}
              </div>
            </div>
            {isEditing && (
              <div className="rounded-md border border-teal-200 bg-teal-50 p-2 sm:col-span-2">
                <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
                  <FinancialInput aria-label={`Amount for ${row.item.name}`} type="number" min="0" step="0.01" inputMode="decimal" value={amountDraft} onFocus={(event) => event.currentTarget.select()} onChange={(event) => setAmountDraft(event.target.value)} className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm" />
                  <button type="button" disabled={saving || amountDraft.trim() === "" || !Number.isFinite(Number(amountDraft)) || Number(amountDraft) < 0} onClick={() => {
                    void onAdjustRow(row.item, weekIndex, Number(amountDraft));
                    setEditingItemId(null);
                  }} className="rounded-md bg-harbor-teal px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{saving ? "Saving..." : "Save Amount"}</button>
                  <button type="button" disabled={saving} onClick={() => setEditingItemId(null)} className="rounded-md px-3 py-2 text-xs font-semibold text-harbor-navy/45 disabled:opacity-50">Cancel</button>
                </div>
              </div>
            )}
          </div>
        );})}
      </div>}
    </section>
  );
}

function chartAccent(chart: string) {
  const accents = [
    { border: "border-cyan-200", header: "border-cyan-100 bg-cyan-50", amount: "text-cyan-800", button: "border-cyan-200 text-cyan-700 hover:bg-cyan-700" },
    { border: "border-emerald-200", header: "border-emerald-100 bg-emerald-50", amount: "text-emerald-800", button: "border-emerald-200 text-emerald-700 hover:bg-emerald-700" },
    { border: "border-rose-200", header: "border-rose-100 bg-rose-50", amount: "text-rose-800", button: "border-rose-200 text-rose-700 hover:bg-rose-700" },
    { border: "border-amber-200", header: "border-amber-100 bg-amber-50", amount: "text-amber-800", button: "border-amber-200 text-amber-700 hover:bg-amber-700" },
    { border: "border-indigo-200", header: "border-indigo-100 bg-indigo-50", amount: "text-indigo-800", button: "border-indigo-200 text-indigo-700 hover:bg-indigo-700" },
  ];
  const index = [...chart].reduce((sum, char) => sum + char.charCodeAt(0), 0) % accents.length;
  return accents[index];
}

function WrapDecision({ performance, onSave, onLeave, onOver, onCancel, saving = false }: {
  performance: WeekPerformance;
  onSave: () => void;
  onLeave: () => void;
  onOver: () => void;
  onCancel: () => void;
  saving?: boolean;
}) {
  if (performance.remaining >= 0) {
    return (
      <div className="mt-3 rounded-md border border-harbor-teal-light bg-harbor-offwhite px-3 py-3">
        <p className="text-sm font-semibold text-harbor-green">You finished {formatMoney(performance.remaining)} under budget.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {Math.round(performance.remaining * 100) > 0 && (
            <button type="button" disabled={saving} onClick={onSave} className="rounded-md bg-harbor-teal px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{saving ? "Saving..." : `Save ${formatMoney(performance.remaining)}`}</button>
          )}
          <button type="button" disabled={saving} onClick={onLeave} className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-harbor-navy/65 disabled:opacity-50">Leave It</button>
          <button type="button" disabled={saving} onClick={onCancel} className="rounded-md px-3 py-1.5 text-xs font-semibold text-harbor-navy/45 disabled:opacity-50">Cancel</button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-md border border-slate-200 bg-white px-3 py-3">
      <p className="text-sm font-semibold text-harbor-red">You finished {formatMoney(Math.abs(performance.remaining))} over budget.</p>
      <p className="mt-1 text-xs text-harbor-navy/50">The additional spending is already reflected in your future cash forecast.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={saving} onClick={onOver} className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-semibold text-harbor-navy/65 disabled:opacity-50">Acknowledge</button>
        <button type="button" disabled={saving} onClick={onCancel} className="rounded-md px-3 py-1.5 text-xs font-semibold text-harbor-navy/45 disabled:opacity-50">Cancel</button>
      </div>
    </div>
  );
}

function SpendingLog({ entries, rowsById, settings, onDelete, deletingIds }: {
  entries: SpendLogEntry[];
  rowsById: Map<string, LineItem>;
  settings: AppSettings;
  onDelete: (entry: SpendLogEntry) => void | Promise<void>;
  deletingIds: Record<string, boolean>;
}) {
  return (
    <section className="border-t border-slate-200 pt-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-xl font-bold">Spending Log</h2>
        <p className="text-xs text-harbor-navy/45">Remove mistaken entries here.</p>
      </div>
      <div className="mt-3 hidden md:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-100 text-left text-xs font-semibold uppercase tracking-wide text-harbor-navy/40">
              <th className="py-2 pr-3">Date</th>
              <th className="px-3 py-2">Plan</th>
              <th className="px-3 py-2">Payment</th>
              <th className="px-3 py-2">Note</th>
              <th className="px-3 py-2 text-right">Amount</th>
              <th className="py-2 pl-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => {
              const item = rowsById.get(entry.rippleId);
              const date = new Date(`${entry.date}T00:00:00`);
              return (
                <tr key={entry.id} className="border-b border-slate-100 last:border-0">
                  <td className="py-2 pr-3 font-medium">{formatShortDate(date)}</td>
                  <td className="px-3 py-2 font-semibold">{item?.name ?? "Deleted plan"}</td>
                  <td className="px-3 py-2 text-harbor-navy/60">{paymentMethodLabel(entry.paymentMethod, settings)}</td>
                  <td className="px-3 py-2 text-harbor-navy/55">{entry.note ?? ""}</td>
                  <td className="px-3 py-2 text-right font-bold">{formatMoney(entry.amount)}</td>
                  <td className="py-2 pl-3 text-right">
                    <button type="button" disabled={Boolean(deletingIds[entry.id])} onClick={() => void onDelete(entry)} className="rounded-md border border-slate-200 px-2 py-1 text-xs font-semibold text-harbor-red hover:border-harbor-red/30 hover:bg-red-50 disabled:opacity-50">{deletingIds[entry.id] ? "Deleting..." : "Delete"}</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 divide-y divide-slate-100 md:hidden">
        {entries.map((entry) => {
          const item = rowsById.get(entry.rippleId);
          const date = new Date(`${entry.date}T00:00:00`);
          return (
            <div key={entry.id} className="py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate font-semibold">{item?.name ?? "Deleted plan"}</div>
                  <div className="mt-0.5 text-xs text-harbor-navy/50">{item?.category ?? "Budget"} | {paymentMethodLabel(entry.paymentMethod, settings)} | {formatShortDate(date)}</div>
                  {entry.note && <div className="mt-1 text-sm text-harbor-navy/55">{entry.note}</div>}
                </div>
                <div className="shrink-0 text-right font-bold tabular-nums">{formatMoney(entry.amount)}</div>
              </div>
              <div className="mt-2 flex justify-end">
                <button type="button" disabled={Boolean(deletingIds[entry.id])} onClick={() => void onDelete(entry)} className="rounded-md border border-slate-200 px-3 py-2 text-xs font-semibold text-harbor-red disabled:opacity-50">{deletingIds[entry.id] ? "Deleting..." : "Delete"}</button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function SpendForm({
  title,
  draft,
  items,
  settings,
  onChange,
  onSave,
  onCancel,
  error,
  saving = false,
  onSelectItem,
  showPlan = false,
}: {
  title: string;
  draft: SpendDraft;
  items: LineItem[];
  settings: AppSettings;
  onChange: React.Dispatch<React.SetStateAction<SpendDraft>>;
  onSave: () => void | Promise<void>;
  onCancel: () => void;
  error?: string | null;
  saving?: boolean;
  onSelectItem?: (item: LineItem) => void;
  showPlan?: boolean;
}) {
  const selected = items.find((item) => item.id === draft.itemId);
  return (
    <div id="budget-spend-form" className="mt-4 rounded-xl border border-teal-200 bg-teal-50 p-3 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-sm font-bold">{title}</h3>
        <button type="button" onClick={onCancel} className="text-xs font-semibold text-harbor-navy/45">Close</button>
      </div>
      <div className={`grid gap-2 ${showPlan ? "md:grid-cols-[1.5fr_1fr_1fr_1fr]" : "md:grid-cols-4"}`}>
        {showPlan && (
          <select className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm" value={draft.itemId} onChange={(event) => {
            const item = items.find((candidate) => candidate.id === event.target.value);
            if (item && onSelectItem) {
              onSelectItem(item);
              return;
            }
            onChange((current) => ({ ...current, itemId: event.target.value, paymentMethod: item?.paymentMethod ?? current.paymentMethod }));
          }}>
            {items.map((item) => <option key={item.id} value={item.id}>{item.category} | {item.name}</option>)}
          </select>
        )}
        <FinancialInput data-spend-amount className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm" type="number" min="0" step="0.01" inputMode="decimal" placeholder="Amount" value={draft.amount} onFocus={(event) => event.currentTarget.select()} onChange={(event) => onChange((current) => ({ ...current, amount: event.target.value }))} />
        <select className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm" value={draft.paymentMethod} onChange={(event) => onChange((current) => ({ ...current, paymentMethod: event.target.value as PaymentMethod }))}>
          <option value="checking">Checking</option>
          {settings.creditCards.map((card) => <option key={card.id} value={card.id}>{card.label}</option>)}
        </select>
        <input className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm" type="date" value={draft.date} onChange={(event) => onChange((current) => ({ ...current, date: event.target.value }))} />
        <input className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm" placeholder="Note" value={draft.note} onChange={(event) => onChange((current) => ({ ...current, note: event.target.value }))} />
      </div>
      {error && <p className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-harbor-red">{error}</p>}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-harbor-navy/50">{selected && (isCardMethod(draft.paymentMethod) ? "Budget updates now. Dock sees the future card payment." : `Budget updates now. Dock uses ${paymentMethodLabel(draft.paymentMethod, settings)} cash timing.`)}</p>
        <button type="button" disabled={saving} onClick={() => void onSave()} className="rounded-md bg-harbor-teal px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{saving ? "Saving..." : "Save"}</button>
      </div>
    </div>
  );
}

function groupRowsByChart(rows: BudgetWeekRow[]) {
  return rows.reduce<Record<string, BudgetWeekRow[]>>((result, row) => {
    const chart = row.item.category || "Other";
    return { ...result, [chart]: [...(result[chart] ?? []), row] };
  }, {});
}

function wrapOutcomeLabel(status: WeekStatus, remaining: number) {
  if (status === "saved") return `Saved ${formatMoney(Math.max(remaining, 0))}`;
  if (status === "over") return "Overspend acknowledged";
  return "Left in checking";
}

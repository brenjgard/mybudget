import { statementProgress, statementPayments, paymentAmount } from "./card-payments";
import { isoDate } from "./harbor-domain";
import type { HarborCardObligation } from "./harbor-domain";
import type { DockItemState } from "./types";

export type HomeCardStatus = "Statement still to pay" | "Payment scheduled" | "Paid" | "Projected next cycle";
export type HomeCardRow = { id: string; cardId: string; label: string; status: HomeCardStatus; amount: number; date?: string };

export function homeCardSummary(obligations: HarborCardObligation[], states: DockItemState[]) {
  const byId = new Map<string, DockItemState>();
  for (const state of states) {
    if (state.itemKind !== "credit_card_payment") continue;
    const previous = byId.get(state.itemId);
    if (!previous || (state.updatedAt ?? state.statusUpdatedAt ?? "") >= (previous.updatedAt ?? previous.statusUpdatedAt ?? "")) {
      byId.set(state.itemId, state);
    }
  }
  const cardStates = [...byId.values()];
  const rows: HomeCardRow[] = [];
  for (const obligation of obligations) {
    const card = obligation.card;
    const statements = cardStates.filter(row => {
      if (row.status === "skipped" || row.itemId.split(":")[1] !== card.id) return false;
      if (row.itemId.startsWith("card-statement:")) return true;
      if (!row.itemId.startsWith("opening-card-payment:")) return false;
      const replacement = byId.get(row.itemId.replace("opening-card-payment:", "card-statement:"));
      return !replacement || replacement.status === "skipped";
    });
    for (const statement of statements) {
      const progress = statementProgress(statement, cardStates);
      // Partition unpaid dollars: scheduling covers an obligation but is not a payment receipt.
      const scheduled = Math.min(progress.outstanding, Math.max(0, progress.scheduled));
      const stillToPay = Math.max(0, progress.outstanding - scheduled);
      const base = { cardId: card.id, label: card.label, date: statement.pendingUntil ?? statement.itemId.split(":")[2] };
      if (stillToPay > 0) rows.push({ ...base, id: statement.itemId + ":remaining", status: "Statement still to pay", amount: stillToPay });
      let coverage = scheduled;
      const payments = statement.itemId.startsWith("opening-card-payment:") ? [statement] : statementPayments(statement, cardStates);
      for (const payment of payments.filter(row => row.status !== "cleared" && row.status !== "skipped")) {
        const amount = Math.min(coverage, Math.max(0, paymentAmount(payment)));
        if (amount > 0) rows.push({ ...base, date: payment.pendingUntil ?? base.date, id: payment.itemId + ":scheduled", status: "Payment scheduled", amount });
        coverage -= amount;
      }
      if (progress.isPaid) rows.push({ ...base, id: statement.itemId + ":paid", status: "Paid", amount: progress.paid });
    }
    // A recorded statement supersedes the estimate for that same due-date cycle.
    if (obligation.amount > 0 && !statements.some(row => (row.itemId.split(":")[2] ?? row.pendingUntil) === isoDate(obligation.dueDate))) {
      rows.push({ id: card.id + ":projected", cardId: card.id, label: card.label, date: isoDate(obligation.dueDate), status: "Projected next cycle", amount: obligation.amount });
    }
  }
  rows.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || a.label.localeCompare(b.label));
  const stillToPay = rows.filter(row => row.status === "Statement still to pay");
  const scheduled = rows.filter(row => row.status === "Payment scheduled");
  const firstDue = rows.find(row => row.status !== "Paid" && row.amount > 0 && row.date);
  const next = firstDue?.status === "Statement still to pay"
    ? scheduled.find(row => row.cardId === firstDue.cardId && row.date === firstDue.date) ?? firstDue
    : firstDue;
  // Home shows the latest paid statement per card; Fleet retains the full history.
  const latestPaid = new Map<string, string>();
  for (const row of rows) {
    if (row.status === "Paid" && (row.date ?? "") >= (latestPaid.get(row.cardId) ?? "")) {
      latestPaid.set(row.cardId, row.date ?? "");
    }
  }
  return {
    rows: rows.filter(row => row.status !== "Paid" || (row.date ?? "") === latestPaid.get(row.cardId)),
    stillToPay: stillToPay.reduce((sum, row) => sum + row.amount, 0),
    scheduled: scheduled.reduce((sum, row) => sum + row.amount, 0),
    paymentCount: scheduled.length,
    next,
  };
}

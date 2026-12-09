"use client";

import Link from "next/link";
import { saveOnboardingState } from "../lib/onboarding-repo";
import { remainingSetup } from "../lib/onboarding-state";
import { HarborLoading } from "../components/HarborLoading";
import { HomeCardObligations } from "../components/HomeCardObligations";
import { useEffect, useState } from "react";
import { formatMoney } from "../lib/harbor-domain";
import { HomeChecking } from "../components/HomeChecking";
import { loadHomeDashboard, type HomeDashboard } from "../lib/home-dashboard";

export default function HomePage() {
  const [dashboard, setDashboard] = useState<HomeDashboard | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  function refresh() {
    setLoading(true);
    setError(null);
    setAttempt(value => value + 1);
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const result = await loadHomeDashboard();
        if (cancelled) return;
        if (!result) {
          window.location.assign("/setup");
          return;
        }
        setDashboard(result);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Home could not be loaded.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [attempt]);

  const setup = dashboard?.setup;
  const overview = dashboard?.summary;
  const tasks = dashboard && setup?.complete && !setup.dismissed && !dismissed ? remainingSetup(dashboard.settings) : [];
  const percent = overview && overview.budgeted > 0 ? Math.round(overview.spent / overview.budgeted * 100) : 0;
  return <main className="harbor-page home-page min-w-0 flex-1 text-harbor-navy">
    <header className="home-coastal-header"><div className="mx-auto max-w-6xl px-4 py-7 sm:px-8 sm:py-9"><h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Home</h1><p className="mt-2 max-w-xs text-sm text-harbor-navy/80 sm:max-w-md sm:text-base">Your daily snapshot. Update, review, and stay ahead.</p></div></header>
    <div className="mx-auto max-w-6xl space-y-4 px-3 pb-8 sm:space-y-5 sm:px-8">
      {error && <div role="alert" className="home-panel p-4 text-sm text-rose-700">{error}<button onClick={refresh} className="ml-3 min-h-11 font-semibold underline">Retry Home</button></div>}
      <HomeChecking outlook={dashboard?.checking ?? null} unavailable={Boolean(error) && !dashboard} refreshing={loading || Boolean(error)} onRefresh={refresh} />
      {setup && tasks.length > 0 && <section className="home-panel p-4 sm:p-5" aria-labelledby="finish-setup"><div className="flex items-center justify-between gap-3"><h2 id="finish-setup" className="font-bold">Finish setting up Harbor</h2><button disabled={dismissing} className="min-h-11 px-2 text-sm text-slate-500 underline" onClick={async () => { setDismissing(true); setSetupError(null); try { await saveOnboardingState({ ...setup, dismissed: true }); setDismissed(true); } catch { setSetupError("Could not dismiss setup. Please try again."); } finally { setDismissing(false); } }}>{dismissing ? "Saving..." : "Dismiss"}</button></div><p className="text-sm text-slate-500">Your forecast will get more accurate as you add income, spending, and card details.</p>{setupError && <p role="alert" className="text-sm text-rose-700">{setupError}</p>}<div className="mt-3 flex flex-wrap gap-2">{tasks.map(task => <Link key={task.label} href={task.href} className="inline-flex min-h-11 items-center rounded-lg border border-teal-200 bg-teal-50 px-3 text-sm font-semibold text-teal-800">{task.label} &rarr;</Link>)}</div></section>}

      <section aria-labelledby="home-budget" className="home-panel p-4 sm:p-6"><div className="flex items-center justify-between gap-3"><h2 id="home-budget" className="text-lg font-bold">This week&apos;s budget</h2><Link href="/budget" className="home-link">View Budget &rarr;</Link></div>
        <dl className="mt-4 grid grid-cols-3 divide-x divide-slate-200">{[["Planned", overview?.budgeted], ["Spent", overview?.spent], ["Left", overview?.remaining]].map(([label, amount]) => <div key={label} className="min-w-0 px-2 first:pl-0 sm:px-5"><dt className="text-xs text-slate-500">{label}</dt><dd className={"mt-1 text-sm font-bold tabular-nums sm:text-xl " + (Number(amount) < 0 ? "text-rose-700" : "")}>{amount === undefined ? <div className="home-skeleton h-6 w-full" /> : formatMoney(Number(amount))}</dd></div>)}</dl>
        <div className="mt-4 flex items-center gap-3"><div role="progressbar" aria-label="Weekly budget spent" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100,Math.max(0,percent))} className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100"><div className={"h-full rounded-full " + (percent > 100 ? "bg-amber-500" : "bg-harbor-teal")} style={{ width: Math.min(100,Math.max(0,percent)) + "%" }} /></div><span className="text-xs text-slate-500">{overview ? overview.budgeted > 0 ? percent + "% spent" : "No planned budget" : error ? "Unavailable" : <HarborLoading compact label="Loading budget" />}</span></div>
      </section>
      {dashboard ? <HomeCardObligations settings={dashboard.settings} activity={dashboard.cards} refreshing={loading || Boolean(error)} onRefresh={refresh} /> : <section className="home-panel p-4 sm:p-6" aria-label="Loading credit cards"><div className="flex items-center justify-between"><h2 className="text-lg font-bold">Credit cards</h2><Link href="/fleet" className="home-link">View Fleet &rarr;</Link></div><p className="mt-1 text-sm text-slate-500">Keep your balances current and see what&apos;s coming up.</p><div className="mt-4 grid gap-3 lg:grid-cols-3">{[0,1,2].map(index => <div key={index} className="rounded-xl border border-slate-100 p-4"><div className="home-skeleton h-4 w-24" /><div className="home-skeleton mt-2 h-6 w-32" /><div className="home-skeleton mt-3 h-10 w-full" /></div>)}</div><div className="mt-4">{error ? <p className="text-xs text-slate-500">Credit cards unavailable</p> : <HarborLoading compact label="Loading credit cards" />}</div><div className="home-skeleton mt-3 h-20 w-full" /></section>}
    </div>
  </main>;
}

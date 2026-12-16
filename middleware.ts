import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { parseOnboarding } from "./app/lib/onboarding-state";
import { NextResponse, type NextRequest } from "next/server";
import { getSupabaseProjectHost, isApprovedBetaUserWithClient, type SupabaseLikeClient } from "./app/lib/beta-access-core";
import { updateSession } from "./app/lib/supabase/middleware";

const PUBLIC_PATHS = ["/beta", "/beta/pending", "/login", "/signup"];

function isPublicPath(pathname: string) {
  return PUBLIC_PATHS.includes(pathname) || pathname.startsWith("/auth/");
}

function isAuthEntryPath(pathname: string) {
  return PUBLIC_PATHS.includes(pathname);
}

function withCookies(from: NextResponse, to: NextResponse) {
  from.cookies.getAll().forEach((cookie) => {
    to.cookies.set(cookie);
  });

  return to;
}

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // The auth route handlers manage their own cookies and do not need a refresh first.
  if (pathname.startsWith("/auth/")) return NextResponse.next();

  const { response, user, error, supabase } = await updateSession(request);
  const isPublic = isPublicPath(pathname);
  const isAuthEntry = isAuthEntryPath(pathname);

  const authUnavailable = error && (
    isAuthRetryableFetchError(error) || error.name === "AuthUnknownError"
    || error.status === 429 || (error.status ?? 0) >= 500
  );
  if (authUnavailable) {
    if (isPublic) return NextResponse.next();
    return new NextResponse(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Harbor · Try again</title></head>
<body><main><h1>Harbor couldn’t check your session</h1>
<p>The sign-in service is temporarily unavailable.</p><p><a href="">Try again</a></p></main></body>
</html>`, {
      status: 503,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "5" },
    });
  }

  if (!user && !isPublic) {
    const betaUrl = new URL("/beta", request.url);
    betaUrl.searchParams.set("next", `${pathname}${search}`);
    return withCookies(response, NextResponse.redirect(betaUrl));
  }

  if (user) {
    const email = user.email ?? "";
    const approval = email
      ? await isApprovedBetaUserWithClient(supabase as unknown as SupabaseLikeClient, email)
      : { approved: false, normalizedEmail: "", count: 0, error: null };
    const isApproved = approval.approved && !approval.error;

    console.info("[beta-middleware]", {
      host: request.headers.get("host"),
      supabaseHost: getSupabaseProjectHost(),
      pathname,
      userEmail: approval.normalizedEmail,
      hasUser: true,
      approved: isApproved,
      approvedRowsVisible: approval.count,
      approvalError: approval.error?.message ?? null,
      redirect: !isApproved && pathname !== "/beta/pending" && !pathname.startsWith("/auth/")
        ? "/beta/pending"
        : isApproved && (isAuthEntry || pathname === "/beta" || pathname === "/beta/pending")
          ? "/home"
          : null,
    });

    if (!isApproved && pathname !== "/beta/pending" && !pathname.startsWith("/auth/")) {
      return withCookies(response, NextResponse.redirect(new URL("/beta/pending", request.url)));
    }

    if (isApproved && (isAuthEntry || pathname === "/beta" || pathname === "/beta/pending")) {
      return withCookies(response, NextResponse.redirect(new URL("/home", request.url)));
    }
  }
  if (user && !isPublic && !pathname.startsWith("/auth/")) {
    const progress = parseOnboarding(user.user_metadata?.harbor_onboarding);
    // Check the established account data as well as progress, never a single empty amount.
    const [budget, accounts, items] = await Promise.all([
      supabase.from("budget_settings").select("checking_balance").eq("user_id", user.id).maybeSingle(),
      supabase.from("payment_accounts").select("id").eq("user_id", user.id).limit(1),
      supabase.from("line_items").select("id").eq("user_id", user.id).limit(1),
    ]);
    // Let the page show a retryable data error rather than misclassifying failed reads as a new user.
    if (!budget.error && !accounts.error && !items.error) {
      const established = budget.data?.checking_balance != null || Boolean(accounts.data?.length || items.data?.length);
      const setup = !established || Boolean(progress && !progress.complete);
      if (setup && pathname !== "/setup") return withCookies(response, NextResponse.redirect(new URL("/setup", request.url)));
      if (!setup && pathname === "/setup") return withCookies(response, NextResponse.redirect(new URL("/home", request.url)));
    }
  }
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};

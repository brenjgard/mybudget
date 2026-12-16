import { isAuthError, isAuthRetryableFetchError } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { getSupabaseProjectHost, isApprovedBetaUserWithClient, type SupabaseLikeClient } from "../../lib/beta-access-core";
import { createClient } from "../../lib/supabase/server";

function getNextPath(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || !value.startsWith("/")) {
    return "/home";
  }

  if (value === "/beta" || value === "/beta/pending" || value.startsWith("/login") || value.startsWith("/signup")) {
    return "/home";
  }

  return value;
}

export async function POST(request: Request) {
  const formData = await request.formData();
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const next = getNextPath(formData.get("next"));

  const cookieResponse = NextResponse.next();

  function redirectWithAuthCookies(url: URL) {
    const response = NextResponse.redirect(url, 303);
    cookieResponse.cookies.getAll().forEach((cookie) => {
      response.cookies.set(cookie);
    });
    return response;
  }

  function redirectWithSignInError(error: unknown) {
    const authError = isAuthError(error) ? error : null;
    const status = authError?.status;
    const upstreamFailure = !authError || isAuthRetryableFetchError(error)
      || authError.name === "AuthUnknownError" || status === undefined || status >= 500;
    if (upstreamFailure) {
      console.error("[beta-login:auth-unavailable]", {
        host: request.headers.get("host"),
        supabaseHost: getSupabaseProjectHost(),
        errorType: error instanceof Error ? error.name : typeof error,
        status,
        code: authError?.code,
      });
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("error", upstreamFailure ? "Harbor couldn’t reach the sign-in service. Please try again in a moment." : authError.message);
    loginUrl.searchParams.set("next", next);
    return redirectWithAuthCookies(loginUrl);
  }

  let supabase;
  try {
    supabase = await createClient(cookieResponse);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) return redirectWithSignInError(error);
  } catch (error) {
    return redirectWithSignInError(error);
  }

  const approval = await isApprovedBetaUserWithClient(supabase as unknown as SupabaseLikeClient, email);
  const isApproved = approval.approved && !approval.error;
  const redirectPath = isApproved ? next : "/beta/pending";

  console.info("[beta-login]", {
    host: request.headers.get("host"),
    supabaseHost: getSupabaseProjectHost(),
    email: approval.normalizedEmail,
    signedIn: true,
    approved: isApproved,
    approvedRowsVisible: approval.count,
    approvalError: approval.error?.message ?? null,
    redirect: redirectPath,
  });

  if (!isApproved) {
    return redirectWithAuthCookies(new URL("/beta/pending", request.url));
  }

  return redirectWithAuthCookies(new URL(next, request.url));
}

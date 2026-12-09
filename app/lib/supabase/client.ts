"use client";

import { createBrowserClient } from "@supabase/ssr";

export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
}

// Share only an in-flight verification. Later reads still verify the current session.
let verification: ReturnType<typeof verifyUser> | undefined;

async function verifyUser() {
  const { auth } = createClient();
  const { data: sessionData, error: sessionError } = await auth.getSession();
  if (sessionError) throw sessionError;
  // Verify with the server without holding the browser session lock over the request.
  const { data, error } = await auth.getUser(sessionData.session?.access_token);
  if (error) throw error;
  return data.user;
}

export function getVerifiedUser() {
  return verification ??= verifyUser().finally(() => { verification = undefined; });
}

"use client";
import { createClient, getVerifiedUser } from "./supabase/client";
import { scopedStorageKey } from "./local-storage-scope";
import { parseOnboarding } from "./onboarding-state";
import type { OnboardingState } from "./onboarding-state";

const KEY = "harbor_onboarding";
export function onboardingForUser(user: Awaited<ReturnType<typeof getVerifiedUser>>) {
  return user ? parseOnboarding(user.user_metadata?.[KEY]) : parseOnboarding(JSON.parse(localStorage.getItem(scopedStorageKey(KEY)) ?? "null"));
}

export async function getOnboardingState() {
  return onboardingForUser(await getVerifiedUser());
}
export async function saveOnboardingState(state: OnboardingState) {
  if (await getVerifiedUser()) {
    const result = await createClient().auth.updateUser({ data: { [KEY]: state } });
    if (result.error) throw result.error;
  } else localStorage.setItem(scopedStorageKey(KEY), JSON.stringify(state));
  return state;
}

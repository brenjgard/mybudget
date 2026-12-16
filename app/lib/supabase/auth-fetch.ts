export async function fetchWithAuthDiagnostics(input: RequestInfo | URL, init?: RequestInit) {
  const response = await fetch(input, init);
  const requestUrl = new URL(input instanceof Request ? input.url : input);
  const endpoint = requestUrl.pathname.match(/^\/auth\/v1\/(token|user|signup|logout)\/?$/)?.[1];
  if (!endpoint) return response;

  const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const expectsBody = endpoint !== "logout" || !response.ok;
  const isJson = contentType === "application/json" || Boolean(contentType?.endsWith("+json"));
  const gatewayFailure = response.status === 526 || (expectsBody && contentType === "text/html");
  if (gatewayFailure || response.redirected || (expectsBody && !isJson)) {
    console.warn("[supabase-auth:unexpected-response]", {
      endpoint,
      grant: requestUrl.searchParams.get("grant_type") === "refresh_token" ? "refresh_token"
        : requestUrl.searchParams.get("grant_type") === "password" ? "password" : undefined,
      upstreamHost: requestUrl.hostname,
      responseHost: response.url ? new URL(response.url).hostname : undefined,
      status: response.status,
      contentType: contentType ?? null,
      redirected: response.redirected,
    });
  }
  // Supabase can discard the session on a parse error. Treat an intermediary
  // HTML response as retryable so its refresh logic keeps the session cookie.
  if (gatewayFailure) {
    return new Response(null, { status: 503, statusText: "Authentication service unavailable" });
  }
  return response;
}

/* eslint-disable @typescript-eslint/no-require-imports -- Test the route with the real Supabase auth parser and a fixture transport. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const { AuthRetryableFetchError, AuthSessionMissingError, createClient } = require("@supabase/supabase-js");
const { NextRequest, NextResponse } = require("next/server");

require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, filename);

let authResponse;
let sessionError;
let sessionChecks = 0;
const originalLoad = Module._load;
Module._load = function (name, parent, isMain) {
  if (name === "../../lib/supabase/server" && parent.filename.endsWith("/app/auth/login/route.ts")) {
    return {
      createClient: () => createClient("https://fixture.supabase.co", "fixture", {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: async () => authResponse },
      }),
    };
  }
  if (name === "./app/lib/supabase/middleware" && parent.filename.endsWith("/middleware.ts")) {
    return {
      async updateSession() {
        sessionChecks++;
        const response = NextResponse.next();
        response.cookies.delete("fixture-session");
        return { response, user: null, error: sessionError };
      },
    };
  }
  return originalLoad.call(this, name, parent, isMain);
};

const { POST } = require("../app/auth/login/route.ts");
const { middleware } = require("../middleware.ts");
const { fetchWithAuthDiagnostics } = require("../app/lib/supabase/auth-fetch.ts");

async function submit(response) {
  authResponse = response;
  const request = new Request("https://harbor.example/auth/login", {
    method: "POST",
    body: new URLSearchParams({ email: "fixture@example.test", password: "fixture", next: "/budget" }),
  });
  const result = await POST(request);
  assert.equal(result.status, 303);
  const destination = new URL(result.headers.get("location"));
  assert.equal(destination.pathname, "/login");
  assert.equal(destination.searchParams.get("next"), "/budget");
  return destination.searchParams.get("error");
}

(async () => {
  for (const status of [200, 403, 503]) {
    const error = await submit(new Response("<!DOCTYPE html><html>Upstream page</html>", {
      status,
      headers: { "Content-Type": "text/html" },
    }));
    assert.match(error, /couldn’t reach the sign-in service/);
  }
  const error = await submit(Response.json({ code: "invalid_credentials", message: "Invalid login credentials" }, {
    status: 400,
    headers: { "X-Supabase-Api-Version": "2024-01-01" },
  }));
  assert.equal(error, "Invalid login credentials");
  console.log("PASS HTML and outage responses show a retry message, and invalid credentials retain their error.");

  const originalFetch = global.fetch;
  const originalWarn = console.warn;
  const html = new Response("<!DOCTYPE html>", { status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } });
  Object.defineProperties(html, { url: { value: "https://gateway.example/error?secret=fixture" }, redirected: { value: true } });
  const warnings = [];
  try {
    global.fetch = async () => html;
    console.warn = (...args) => warnings.push(args);
    const response = await fetchWithAuthDiagnostics("https://fixture.supabase.co/auth/v1/token?grant_type=refresh_token&secret=fixture");
    assert.equal(response.status, 503);
    assert.deepEqual(warnings, [["[supabase-auth:unexpected-response]", {
      endpoint: "token",
      grant: "refresh_token",
      upstreamHost: "fixture.supabase.co",
      responseHost: "gateway.example",
      status: 403,
      contentType: "text/html",
      redirected: true,
    }]]);
    assert.equal(html.bodyUsed, false);
    global.fetch = async () => Response.json({});
    await fetchWithAuthDiagnostics("https://fixture.supabase.co/auth/v1/user");
    assert.equal(warnings.length, 1);
    global.fetch = async () => Response.json({ message: "Invalid SSL certificate" }, { status: 526 });
    const tlsFailure = await fetchWithAuthDiagnostics("https://fixture.supabase.co/auth/v1/token?grant_type=refresh_token");
    assert.equal(tlsFailure.status, 503);
    assert.equal(warnings[1][1].status, 526);
  } finally {
    global.fetch = originalFetch;
    console.warn = originalWarn;
  }
  console.log("PASS diagnostics identify the upstream redirect without reading the body or logging query values.");

  const homeRequest = new NextRequest("https://harbor.example/home");
  sessionError = new AuthRetryableFetchError("Fixture upstream error", 503);
  const unavailable = await middleware(homeRequest);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get("set-cookie"), null);
  assert.equal(unavailable.headers.get("location"), null);
  assert.equal(unavailable.headers.get("cache-control"), "no-store");
  assert.match(await unavailable.text(), /Try again/);
  sessionError = new AuthSessionMissingError();
  const signedOut = await middleware(homeRequest);
  assert.equal(signedOut.status, 307);
  assert.match(signedOut.headers.get("location"), /\/beta\?next=%2Fhome/);
  const checksBeforeLogin = sessionChecks;
  await middleware(new NextRequest("https://harbor.example/auth/login", { method: "POST" }));
  assert.equal(sessionChecks, checksBeforeLogin);
  console.log("PASS protected route errors preserve cookies and allow retry, while missing sessions still redirect to sign-in.");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

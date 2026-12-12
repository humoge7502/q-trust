import { NextRequest, NextResponse } from "next/server";

/**
 * Nonce-based Content-Security-Policy for dynamically rendered routes (TD-18).
 *
 * WHY NONCES ONLY ON DYNAMIC ROUTES
 * ---------------------------------
 * Next.js applies a request nonce automatically, but only while rendering
 * server-side — static pages are generated at build time with no request
 * headers, so a nonce can never reach their inline bootstrap scripts.
 * Forcing every page dynamic (root-layout `connection()`) would destroy the
 * static optimization of the marketing/app pages for no proportional gain:
 * those pages render their data through React (auto-escaped) and contain no
 * server-rendered user-controlled HTML.
 *
 * The dynamic routes are exactly the ones that server-render record data
 * (verification results at `/v/[id]`, certification flows at `/certify`), so
 * they get the strict policy: per-request nonce + 'strict-dynamic', no
 * 'unsafe-inline'. Everything else keeps 'self' + 'unsafe-inline', explicitly
 * scoped by the matcher below — this is the residual TD-18 surface, narrowed
 * to prerendered pages whose only inline executable script is a constant
 * string in the root layout (also hash-allowlisted on dynamic routes, where
 * a nonce cannot reach a hand-written <script> in a shared layout).
 *
 * This proxy owns the CSP entirely; next.config.mjs no longer sets one
 * (two CSP headers would intersect and silently break the nonce tier).
 * Dev additionally needs 'unsafe-eval' for HMR (never in production).
 */

// Measured from .next/prerender-manifest.json: every route except these two
// families is prerendered static. `/v/[id]` and `/certify` declare
// `export const dynamic = "force-dynamic"`.
const DYNAMIC_PREFIXES = ["/v/", "/certify"];

// sha256 of the root layout's only hand-written inline script
// ("document.documentElement.classList.add('js')"). Constant content, so the
// hash is stable across builds. Verified against the served HTML in tests.
const LAYOUT_SCRIPT_HASH =
  "'sha256-Du+OJKJSbdUgz5nrHeWWINvez6XKDDU/tyj/5c2uvwo='";

function isDynamicRoute(pathname: string): boolean {
  return DYNAMIC_PREFIXES.some(
    (prefix) =>
      pathname === prefix.replace(/\/$/, "") || pathname.startsWith(prefix),
  );
}

function sharedDirectives(apiBase: string, rpcOrigin: string): string[] {
  return [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: https://ipfs.io https://explorer.walletconnect.com https://*.walletconnect.com",
    [
      "connect-src 'self'",
      apiBase,
      apiBase.replace(/^http/, "ws"),
      rpcOrigin,
      "https://sepolia.base.org",
      "https://mainnet.base.org",
      "wss://relay.walletconnect.com",
      "https://relay.walletconnect.com",
      "https://explorer.walletconnect.com",
      "https://explorer-api.walletconnect.com",
      "https://rpc.walletconnect.com",
      "https://rpc.walletconnect.org",
      "https://pulse.walletconnect.org",
      "https://*.walletconnect.org",
      "wss://*.walletconnect.org",
      "https://api.web3modal.org",
      "https://*.web3modal.org",
      "https://verify.walletconnect.com",
      "https://metamask-sdk.api.cx.metamask.io",
      "wss://metamask-sdk.api.cx.metamask.io",
      "https://ipfs.io",
    ].join(" "),
    "frame-src 'self' https://verify.walletconnect.com https://verify.walletconnect.org",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];
}

function buildStaticCsp(isDev: boolean, apiBase: string, rpcOrigin: string): string {
  const scriptSrc = isDev
    ? "'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'"
    : "'self' 'unsafe-inline' 'wasm-unsafe-eval'";
  const directives = sharedDirectives(apiBase, rpcOrigin);
  directives.splice(1, 0, `script-src ${scriptSrc}`);
  return directives.join("; ");
}

function buildDynamicCsp(
  nonce: string,
  isDev: boolean,
  apiBase: string,
  rpcOrigin: string,
): string {
  const directives = sharedDirectives(apiBase, rpcOrigin);
  directives.splice(
    1,
    0,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${
      isDev ? "'unsafe-eval' " : ""
    }'wasm-unsafe-eval' ${LAYOUT_SCRIPT_HASH}`,
  );
  return directives.join("; ");
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isDev = process.env.NODE_ENV !== "production";
  const dynamic = isDynamicRoute(pathname);

  const apiBase = process.env.NEXT_PUBLIC_QTRUST_API_URL ?? "http://localhost:3001";
  const configuredRpc =
    process.env.NEXT_PUBLIC_QTRUST_BASE_SEPOLIA_RPC ??
    process.env.QTRUST_RPC_URLS ??
    "https://sepolia.base.org";
  let rpcOrigin = "https://sepolia.base.org";
  try {
    rpcOrigin = new URL(configuredRpc.split(",")[0].trim()).origin;
  } catch {
    // keep the default origin when the env value is malformed
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = dynamic
    ? buildDynamicCsp(nonce, isDev, apiBase, rpcOrigin)
    : buildStaticCsp(isDev, apiBase, rpcOrigin);

  const requestHeaders = new Headers(request.headers);
  if (dynamic) {
    // Next extracts the nonce from the request CSP and applies it to the
    // framework scripts it emits for this response.
    requestHeaders.set("x-nonce", nonce);
    requestHeaders.set("Content-Security-Policy", csp);
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!api|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};

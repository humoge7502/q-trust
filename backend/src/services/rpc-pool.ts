import {
  createPublicClient,
  createWalletClient,
  http,
  type Account,
  type Address,
  type HttpTransport,
  type PublicClient,
  type WalletClient,
} from "viem";
import type { Chain } from "viem";
import { CHAIN } from "../config.js";
import { setRpcPoolHealth } from "../plugins/metrics.js";

const COOLDOWN_MS = 60_000;

function loadRpcUrls(): string[] {
  const pooled = process.env.QTRUST_RPC_URLS ?? "";
  const urls: string[] = [];
  for (const url of pooled.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (!urls.includes(url)) urls.push(url);
  }
  // Audit L-8: HTTPS public default instead of plaintext local HTTP.
  const fallback = process.env.QTRUST_BASE_SEPOLIA_RPC || "https://sepolia.base.org";
  if (!urls.includes(fallback)) urls.push(fallback);
  return urls;
}

interface RpcEndpoint {
  url: string;
  downUntil: number;
  /** True only after this endpoint passed a chain-ID check for CHAIN.id. */
  chainVerified: boolean;
  /** A wrong-chain endpoint is permanently excluded for this process. */
  chainMismatch: boolean;
}

const endpoints: RpcEndpoint[] = loadRpcUrls().map((url) => ({
  url,
  downUntil: 0,
  chainVerified: false,
  chainMismatch: false,
}));

let cursor = 0;

function updateHealthGauge(): void {
  setRpcPoolHealth(
    endpoints.filter((e) => e.downUntil > Date.now()).length,
    endpoints.length,
  );
}

const publicClients = new Map<string, PooledPublicClient>();
const walletClients = new Map<string, PooledWalletClient>();

function publicClientFor(url: string): PooledPublicClient {
  let client = publicClients.get(url);
  if (!client) {
    client = createPublicClient({
      chain: CHAIN,
      transport: http(url, { timeout: 30_000 }),
    });
    publicClients.set(url, client);
  }
  return client as PooledPublicClient;
}

interface ChainIdClient {
  getChainId: () => Promise<number>;
}

export interface RpcChainIdCheck {
  endpoint: string;
  ok: boolean;
  chainId?: number;
  expectedChainId: number;
  mismatched?: boolean;
  error?: string;
}

/**
 * QT-74: verify every configured endpoint reports the selected chain before
 * indexing/serving chain calls. A wrong-chain endpoint is permanently disabled
 * for this process; transport failures retain the normal cooldown behavior.
 */
let lastVerificationAttempt = 0;
let verificationInFlight: Promise<RpcChainIdCheck[]> | null = null;

async function verifyRpcEndpoints(
  targets: RpcEndpoint[],
  clientFor: (url: string) => ChainIdClient = publicClientFor,
  timeoutMs = 3_000,
): Promise<RpcChainIdCheck[]> {
  lastVerificationAttempt = Date.now();
  const checks = await Promise.all(
    targets.map(async (endpoint): Promise<RpcChainIdCheck> => {
      const label = describeEndpoints([endpoint.url]);
      if (endpoint.chainMismatch) {
        return {
          endpoint: label,
          ok: false,
          expectedChainId: CHAIN.id,
          mismatched: true,
        };
      }
      let timer: NodeJS.Timeout | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("chain ID check timed out")), timeoutMs);
          timer.unref?.();
        });
        const chainId = await Promise.race([clientFor(endpoint.url).getChainId(), timeout]);
        if (chainId !== CHAIN.id) {
          endpoint.chainVerified = false;
          endpoint.chainMismatch = true;
          endpoint.downUntil = Number.POSITIVE_INFINITY;
          return {
            endpoint: label,
            ok: false,
            chainId,
            expectedChainId: CHAIN.id,
            mismatched: true,
          };
        }
        endpoint.chainVerified = true;
        endpoint.chainMismatch = false;
        endpoint.downUntil = 0;
        return { endpoint: label, ok: true, chainId, expectedChainId: CHAIN.id };
      } catch (err) {
        // A transport failure is NOT a successful verification: the endpoint
        // stays ineligible and must be revalidated before any read or write.
        endpoint.chainVerified = false;
        endpoint.downUntil = Date.now() + COOLDOWN_MS;
        return {
          endpoint: label,
          ok: false,
          expectedChainId: CHAIN.id,
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }),
  );
  updateHealthGauge();
  return checks;
}

export async function verifyRpcChainIds(
  clientFor: (url: string) => ChainIdClient = publicClientFor,
  timeoutMs = 3_000,
): Promise<RpcChainIdCheck[]> {
  return verifyRpcEndpoints(endpoints, clientFor, timeoutMs);
}

/**
 * Lazily chain-verify the pool before any RPC use. This is what makes the
 * check apply to serverless request processes (where no standalone startup
 * runs) as well as to standalone servers. Transport-failed endpoints are only
 * rechecked after their cooldown; a wrong-chain endpoint can never recover.
 */
async function ensureRpcVerified(): Promise<void> {
  // A healthy endpoint must not starve recovery of another endpoint: once a
  // failed endpoint's cooldown has elapsed it is eligible for revalidation
  // even while the rest of the pool keeps serving traffic.
  const now = Date.now();
  const staleUnverified = endpoints.filter(
    (e) => !e.chainVerified && !e.chainMismatch && e.downUntil <= now,
  );
  if (staleUnverified.length > 0 && now - lastVerificationAttempt >= COOLDOWN_MS) {
    if (!verificationInFlight) {
      verificationInFlight = verifyRpcEndpoints(staleUnverified).finally(() => {
        verificationInFlight = null;
      });
    }
    await verificationInFlight;
  }
  if (endpoints.some((e) => e.chainVerified && !e.chainMismatch)) return;
  throw new Error("No RPC endpoint has passed chain-ID verification");
}

function walletClientFor(account: Account | Address, url: string): PooledWalletClient {
  const address = typeof account === "string" ? account : account.address;
  const key = `${address.toLowerCase()}|${url}`;
  let client = walletClients.get(key);
  if (!client) {
    client = createWalletClient({
      account: typeof account === "string" ? (account as Address) : account,
      chain: CHAIN,
      transport: http(url),
    });
    walletClients.set(key, client);
  }
  return client as PooledWalletClient;
}

function isTransportFailure(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  return (
    name === "TransportError" ||
    name === "HttpRequestError" ||
    name === "HTTPError" ||
    name === "TimeoutError" ||
    name === "WebSocketRequestError"
  );
}

async function withFailover<T>(run: (url: string) => Promise<T>): Promise<T> {
  let lastError: unknown;
  const total = endpoints.length;
  for (let offset = 0; offset < total; offset++) {
    const index = (cursor + offset) % total;
    const endpoint = endpoints[index];
    if (!endpoint || !endpoint.chainVerified || endpoint.chainMismatch || endpoint.downUntil > Date.now()) {
      continue;
    }
    try {
      const result = await run(endpoint.url);
      endpoint.downUntil = 0;
      cursor = index;
      updateHealthGauge();
      return result;
    } catch (err) {
      if (!isTransportFailure(err)) throw err;
      lastError = err;
      endpoint.chainVerified = false;
      endpoint.downUntil = Date.now() + COOLDOWN_MS;
      updateHealthGauge();
    }
  }
  throw lastError ?? new Error(`No RPC endpoints available (${describeEndpoints(endpoints.map((e) => e.url))})`);
}

/**
 * Endpoint list for diagnostics. Host only: RPC URLs routinely carry the
 * provider key in their path or query, and error text reaches logs and error
 * reports.
 */
export function describeEndpoints(urls: string[]): string {
  return urls
    .map((url) => {
      try {
        return new URL(url).host || "invalid-url";
      } catch {
        return "invalid-url";
      }
    })
    .join(", ");
}

const SYNC_PASSTHROUGH_METHODS = new Set([
  "watchEvent",
  "watchBlocks",
  "watchBlockNumber",
  "watchContractEvent",
]);

/**
 * QT-03: methods that submit a transaction. withFailover retries on
 * transport/timeout errors, which is safe only for reads — retrying a
 * `writeContract`/`sendTransaction` after a timeout can double-broadcast
 * (the first send may already be in the mempool). Write methods therefore
 * go to the active endpoint WITHOUT failover retry and surface the error
 * to the caller (the relayer queue then serializes the next attempt).
 */
const WRITE_METHODS = new Set([
  "writeContract",
  "sendTransaction",
  "sendRawTransaction",
  "deployContract",
]);

function pooledClient<C extends object>(clientForUrl: (url: string) => C): C {
  return new Proxy({} as C, {
    get(_target, prop: string | symbol) {
      const current = clientForUrl(endpoints[cursor % endpoints.length].url);
      const value = Reflect.get(current as object, prop, current) as unknown;
      if (typeof value !== "function") {
        return value;
      }
      // Audit H-6: viem's watch* methods return an unwatch function
      // synchronously. Wrapping them in withFailover (which returns a
      // Promise) makes callers collect Promise objects instead of functions
      // unless they remember to `await`. Bypass failover for these sync
      // subscription methods so the unwatch handle is returned directly.
      if (typeof prop === "string" && SYNC_PASSTHROUGH_METHODS.has(prop)) {
        return (...args: unknown[]) => (value as (...a: unknown[]) => unknown)(...args);
      }
      if (typeof prop === "string" && WRITE_METHODS.has(prop)) {
        return async (...args: unknown[]) => {
          await ensureRpcVerified();
          const endpoint = endpoints.find(
            (e) => e.chainVerified && !e.chainMismatch && e.downUntil <= Date.now(),
          );
          if (!endpoint) {
            throw new Error(
              `No verified RPC endpoints available (${describeEndpoints(endpoints.map((e) => e.url))})`,
            );
          }
          const client = clientForUrl(endpoint.url);
          const fn = Reflect.get(client as object, prop, client) as (...fnArgs: unknown[]) => unknown;
          try {
            return await fn(...args);
          } catch (err) {
            if (isTransportFailure(err)) {
              endpoint.chainVerified = false;
              endpoint.downUntil = Date.now() + COOLDOWN_MS;
              updateHealthGauge();
            }
            throw err;
          }
        };
      }
      return async (...args: unknown[]) => {
        await ensureRpcVerified();
        return withFailover(async (url: string) => {
          const client = clientForUrl(url);
          const fn = Reflect.get(client as object, prop, client) as (
            ...fnArgs: unknown[]
          ) => unknown;
          return fn(...args);
        });
      };
    },
    has(_target, prop: string | symbol) {
      return prop in (clientForUrl(endpoints[cursor % endpoints.length].url) as object);
    },
  }) as C;
}

export type PooledPublicClient = PublicClient<HttpTransport, Chain>;
export type PooledWalletClient = WalletClient<HttpTransport, Chain, Account>;

export function getPublicClient(): PooledPublicClient {
  return pooledClient(publicClientFor);
}

export function getWalletClient(account: Account): PooledWalletClient {
  return pooledClient((url) => walletClientFor(account, url));
}

/**
 * Webhook payloads carry decoded EVM values, including uint256 values that
 * viem represents as bigint. JSON.stringify throws on bigint, so normalize
 * them to exact base-10 strings before the payload crosses the JSON boundary.
 * Never use Number() here: values above 2^53 cannot be represented without
 * silent precision loss.
 */
export function normalizeWebhookValue(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString(10);
  if (Array.isArray(value)) return value.map((item) => normalizeWebhookValue(item));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normalizeWebhookValue(item)]),
    );
  }
  return value;
}

export function stringifyWebhookJson(value: unknown): string {
  return JSON.stringify(normalizeWebhookValue(value)) ?? "null";
}

/**
 * Domain-separated AAD builders for webhook signing secrets.
 *
 * A URL is destination data, not an ownership identity: two tenants may
 * legitimately register the same endpoint. The tenant and immutable record id
 * therefore form the cryptographic binding. JSON arrays are used so a URL
 * containing delimiter characters cannot make two distinct identities collide.
 *
 * The legacy builders reproduce the pre-identity AAD values solely for the
 * explicit migration decrypt path in secret-box.ts.
 */

export interface WebhookSubscriptionSecretIdentity {
  address: string;
  subscriptionId: string;
  url: string;
}

export interface WebhookOutboxSecretIdentity {
  orgDid: string;
  deliveryId: string;
  url: string;
}

const SUBSCRIPTION_DOMAIN = "qtrust:webhook-subscription:v1";
const OUTBOX_DOMAIN = "qtrust:webhook-outbox:v1";

export function webhookSubscriptionSecretAad(
  identity: WebhookSubscriptionSecretIdentity,
): string {
  return JSON.stringify([
    SUBSCRIPTION_DOMAIN,
    identity.address.toLowerCase(),
    identity.subscriptionId,
    identity.url,
  ]);
}

export function legacyWebhookSubscriptionSecretAad(address: string, url: string): string {
  return `${address.toLowerCase()}|${url}`;
}

export function webhookOutboxSecretAad(identity: WebhookOutboxSecretIdentity): string {
  return JSON.stringify([
    OUTBOX_DOMAIN,
    identity.orgDid.toLowerCase(),
    identity.deliveryId,
    identity.url,
  ]);
}

export function legacyWebhookOutboxSecretAad(url: string): string {
  return `webhook-outbox:${url}`;
}

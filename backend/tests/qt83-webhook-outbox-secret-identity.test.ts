import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildDeliveryBody,
  enqueueWebhook,
  migrateLegacyOutboxSecrets,
  processOutboxOnce,
  type OutboxDb,
} from "../src/services/webhook.js";
import {
  decryptIdentityBoundSecret,
  decryptLegacySecret,
  encryptSecret,
} from "../src/services/secret-box.js";
import {
  legacyWebhookOutboxSecretAad,
  webhookOutboxSecretAad,
} from "../src/services/webhook-secret-identity.js";

const ORG_A = `0x${"a".repeat(40)}`;
const ORG_B = `0x${"b".repeat(40)}`;
const URL = "https://hooks.example/shared-outbox";
const SECRET_A = "a".repeat(32);
const SECRET_B = "b".repeat(32);
const ENC_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

interface OutboxRow {
  id: string;
  url: string;
  secret_enc: string;
  body: string;
  attempts: number;
  status: string;
  last_error?: string | null;
}

class FakeOutboxDb implements OutboxDb {
  rows = new Map<string, OutboxRow>();

  async query(
    sql: string,
    params: unknown[] = [],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }> {
    if (sql.includes("CREATE TABLE")) return { rows: [] };
    if (sql.includes("INSERT INTO webhook_outbox")) {
      const [id, url, secretEnc, body] = params as [string, string, string, string];
      if (this.rows.has(id)) return { rows: [], rowCount: 0 };
      this.rows.set(id, {
        id,
        url,
        secret_enc: secretEnc,
        body,
        attempts: 0,
        status: "pending",
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("SELECT") && sql.includes("FROM webhook_outbox")) {
      return {
        rows: Array.from(this.rows.values())
          .filter((row) => row.status === "pending")
          .map((row) => ({ ...row })),
      };
    }
    if (sql.includes("DELETE FROM webhook_outbox")) {
      const id = String(params[0]);
      return { rows: [], rowCount: this.rows.delete(id) ? 1 : 0 };
    }
    if (sql.includes("SET secret_enc = $2")) {
      const [id, next, stored] = params as [string, string, string];
      const row = this.rows.get(id);
      if (row && row.secret_enc === stored) {
        row.secret_enc = next;
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("SET status = 'dead'")) {
      const [id, lastError] = params as [string, string | undefined];
      const row = this.rows.get(String(id));
      if (row) {
        row.status = "dead";
        row.attempts += 1;
        row.last_error = lastError ?? "delivery failed";
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    if (sql.includes("attempts = attempts + 1")) {
      const [id, , lastError] = params as [string, unknown, string | undefined];
      const row = this.rows.get(String(id));
      if (row) {
        row.attempts += 1;
        row.last_error = lastError ?? "delivery failed";
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    return { rows: [] };
  }
}

describe("QT-83 outbox secret tenant and delivery identity", () => {
  beforeEach(() => {
    process.env.QTRUST_WEBHOOK_ENC_KEY = ENC_KEY;
    delete process.env.QTRUST_WEBHOOK_LEGACY_OUTBOX_DECRYPT;
  });

  afterEach(() => {
    delete process.env.QTRUST_WEBHOOK_ENC_KEY;
    delete process.env.QTRUST_WEBHOOK_LEGACY_OUTBOX_DECRYPT;
  });

  it("binds outbox ciphertext to tenant and delivery id, so same-URL tenants cannot substitute", async () => {
    const db = new FakeOutboxDb();
    const bodyA = buildDeliveryBody({
      type: "assets",
      orgDid: ORG_A,
      payload: { eventId: "evt-a" },
    });
    const bodyB = buildDeliveryBody({
      type: "assets",
      orgDid: ORG_B,
      payload: { eventId: "evt-b" },
    });
    expect(await enqueueWebhook(URL, bodyA, SECRET_A, db)).toBe(true);
    expect(await enqueueWebhook(URL, bodyB, SECRET_B, db)).toBe(true);

    const rowA = db.rows.get("evt-a")!;
    const rowB = db.rows.get("evt-b")!;
    expect(rowA.secret_enc.startsWith("enc.v3.")).toBe(true);
    expect(rowB.secret_enc.startsWith("enc.v3.")).toBe(true);
    const aadA = webhookOutboxSecretAad({
      orgDid: ORG_A,
      deliveryId: "evt-a",
      url: URL,
    });
    const aadB = webhookOutboxSecretAad({
      orgDid: ORG_B,
      deliveryId: "evt-b",
      url: URL,
    });
    expect(decryptIdentityBoundSecret(rowA.secret_enc, aadA)).toBe(SECRET_A);
    expect(decryptIdentityBoundSecret(rowB.secret_enc, aadB)).toBe(SECRET_B);
    expect(() => decryptIdentityBoundSecret(rowA.secret_enc, aadB)).toThrow();
    expect(() => decryptLegacySecret(rowA.secret_enc, legacyWebhookOutboxSecretAad(URL))).toThrow(
      /identity-bound/,
    );

    // Swap the encrypted signing secrets while leaving each row's tenant,
    // delivery id, URL and body untouched. The rows must not be delivered
    // unsigned; they are retained with the decryption failure recorded.
    const secretA = rowA.secret_enc;
    rowA.secret_enc = rowB.secret_enc;
    rowB.secret_enc = secretA;
    const delivered: Array<string | undefined> = [];
    expect(
      await processOutboxOnce(db, async (_url, _body, secret) => {
        delivered.push(secret);
        return true;
      }),
    ).toBe(0);
    expect(delivered).toHaveLength(0);
    expect(rowA.status).toBe("pending");
    expect(rowB.status).toBe("pending");
    expect(rowA.attempts).toBe(1);
    expect(rowB.attempts).toBe(1);
    expect(rowA.last_error).toMatch(/decrypt|authenticate/i);
    expect(rowB.last_error).toMatch(/decrypt|authenticate/i);
  });

  it("rejects ciphertext moved between two outbox deliveries for the same tenant and URL", async () => {
    const db = new FakeOutboxDb();
    const bodyA = buildDeliveryBody({
      type: "assets",
      orgDid: ORG_A,
      payload: { eventId: "evt-one" },
    });
    const bodyB = buildDeliveryBody({
      type: "assets",
      orgDid: ORG_A,
      payload: { eventId: "evt-two" },
    });
    await enqueueWebhook(URL, bodyA, SECRET_A, db);
    await enqueueWebhook(URL, bodyB, SECRET_B, db);
    const rowA = db.rows.get("evt-one")!;
    const rowB = db.rows.get("evt-two")!;
    const secretA = rowA.secret_enc;
    rowA.secret_enc = rowB.secret_enc;
    rowB.secret_enc = secretA;

    const delivered: Array<string | undefined> = [];
    expect(
      await processOutboxOnce(db, async (_url, _body, secret) => {
        delivered.push(secret);
        return true;
      }),
    ).toBe(0);
    expect(delivered).toHaveLength(0);
    expect(rowA.status).toBe("pending");
    expect(rowB.status).toBe("pending");
    expect(rowA.attempts).toBe(1);
    expect(rowB.attempts).toBe(1);
  });

  it("delivers newly enqueued secrets with their own identity binding", async () => {
    const db = new FakeOutboxDb();
    const body = buildDeliveryBody({
      type: "assets",
      orgDid: ORG_A,
      payload: { eventId: "evt-ok" },
    });
    await enqueueWebhook(URL, body, SECRET_A, db);
    const delivered: Array<string | undefined> = [];
    expect(
      await processOutboxOnce(db, async (_url, _body, secret) => {
        delivered.push(secret);
        return true;
      }),
    ).toBe(1);
    expect(delivered).toEqual([SECRET_A]);
  });

  it("fails closed for legacy v1/v2 ciphertext substituted into newly enqueued rows", async () => {
    const db = new FakeOutboxDb();
    for (const [id, legacyEnc] of [
      ["sub-v1", encryptSecret(SECRET_A)],
      ["sub-v2", encryptSecret(SECRET_A, undefined, legacyWebhookOutboxSecretAad(URL))],
    ] as const) {
      const body = buildDeliveryBody({
        type: "assets",
        orgDid: ORG_A,
        payload: { eventId: id },
      });
      expect(await enqueueWebhook(URL, body, SECRET_B, db)).toBe(true);
      // Simulate a database writer relocating legacy ciphertext into this row.
      db.rows.get(id)!.secret_enc = legacyEnc;
    }

    const delivered: Array<string | undefined> = [];
    expect(
      await processOutboxOnce(db, async (_url, _body, secret) => {
        delivered.push(secret);
        return true;
      }),
    ).toBe(0);
    expect(delivered).toHaveLength(0);
    for (const id of ["sub-v1", "sub-v2"]) {
      const row = db.rows.get(id)!;
      expect(row.status).toBe("pending");
      expect(row.attempts).toBe(1);
      expect(row.last_error).toMatch(/legacy|decrypt/i);
    }
  });

  it("keeps legacy v1 and pre-identity outbox v2 ciphertext decryptable only in the migration window", async () => {
    process.env.QTRUST_WEBHOOK_LEGACY_OUTBOX_DECRYPT = "1";
    const db = new FakeOutboxDb();
    const rows: Array<{ id: string; secretEnc: string }> = [
      { id: "legacy-v1", secretEnc: encryptSecret(SECRET_A) },
      {
        id: "legacy-v2",
        secretEnc: encryptSecret(SECRET_A, undefined, legacyWebhookOutboxSecretAad(URL)),
      },
    ];
    for (const { id, secretEnc } of rows) {
      db.rows.set(id, {
        id,
        url: URL,
        secret_enc: secretEnc,
        body: buildDeliveryBody({
          type: "assets",
          orgDid: ORG_A,
          payload: { eventId: id },
        }),
        attempts: 0,
        status: "pending",
      });
    }
    const delivered: Array<string | undefined> = [];
    expect(
      await processOutboxOnce(db, async (_url, _body, secret) => {
        delivered.push(secret);
        return true;
      }),
    ).toBe(2);
    expect(delivered).toEqual([SECRET_A, SECRET_A]);
  });

  it("dead-letters a row whose stored secret cannot be decrypted", async () => {
    const db = new FakeOutboxDb();
    db.rows.set("bad-key", {
      id: "bad-key",
      url: URL,
      secret_enc: encryptSecret(SECRET_A),
      body: buildDeliveryBody({
        type: "assets",
        orgDid: ORG_A,
        payload: { eventId: "bad-key" },
      }),
      attempts: 7,
      status: "pending",
    });
    const delivered: Array<string | undefined> = [];
    expect(
      await processOutboxOnce(db, async (_url, _body, secret) => {
        delivered.push(secret);
        return true;
      }),
    ).toBe(0);
    expect(delivered).toHaveLength(0);
    const row = db.rows.get("bad-key")!;
    expect(row.status).toBe("dead");
    expect(row.attempts).toBe(8);
    expect(row.last_error).toMatch(/legacy|decrypt/i);
  });

  it("explicitly re-encrypts legacy outbox rows and leaves undecryptable rows untouched", async () => {
    const db = new FakeOutboxDb();
    const legacyV1 = encryptSecret(SECRET_A);
    const legacyV2 = encryptSecret(SECRET_B, undefined, legacyWebhookOutboxSecretAad(URL));
    process.env.QTRUST_WEBHOOK_ENC_KEY =
      "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
    const wrongKey = encryptSecret(SECRET_A);
    process.env.QTRUST_WEBHOOK_ENC_KEY = ENC_KEY;
    for (const [id, secretEnc] of [
      ["v1", legacyV1],
      ["v2", legacyV2],
      ["bad", wrongKey],
    ] as const) {
      db.rows.set(id, {
        id,
        url: URL,
        secret_enc: secretEnc,
        body: buildDeliveryBody({
          type: "assets",
          orgDid: ORG_A,
          payload: { eventId: id },
        }),
        attempts: 0,
        status: "pending",
      });
    }
    expect(await migrateLegacyOutboxSecrets(db)).toEqual({ migrated: 2, skipped: 1 });
    expect(db.rows.get("bad")?.secret_enc).toBe(wrongKey);
    for (const [id, plaintext] of [
      ["v1", SECRET_A],
      ["v2", SECRET_B],
    ] as const) {
      const row = db.rows.get(id)!;
      expect(row.secret_enc.startsWith("enc.v3.")).toBe(true);
      expect(
        decryptIdentityBoundSecret(
          row.secret_enc,
          webhookOutboxSecretAad({ orgDid: ORG_A, deliveryId: id, url: URL }),
        ),
      ).toBe(plaintext);
    }
  });

  it("does not count a plaintext fallback row as migrated without an encryption key", async () => {
    const db = new FakeOutboxDb();
    const plaintext = "legacy-plaintext-outbox-secret";
    db.rows.set("plain", {
      id: "plain",
      url: URL,
      secret_enc: plaintext,
      body: buildDeliveryBody({
        type: "assets",
        orgDid: ORG_A,
        payload: { eventId: "plain" },
      }),
      attempts: 0,
      status: "pending",
    });
    delete process.env.QTRUST_WEBHOOK_ENC_KEY;
    expect(await migrateLegacyOutboxSecrets(db)).toEqual({ migrated: 0, skipped: 1 });
    expect(db.rows.get("plain")?.secret_enc).toBe(plaintext);

    process.env.QTRUST_WEBHOOK_ENC_KEY = ENC_KEY;
    expect(await migrateLegacyOutboxSecrets(db)).toEqual({ migrated: 1, skipped: 0 });
    const row = db.rows.get("plain")!;
    expect(row.secret_enc.startsWith("enc.v3.")).toBe(true);
    expect(
      decryptIdentityBoundSecret(
        row.secret_enc,
        webhookOutboxSecretAad({ orgDid: ORG_A, deliveryId: "plain", url: URL }),
      ),
    ).toBe(plaintext);
  });
});

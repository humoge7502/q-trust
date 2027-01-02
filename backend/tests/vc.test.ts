import { describe, it, expect, vi, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import * as https from "node:https";
import { ed25519 } from "@noble/curves/ed25519";

vi.mock("node:https", () => ({ request: vi.fn() }));
vi.mock("../src/services/webhook.js", async () => {
  const actual = await vi.importActual<typeof import("../src/services/webhook.js")>("../src/services/webhook.js");
  return {
    ...actual,
    resolvePublicAddress: vi.fn(async () => ({ address: "93.184.216.34", family: 4 })),
  };
});

import {
  issueCredential,
  verifyCredential,
  signCredential,
  canonicalJson,
  publicKeyToDidKey,
  didKeyToPublicKey,
  QTRUST_PROOF_TYPE,
  LEGACY_PROOF_TYPE,
  VC_CONTEXT_V1,
  VC_CONTEXT_V2,
} from "../src/services/vc.js";
import { resolvePublicAddress } from "../src/services/webhook.js";

afterEach(() => {
  delete process.env.QTRUST_DID_ALLOWED_HOSTS;
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("vc canonicalization (Python-SDK compatible)", () => {
  it("sorts keys recursively with compact separators", () => {
    const out = canonicalJson({ b: 2, a: { d: 4, c: 3 } });
    expect(out).toBe('{"a":{"c":3,"d":4},"b":2}');
  });

  it("omits undefined fields (exclude_none semantics)", () => {
    const out = canonicalJson({ a: 1, b: undefined, c: null });
    expect(out).toBe('{"a":1,"c":null}');
  });
});

describe("did:key helpers", () => {
  it("round-trips an Ed25519 public key", () => {
    const priv = ed25519.utils.randomPrivateKey();
    const pub = ed25519.getPublicKey(priv);
    const did = publicKeyToDidKey(pub);
    expect(did.startsWith("did:key:z")).toBe(true);
    const back = didKeyToPublicKey(did);
    expect(back).not.toBeNull();
    expect(Buffer.from(back!).toString("hex")).toBe(Buffer.from(pub).toString("hex"));
  });

  it("rejects malformed did:key values", () => {
    expect(didKeyToPublicKey("did:web:example.com")).toBeNull();
    expect(didKeyToPublicKey("did:key:zzz")).toBeNull();
  });
});

describe("issueCredential", () => {
  it("uses one stable issuer identity for credentials issued in one process", () => {
    const first = issueCredential({ subject_did: "did:ethr:0x1" });
    const second = issueCredential({ subject_did: "did:ethr:0x2" });
    expect(second.issuer).toBe(first.issuer);
  });

  it("produces a signed credential with a QTrustEd25519Signature proof and VC v1 context", () => {
    const vc = issueCredential({
      subject_did: "did:ethr:0x1234",
      schema_id: "https://schemas.example/pqc-readiness.json",
      claims: { pqc_readiness_level: "Level 2" },
      expiration_date: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(vc.type).toContain("VerifiableCredential");
    expect(vc.credentialSubject.id).toBe("did:ethr:0x1234");
    expect(vc.credentialSubject.pqc_readiness_level).toBe("Level 2");
    expect(vc.issuer.startsWith("did:key:z")).toBe(true);
    expect(vc["@context"]).toEqual([VC_CONTEXT_V1]);
    expect(vc.proof?.type).toBe(QTRUST_PROOF_TYPE);
    expect(vc.proof?.proofPurpose).toBe("assertionMethod");
    expect((vc.proof?.proofValue as string).length).toBe(128); // 64 bytes hex
  });

  it("does not let claims overwrite the protected credentialSubject.id", () => {
    const vc = issueCredential({
      subject_did: "did:ethr:0xexpected",
      claims: { id: "did:ethr:0xattacker", custom: "kept" },
    });
    expect(vc.credentialSubject.id).toBe("did:ethr:0xexpected");
    expect(vc.credentialSubject.custom).toBe("kept");
  });
});

describe("verifyCredential — fail-closed", () => {
  it("verifies a genuinely issued credential", async () => {
    const vc = issueCredential({
      subject_did: "did:ethr:0xabc",
      claims: { pqc_ready: true },
    });
    const result = await verifyCredential(vc);
    expect(result.valid).toBe(true);
    expect(result.checked.signature).toBe(true);
    expect(result.issuer_did).toBe(vc.issuer);
    expect(result.subject_did).toBe("did:ethr:0xabc");
  });

  it("rejects a credential with a tampered claim", async () => {
    const vc = issueCredential({ subject_did: "did:ethr:0xabc", claims: { pqc_ready: true } });
    (vc.credentialSubject as Record<string, unknown>).pqc_ready = false;
    const result = await verifyCredential(vc);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("invalid_signature");
  });

  it("rejects a credential whose proof was forged under a different key", async () => {
    const vc = issueCredential({ subject_did: "did:ethr:0xabc" });
    // Attacker holds a DIFFERENT key but claims the victim's issuer DID.
    const attackerPriv = ed25519.utils.randomPrivateKey();
    const attackerPub = ed25519.getPublicKey(attackerPriv);
    const forged = signCredential(vc, attackerPriv, attackerPub);
    // signCredential rebinds the DID to the attacker key, so restore the
    // victim's issuer DID to simulate a forged proof under the victim's identity.
    forged.issuer = vc.issuer;
    const result = await verifyCredential(forged);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("invalid_signature");
  });

  it("rejects an unsigned credential", async () => {
    const vc = issueCredential({ subject_did: "did:ethr:0xabc" });
    delete vc.proof;
    const result = await verifyCredential(vc);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("unsigned_credential");
  });

  it("rejects an expired credential even with a valid signature", async () => {
    const vc = issueCredential({
      subject_did: "did:ethr:0xabc",
      expiration_date: new Date(Date.now() - 86_400_000).toISOString(),
    });
    const result = await verifyCredential(vc);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("expired");
    expect(result.expired).toBe(true);
  });

  it("rejects a credential missing required fields", async () => {
    const result = await verifyCredential({ foo: "bar" });
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("missing_required_fields");
  });

  it("accepts legacy Ed25519Signature2020 proofs only with the VC v2 context", async () => {
    const priv = ed25519.utils.randomPrivateKey();
    const pub = ed25519.getPublicKey(priv);
    const issuer = publicKeyToDidKey(pub);
    const make = (context: string) =>
      signCredential(
        {
          "@context": [context],
          id: "urn:uuid:legacy-proof",
          type: ["VerifiableCredential"],
          issuer,
          issuanceDate: new Date().toISOString(),
          credentialSubject: { id: "did:ethr:0x1" },
        },
        priv,
        pub,
      );

    const legacy = make(VC_CONTEXT_V2);
    legacy.proof!.type = LEGACY_PROOF_TYPE;
    expect((await verifyCredential(legacy)).valid).toBe(true);

    const wrongContext = make(VC_CONTEXT_V1);
    wrongContext.proof!.type = LEGACY_PROOF_TYPE;
    const rejected = await verifyCredential(wrongContext);
    expect(rejected.valid).toBe(false);
    expect(rejected.reason).toBe("unsupported_proof_type");
  });

  it("rejects unsupported proof types, wrong proof purposes and unknown contexts", async () => {
    const wrongType = issueCredential({ subject_did: "did:ethr:0x1" });
    wrongType.proof!.type = "Ed25519Signature2018";
    expect(await verifyCredential(wrongType)).toMatchObject({
      valid: false,
      reason: "unsupported_proof_type",
    });

    const wrongPurpose = issueCredential({ subject_did: "did:ethr:0x1" });
    wrongPurpose.proof!.proofPurpose = "authentication";
    expect(await verifyCredential(wrongPurpose)).toMatchObject({
      valid: false,
      reason: "invalid_proof_purpose",
    });

    const wrongContext = issueCredential({ subject_did: "did:ethr:0x1" });
    wrongContext["@context"] = ["https://contexts.invalid/unknown"];
    expect(await verifyCredential(wrongContext)).toMatchObject({
      valid: false,
      reason: "invalid_context",
    });
  });

  it("rejects over-deep credential input before canonicalization", async () => {
    let nested: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 40; i += 1) nested = { child: nested };
    const result = await verifyCredential({
      issuer: "did:ethr:0xabc",
      credentialSubject: { id: "did:ethr:0xabc", nested },
    });
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("input_too_deep");
  });

  it("rejects when the issuer DID cannot resolve", async () => {
    const vc = issueCredential({ subject_did: "did:ethr:0xabc" });
    (vc as Record<string, unknown>).issuer = "did:unsupported:xyz";
    const result = await verifyCredential(vc);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("did_resolution_failed");
  });

  it("resolves did:web issuers via pinned HTTPS without following redirects", async () => {
    // Deterministic key for the mock did:web document.
    const priv = ed25519.utils.randomPrivateKey();
    const pub = ed25519.getPublicKey(priv);
    const vc = signCredential(
      {
        "@context": ["https://www.w3.org/ns/credentials/v2"],
        id: "urn:uuid:mock",
        type: ["VerifiableCredential"],
        issuer: "did:web:qtrust.example",
        issuanceDate: new Date().toISOString(),
        credentialSubject: { id: "did:ethr:0x1" },
      },
      priv,
      pub,
    );
    vc.proof!.verificationMethod = "did:web:qtrust.example#key-1";
    const doc = {
      "@context": "https://www.w3.org/ns/did/v1",
      id: "did:web:qtrust.example",
      verificationMethod: [
        {
          id: "did:web:qtrust.example#key-1",
          type: "Ed25519VerificationKey2020",
          controller: "did:web:qtrust.example",
          publicKeyMultibase: (() => {
            const payload = new Uint8Array(2 + pub.length);
            payload[0] = 0xed;
            payload[1] = 0x01;
            payload.set(pub, 2);
            return `z${Buffer.from(payload).toString("base64url")}`;
          })(),
        },
      ],
    };
    // The base58btc encoding is NOT base64url — build it properly for the mock.
    const { base58 } = await import("@scure/base");
    const payload = new Uint8Array(2 + pub.length);
    payload[0] = 0xed;
    payload[1] = 0x01;
    payload.set(pub, 2);
    doc.verificationMethod[0].publicKeyMultibase = `z${base58.encode(payload)}`;

    interface MockResponse extends EventEmitter {
      statusCode: number;
      headers: Record<string, string>;
      resume: () => void;
      destroy: () => void;
    }
    interface MockRequest extends EventEmitter {
      end: () => void;
      destroy: (error?: Error) => MockRequest;
    }

    const response = new EventEmitter() as MockResponse;
    response.statusCode = 200;
    response.headers = {};
    response.resume = vi.fn();
    response.destroy = vi.fn();

    let requestCallback: (response: MockResponse) => void = () => {
      throw new Error("mock request callback was not installed");
    };
    const request = new EventEmitter() as MockRequest;
    request.end = vi.fn(() => {
      requestCallback(response);
      response.emit("data", Buffer.from(JSON.stringify(doc)));
      response.emit("end");
    });
    request.destroy = vi.fn((error?: Error) => {
      if (error) request.emit("error", error);
      return request;
    });

    vi.mocked(https.request).mockImplementation(((_options: unknown, callback: (response: MockResponse) => void) => {
      requestCallback = callback;
      return request;
    }) as never);

    const result = await verifyCredential(vc);
    expect(result.valid).toBe(true);
    expect(result.checked.signature).toBe(true);
    const rawOptions: unknown = vi.mocked(https.request).mock.calls[0][0];
    if (typeof rawOptions !== "object" || rawOptions === null || rawOptions instanceof URL) {
      throw new Error("expected https.request to receive connection options");
    }
    const options = rawOptions as https.RequestOptions;
    expect(options.hostname).toBe("93.184.216.34");
    expect(options.servername).toBe("qtrust.example");
    const headers = options.headers;
    if (!headers || Array.isArray(headers) || !("host" in headers)) {
      throw new Error("expected https.request to receive a host header");
    }
    expect(headers.host).toBe("qtrust.example");
  });

  it("rejects did:web issuers when DNS resolves to a private address", async () => {
    vi.mocked(resolvePublicAddress).mockRejectedValueOnce(new Error("blocked private address"));
    const vc = issueCredential({ subject_did: "did:ethr:0xabc" });
    (vc as Record<string, unknown>).issuer = "did:web:attacker.example";
    const result = await verifyCredential(vc);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("did_resolution_failed");
    expect(https.request).not.toHaveBeenCalled();
  });

  it("rejects did:web issuers on malformed or literal private hosts", async () => {
    const vc = issueCredential({ subject_did: "did:ethr:0xabc" });
    process.env.QTRUST_DID_ALLOWED_HOSTS = "example.com@127.0.0.1";
    for (const issuer of [
      "did:web:localhost",
      "did:web:127.0.0.1",
      "did:web:example.com@127.0.0.1",
      "did:web:example.com:..:keys",
      "did:web:example.com:keys/secret",
    ]) {
      (vc as Record<string, unknown>).issuer = issuer;
      const result = await verifyCredential(vc);
      expect(result.valid).toBe(false);
      expect(result.reason).toBe("did_resolution_failed");
    }
  });
});

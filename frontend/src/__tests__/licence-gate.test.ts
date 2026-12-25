import { describe, expect, it } from "vitest";

import {
  classifyLicence,
  isRecognisedAtom,
  spdxAtoms,
} from "../../scripts/licence-gate.mjs";

/**
 * The production tree currently contains no denied licence, so a broken
 * classifier is indistinguishable from a working one at the CLI level: both
 * print "OK" and exit 0. These tests are the only thing that proves the gate
 * would actually fire.
 */

describe("spdxAtoms", () => {
  it("splits a composite expression into its atoms", () => {
    expect(spdxAtoms("(Apache-2.0 AND MIT)")).toEqual(["Apache-2.0", "MIT"]);
  });

  it("ignores parentheses and WITH clauses", () => {
    expect(spdxAtoms("GPL-2.0 WITH Classpath-exception-2.0")).toEqual([
      "GPL-2.0",
      "Classpath-exception-2.0",
    ]);
  });

  it("returns a single atom for a plain identifier", () => {
    expect(spdxAtoms("MIT")).toEqual(["MIT"]);
  });
});

describe("isRecognisedAtom", () => {
  it.each(["MIT", "Apache-2.0", "ISC", "BSD-3-Clause", "MPL-2.0", "Zlib"])(
    "recognises %s",
    (atom) => {
      expect(isRecognisedAtom(atom)).toBe(true);
    },
  );

  it.each(["AGPL-3.0-or-later", "GPL-2.0", "SSPL-1.0", "WTFPL-plus", "Proprietary"])(
    "does not recognise %s",
    (atom) => {
      expect(isRecognisedAtom(atom)).toBe(false);
    },
  );
});

describe("classifyLicence - denials", () => {
  it("denies AGPL, the reason this gate exists", () => {
    expect(classifyLicence("AGPL-3.0-or-later")).toEqual({
      verdict: "DENIED",
      rule: "AGPL",
    });
  });

  it("denies AGPL hidden inside a composite expression", () => {
    expect(classifyLicence("(MIT AND AGPL-3.0)").verdict).toBe("DENIED");
  });

  it("denies GPL-2.0 and GPL-3.0", () => {
    expect(classifyLicence("GPL-2.0").rule).toBe("GPL");
    expect(classifyLicence("GPL-3.0-or-later").rule).toBe("GPL");
  });

  it("denies SSPL and BUSL", () => {
    expect(classifyLicence("SSPL-1.0").rule).toBe("SSPL");
    expect(classifyLicence("BUSL-1.1").rule).toBe("BUSL");
  });

  it("denies CC-BY-NC", () => {
    expect(classifyLicence("CC-BY-NC-4.0").rule).toBe("CC-BY-NC");
  });
});

describe("classifyLicence - fail closed on missing metadata", () => {
  it("treats a null licence field as a violation", () => {
    expect(classifyLicence(null).verdict).toBe("NO-LICENCE");
  });

  it("treats an empty string as a violation", () => {
    expect(classifyLicence("   ").verdict).toBe("NO-LICENCE");
  });

  it("treats undefined as a violation", () => {
    expect(classifyLicence(undefined).verdict).toBe("NO-LICENCE");
  });
});

describe("classifyLicence - permissive and reviewed exceptions", () => {
  it("passes MIT", () => {
    expect(classifyLicence("MIT").verdict).toBe("PERMISSIVE");
  });

  it("passes a composite of permissive atoms", () => {
    expect(classifyLicence("(Apache-2.0 AND MIT)").verdict).toBe("PERMISSIVE");
    expect(classifyLicence("BSD-2-Clause OR MIT").verdict).toBe("PERMISSIVE");
  });

  it("passes MPL-2.0 as file-scoped copyleft", () => {
    expect(classifyLicence("MPL-2.0").verdict).toBe("PERMISSIVE");
  });

  it("passes LGPL as weak copyleft", () => {
    expect(classifyLicence("LGPL-3.0-or-later").verdict).toBe("PERMISSIVE");
    expect(classifyLicence("Apache-2.0 AND LGPL-3.0-or-later").verdict).toBe(
      "PERMISSIVE",
    );
  });

  it("flags gsap's URL licence as unreviewed rather than passing it", () => {
    expect(
      classifyLicence("Standard 'no charge' license: https://gsap.com/standard-license.")
        .verdict,
    ).toBe("UNREVIEWED");
  });
});

describe("classifyLicence - composite with one bad atom", () => {
  it("does not pass a disjunction that includes an unreviewed option", () => {
    // Every atom must be clear: a disjunction containing one unresolved
    // option still exposes us if we exercise that option.
    expect(classifyLicence("MIT OR SomeProprietaryThing").verdict).toBe(
      "UNREVIEWED",
    );
  });
});

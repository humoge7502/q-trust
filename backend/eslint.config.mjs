// ESLint flat config for qtrust-backend (QT-37 / QT-93).
//
// Type-aware rules catch bug classes tsc's `strict` does not (floating
// promises, unsafe any propagation). They run over src/ using the production
// tsconfig. Legacy categories are warnings so the debt stays visible without
// blocking every unrelated change; `npm run lint` ratchets the warning totals
// against eslint-warnings-baseline.json. Warnings are tracked debt, not proof
// of type safety. Rules not listed remain errors.
import js from "@eslint/js";
import tseslint from "typescript-eslint";

const tsconfigRootDir = import.meta.dirname;

const typeCheckedSrc = tseslint.configs.recommendedTypeChecked.map((config) => ({
  ...config,
  files: ["src/**/*.ts"],
}));

const recommendedTests = tseslint.configs.recommended.map((config) => ({
  ...config,
  files: ["tests/**/*.ts"],
}));

export default tseslint.config(
  {
    ignores: ["dist/**", "node_modules/**", "coverage/**", ".coverage*", "scripts/**"],
  },
  js.configs.recommended,
  ...recommendedTests,
  ...typeCheckedSrc,
  {
    files: ["src/**/*.ts"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: {
        project: "./tsconfig.json",
        tsconfigRootDir,
      },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      // Existing legacy debt, surfaced as warnings rather than disabled. The
      // warning baseline ratchet prevents growth; it does not make the code
      // type-safe.
      "@typescript-eslint/no-unnecessary-type-assertion": "warn",
      "@typescript-eslint/no-unsafe-member-access": "warn",
      "@typescript-eslint/require-await": "warn",
      "@typescript-eslint/no-base-to-string": "warn",
      "@typescript-eslint/no-unsafe-assignment": "warn",
      "@typescript-eslint/no-redundant-type-constituents": "warn",
      "@typescript-eslint/no-unsafe-argument": "warn",
      "@typescript-eslint/no-unsafe-return": "warn",
      "@typescript-eslint/no-unsafe-call": "warn",
      "@typescript-eslint/no-floating-promises": "warn",
      "@typescript-eslint/no-misused-promises": "warn",
      "@typescript-eslint/only-throw-error": "warn",
      "@typescript-eslint/restrict-template-expressions": "warn",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" },
      ],
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-control-regex": "off",
    },
  },
  {
    files: ["tests/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-require-imports": "off",
    },
  },
);

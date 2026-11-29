import { defineConfig } from "vite-plus";

const RELATIVE_PREFIXES = [
  ".",
  "..",
  "../..",
  "../../..",
  "../../../..",
  "./..",
  "./../..",
  "./../../..",
  "./../../../..",
] as const;

const ENTRY_STEMS = ["index", "codec", "formats"] as const;
const SELF_PACKAGE_PATTERNS = ["modvia", "modvia/**", "@modvia/**"] as const;

function forbidLayers(names: readonly string[], extraPatterns: readonly string[] = []): string[] {
  const patterns: string[] = [...SELF_PACKAGE_PATTERNS, ...extraPatterns];
  for (const prefix of RELATIVE_PREFIXES) {
    if (prefix !== ".") {
      for (const stem of ENTRY_STEMS) {
        patterns.push(`${prefix}/${stem}`, `${prefix}/${stem}.ts`, `${prefix}/${stem}.js`);
      }
    }
    for (const name of names) {
      patterns.push(`${prefix}/${name}`, `${prefix}/${name}/**`);
    }
  }
  return patterns;
}

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {},
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
    overrides: [
      {
        files: ["packages/modvia/src/shared/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: forbidLayers(["scalars", "codec", "primitives", "formats", "model"]),
            },
          ],
        },
      },
      {
        files: ["packages/modvia/src/scalars/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: forbidLayers(["codec", "primitives", "formats", "model"]),
            },
          ],
        },
      },
      {
        files: ["packages/modvia/src/codec/core/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: forbidLayers(
                ["primitives", "formats", "model"],
                [
                  "../operators",
                  "../operators/**",
                  "./../operators",
                  "./../operators/**",
                  "../../codec/operators",
                  "../../codec/operators/**",
                  "./../../codec/operators",
                  "./../../codec/operators/**",
                ],
              ),
            },
          ],
        },
      },
      {
        files: ["packages/modvia/src/codec/operators/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: forbidLayers(["primitives", "formats", "model"]),
            },
          ],
        },
      },
      {
        files: ["packages/modvia/src/codec.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                ...SELF_PACKAGE_PATTERNS,
                "./index",
                "./index.ts",
                "./index.js",
                "./formats",
                "./formats.ts",
                "./formats.js",
                "./shared",
                "./shared/**",
                "./scalars",
                "./scalars/**",
                "./codec/operators",
                "./codec/operators/**",
                "./primitives",
                "./primitives/**",
                "./formats/**",
                "./model",
                "./model/**",
              ],
            },
          ],
        },
      },
      {
        files: ["packages/modvia/src/formats.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                ...SELF_PACKAGE_PATTERNS,
                "./index",
                "./index.ts",
                "./index.js",
                "./codec",
                "./codec.ts",
                "./codec.js",
                "./shared",
                "./shared/**",
                "./scalars",
                "./scalars/**",
                "./codec/operators",
                "./codec/operators/**",
                "./primitives",
                "./primitives/**",
                "./model",
                "./model/**",
              ],
            },
          ],
        },
      },
      {
        files: ["packages/modvia/src/index.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                ...SELF_PACKAGE_PATTERNS,
                "./codec",
                "./codec.ts",
                "./codec.js",
                "./formats",
                "./formats.ts",
                "./formats.js",
                "./formats/**",
                "./shared",
                "./shared/**",
                "./scalars",
                "./scalars/**",
              ],
            },
          ],
        },
      },
      {
        files: ["packages/modvia/src/primitives/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: forbidLayers(["formats", "model"]),
            },
          ],
        },
      },
      {
        files: ["packages/modvia/src/formats/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: forbidLayers(["primitives", "model"]),
            },
          ],
        },
      },
      {
        files: ["packages/modvia/src/model/core/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: forbidLayers(
                ["scalars", "primitives", "formats"],
                [
                  "../operators",
                  "../operators/**",
                  "./../operators",
                  "./../operators/**",
                  "../../model/operators",
                  "../../model/operators/**",
                  "../namespace",
                  "../namespace.ts",
                  "../namespace.js",
                  "../../model/namespace",
                  "../../model/namespace.ts",
                  "../../model/namespace.js",
                ],
              ),
            },
          ],
        },
      },
      {
        files: ["packages/modvia/src/model/operators/**", "packages/modvia/src/model/namespace.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: forbidLayers(["scalars", "primitives", "formats"]),
            },
          ],
        },
      },
      {
        files: ["packages/json-schema/src/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                "modvia",
                "modvia/formats",
                "../modvia/**",
                "../../modvia/**",
                "../../../modvia/**",
                "../zod/**",
                "../../zod/**",
                "@modvia/zod",
                "@modvia/zod/**",
              ],
            },
          ],
        },
      },
      {
        files: ["packages/zod/src/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                "modvia",
                "modvia/formats",
                "../modvia/**",
                "../../modvia/**",
                "../../../modvia/**",
                "../json-schema/**",
                "../../json-schema/**",
                "@modvia/json-schema",
                "@modvia/json-schema/**",
              ],
            },
          ],
        },
      },
    ],
  },
  run: {
    cache: true,
  },
});

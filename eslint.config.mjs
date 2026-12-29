import babelParser from "@babel/eslint-parser";

/**
 * Lint для monorepo (§42.9 DoD) + quality gate BL-05 (.ts и .tsx).
 *
 * Проект на TypeScript 7.0.2; typescript-eslint hard-блокирует TS >= 7,
 * поэтому TS-парсинг через @babel/eslint-parser (не зависит от версии tsc)
 * + синтаксические core-правила ESLint + `no-restricted-syntax` на TS-узлы
 * (babel-парсер сохраняет TS-узлы в ESTree AST, поэтому `TSAnyKeyword` виден).
 * Type-aware проверки и типы — за `turbo run typecheck`.
 *
 * Babel 8 удалил опции `isTSX`/`allExtensions` у @babel/preset-typescript, поэтому
 * `.tsx` разбирается отдельным блоком с `@babel/plugin-syntax-jsx` (только синтаксис:
 * линтеру не нужна трансформация JSX). Общий блок штатно не включает JSX-плагин,
 * иначе ломаются `.ts` с угловыми скобками в generics.
 *
 * `no-unused-vars` намеренно НЕ включён: babel срезает типы, и type-only импорты
 * дают массовые ложные срабатывания (проверено: 44 ошибки только в двух файлах).
 */
const sharedRules = {
  // Синтаксические правила — ловят мёртвый код без ложных срабатываний.
  "no-unreachable": "error",
  "no-fallthrough": "error",
  "no-dupe-class-members": "error",
  "no-duplicate-case": "error",
  "no-sparse-arrays": "error",
  "no-constant-binary-expression": "error",
  "no-self-assign": "error",
  "no-useless-escape": "warn",
  "no-empty": ["warn", { allowEmptyCatch: true }],
  // BL-05: явный `any` (`: any`, `as any`, `any[]`) — запрещён; используйте тип или `unknown`.
  "no-restricted-syntax": [
    "error",
    {
      selector: "TSAnyKeyword",
      message: "Explicit `any` is not allowed; use a concrete type or `unknown`.",
    },
  ],
};

export default [
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/*.config.*",
      "tools/**",
      "apps/agent/scripts/**",
    ],
  },
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          presets: ["@babel/preset-typescript"],
        },
      },
    },
    rules: sharedRules,
  },
  {
    files: ["**/*.tsx"],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          presets: ["@babel/preset-typescript"],
          plugins: ["@babel/plugin-syntax-jsx"],
        },
      },
    },
    rules: sharedRules,
  },
];

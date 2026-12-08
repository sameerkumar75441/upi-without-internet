import react from "eslint-plugin-react";
export default [
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.phase*-build/**",
      "**/.vite/**",
    ],
  },
  {
    files: ["**/*.{js,mjs,jsx}"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { react },
    rules: {
      "no-unreachable": "error",
      "no-dupe-keys": "error",
      "no-constant-binary-expression": "error",
      "valid-typeof": "error",
      "react/jsx-no-duplicate-props": "error",
    },
  },
];

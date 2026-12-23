import eslint from '@eslint/js';
import ts from 'typescript-eslint';
export default ts.config(
  { ignores: ['**/migrations/**'] },
  {
    files: ['**/*.ts'],
    extends: [eslint.configs.recommended, ...ts.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false } }],
    },
  },
);

import { resolve } from 'path';
import { defineConfig } from 'vitest/config';

const double = (file: string) =>
  resolve(import.meta.dirname, 'test/doubles', file);

export default defineConfig({
  resolve: {
    // `vscode` only exists inside the extension host, and the real
    // LanguageClient forks the language server. Swap both for test doubles.
    alias: [
      { find: /^vscode$/, replacement: double('vscode.ts') },
      {
        find: /^vscode-languageclient\/node$/,
        replacement: double('vscode-languageclient.ts'),
      },
    ],
  },
  test: {
    include: ['test/**/*.test.ts'],
    coverage: {
      include: ['src/**/*.ts'],
    },
  },
});

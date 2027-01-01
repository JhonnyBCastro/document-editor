import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const repository = fileURLToPath(new URL('../../', import.meta.url));

function checkoutCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

const port = Number(process.env.DEMO_PORT || 8544);
export default defineConfig({
  root,
  base: './',
  define: { __DEMO_COMMIT__: JSON.stringify(checkoutCommit()) },
  resolve: { dedupe: ['@tiptap/core', '@tiptap/pm', 'prosemirror-state', 'prosemirror-view', 'prosemirror-model'] },
  server: { host: '127.0.0.1', port, strictPort: true },
});

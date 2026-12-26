import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const testTempRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../tmp/content-api-tests');

export function testTempDir(prefix: string): string {
  // WHY: macOS/Jcode sandbox denies /tmp writes, so this is the repository's own git-ignored tmp/. Never a folder in the
  // package: packing copies the package while tests run, and fails on a folder that is deleted under it.
  return join(testTempRoot, `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
}

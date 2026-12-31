/** The dev shell's libraries for native Node modules can be incompatible with Chromium on Linux. */
export function chromiumEnv() {
  const env = { ...process.env };
  if (process.platform === 'linux') delete env.LD_LIBRARY_PATH;
  return env;
}

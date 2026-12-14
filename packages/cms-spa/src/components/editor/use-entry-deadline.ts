import { useEffect, useState } from 'react';

/** A page read that never answers must not leave the editor entry on "Loading..." with no way out. */
const PAGE_ENTRY_DEADLINE_MS = 30_000;

/**
 * Whether this route's current read has passed the deadline. It runs only while a read is in flight
 * (not while offline or on a failure screen), and every new read, or `restart`, gets a fresh one.
 */
export function useEntryDeadline(editorKey: string, reading: boolean) {
  const [attempt, setAttempt] = useState(0);
  const wait = `${editorKey}#${attempt}`;
  const [expiredWait, setExpiredWait] = useState<string | null>(null);
  useEffect(() => {
    if (!reading) return undefined;
    const timer = setTimeout(() => setExpiredWait(wait), PAGE_ENTRY_DEADLINE_MS);
    return () => {
      clearTimeout(timer);
      setExpiredWait(null);
    };
  }, [reading, wait]);
  return { expired: reading && expiredWait === wait, restart: () => setAttempt((count) => count + 1) };
}

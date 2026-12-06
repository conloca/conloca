/** Browsers' own words for a request that never reached the server: Chrome, Firefox and Safari. */
const NETWORK_FAILURE = /^(?:Failed to fetch|NetworkError when attempting to fetch resource\.?|Load failed)$/;

/**
 * An editor load failure's description: the reason as given, except the browser's words for a request that never got
 * an answer, which read as plain copy instead.
 */
export function loadFailureMessage(message: string): string {
  return NETWORK_FAILURE.test(message.trim())
    ? "The server didn't answer. Check your connection, then try again."
    : message;
}

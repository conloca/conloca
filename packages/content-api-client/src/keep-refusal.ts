import type { Query, QueryFunctionContext } from '@tanstack/react-query';
import { APIClientError } from './client.js';

/** Whether a request failed because its access was refused, not because it got no answer. */
export function isAccessRefusal(error: unknown): error is APIClientError {
  return error instanceof APIClientError && [401, 403].includes(error.details?.status);
}

/** The access refusal each query last met, and how many good answers the query had when that read started. */
const refusals = new WeakMap<Query, { error: APIClientError; goodAnswers: number }>();

/**
 * A query function that, once `read` was refused with 401 or 403, fails with that refusal until the query gets a good
 * answer. An automatic retry or a later read that fails for another reason says nothing about access, and its failure
 * would otherwise take the refusal's place in the query.
 */
export function keepRefusal<T>(read: (context: QueryFunctionContext) => Promise<T>) {
  return async (context: QueryFunctionContext): Promise<T> => {
    const query = context.client.getQueryCache().find({ queryKey: context.queryKey });
    const goodAnswers = query?.state.dataUpdateCount ?? 0;
    try {
      return await read(context);
    } catch (error) {
      if (!query) throw error;
      if (isAccessRefusal(error)) {
        refusals.set(query, { error, goodAnswers });
        throw error;
      }
      const refusal = refusals.get(query);
      throw refusal?.goodAnswers === query.state.dataUpdateCount ? refusal.error : error;
    }
  };
}

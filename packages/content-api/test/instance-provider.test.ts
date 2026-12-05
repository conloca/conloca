import { expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { createInstanceProvider, type PreparedInstance } from '../src/instance-provider.js';

interface Configuration {
  name: string;
}
interface Instance {
  configuration: Configuration;
  entries: number;
}

interface IndexIdentity {
  root: string;
}

function uninitializedDeferred(): never {
  throw new Error('The deferred promise is not initialized.');
}

function deferredInstance() {
  let resolve: (value: Instance) => void = uninitializedDeferred;
  let reject: (reason: Error) => void = uninitializedDeferred;
  const promise = new Promise<Instance>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

function prepared(name: string, identity: IndexIdentity): PreparedInstance<Configuration> {
  return { key: name, identity, configuration: { name } };
}

function retain(instance: Instance): boolean {
  return instance.entries > 0;
}

function populated(configuration: Configuration): Instance {
  return { configuration, entries: 1 };
}

test('shares pending initialization and a populated instance while reading configuration on every request', async () => {
  const identity = { root: 'content' };
  const initialization = deferredInstance();
  let reads = 0;
  let creations = 0;
  const get = createInstanceProvider({
    prepare: async () => {
      reads += 1;
      return prepared('first', identity);
    },
    create: () => {
      creations += 1;
      return initialization.promise;
    },
    retain,
  });
  const first = get();
  const second = get();
  await Promise.resolve();
  expect(creations).toBe(1);
  const instance = populated({ name: 'first' });
  initialization.resolve(instance);
  expect(await first).toBe(instance);
  expect(await second).toBe(instance);
  expect(await get()).toBe(instance);
  expect(reads).toBe(3);
  expect(creations).toBe(1);
});

test('constructs from the same prepared snapshot and replaces changed configuration', async () => {
  const identity = { root: 'content' };
  let name = 'first';
  let snapshot = prepared(name, identity);
  const received: Configuration[] = [];
  const get = createInstanceProvider({
    prepare: async () => {
      snapshot = prepared(name, identity);
      return snapshot;
    },
    create: async (configuration) => {
      received.push(configuration);
      return populated(configuration);
    },
    retain,
  });
  const first = await get();
  expect(first.configuration).toBe(snapshot.configuration);
  name = 'second';
  const next = get();
  const secondSnapshot = snapshot;
  name = 'third';
  const second = await next;
  expect(second).not.toBe(first);
  expect(second.configuration).toBe(secondSnapshot.configuration);
  expect(second.configuration.name).toBe('second');
  expect(received).toHaveLength(2);
  expect((await get()).configuration.name).toBe('third');
});

test('evicts rejected initialization so a later request can retry', async () => {
  const identity = { root: 'content' };
  let creations = 0;
  const failure = new Error('Initialization failed.');
  const get = createInstanceProvider({
    prepare: async () => prepared('same', identity),
    create: async (configuration) => {
      creations += 1;
      if (creations === 1) throw failure;
      return populated(configuration);
    },
    retain,
  });
  await rejects(get(), (error: unknown) => error === failure);
  const recovered = await get();
  expect(await get()).toBe(recovered);
  expect(creations).toBe(2);
});

test('an index reset invalidates a pending instance and late success cannot replace the new entry', async () => {
  let identity = { root: 'content' };
  const oldInitialization = deferredInstance();
  const newInitialization = deferredInstance();
  let creations = 0;
  const get = createInstanceProvider({
    prepare: async () => prepared('same', identity),
    create: () => {
      creations += 1;
      return creations === 1 ? oldInitialization.promise : newInitialization.promise;
    },
    retain,
  });
  const oldRequest = get();
  await Promise.resolve();
  identity = { root: 'content' };
  const newRequest = get();
  await Promise.resolve();
  const current = populated({ name: 'new index' });
  newInitialization.resolve(current);
  expect(await newRequest).toBe(current);
  const old = populated({ name: 'old index' });
  oldInitialization.resolve(old);
  expect(await oldRequest).toBe(old);
  expect(await get()).toBe(current);
  expect(creations).toBe(2);
});

test('a late rejection cannot evict a newer index entry', async () => {
  let identity = { root: 'content' };
  const oldInitialization = deferredInstance();
  let creations = 0;
  const get = createInstanceProvider({
    prepare: async () => prepared('same', identity),
    create: (configuration) => {
      creations += 1;
      return creations === 1 ? oldInitialization.promise : Promise.resolve(populated(configuration));
    },
    retain,
  });
  const oldRequest = get();
  const failure = new Error('Old initialization failed.');
  const oldFailure = oldRequest.then(
    () => undefined,
    (error: unknown) => error,
  );
  await Promise.resolve();
  identity = { root: 'content' };
  const current = await get();
  oldInitialization.reject(failure);
  expect(await oldFailure).toBe(failure);
  expect(await get()).toBe(current);
  expect(creations).toBe(2);
});

test('late completion cannot replace a newer entry after configuration changes away and back', async () => {
  const identity = { root: 'content' };
  let name = 'first';
  const initial = deferredInstance();
  const middle = deferredInstance();
  const latest = deferredInstance();
  const initializations = [initial, middle, latest];
  let creations = 0;
  const get = createInstanceProvider({
    prepare: async () => prepared(name, identity),
    create: () => {
      const initialization = initializations[creations];
      creations += 1;
      if (!initialization) throw new Error('Unexpected extra initialization.');
      return initialization.promise;
    },
    retain,
  });
  const firstRequest = get();
  await Promise.resolve();
  name = 'middle';
  const middleRequest = get();
  await Promise.resolve();
  name = 'first';
  const latestRequest = get();
  await Promise.resolve();
  const current = populated({ name: 'first' });
  latest.resolve(current);
  expect(await latestRequest).toBe(current);
  initial.resolve(populated({ name: 'old first' }));
  await firstRequest;
  middle.resolve(populated({ name: 'middle' }));
  await middleRequest;
  expect(await get()).toBe(current);
  expect(creations).toBe(3);
});

test('recreates empty instances and stops retaining a previously populated instance when it becomes empty', async () => {
  const identity = { root: 'content' };
  let entries = 0;
  let creations = 0;
  const get = createInstanceProvider({
    prepare: async () => prepared('same', identity),
    create: async (configuration) => {
      creations += 1;
      return { configuration, entries };
    },
    retain,
  });
  const empty = await get();
  entries = 1;
  const populatedInstance = await get();
  expect(populatedInstance).not.toBe(empty);
  expect(await get()).toBe(populatedInstance);
  populatedInstance.entries = 0;
  expect(await get()).not.toBe(populatedInstance);
  expect(creations).toBe(3);
});

test('each owner keeps its own instance even when configuration and index identity match', async () => {
  const identity = { root: 'content' };
  const options = {
    prepare: async () => prepared('same', identity),
    create: async (configuration: Configuration) => populated(configuration),
    retain,
  };
  const firstOwner = createInstanceProvider(options);
  const secondOwner = createInstanceProvider(options);
  const first = await firstOwner();
  const second = await secondOwner();
  expect(first).not.toBe(second);
  expect(await firstOwner()).toBe(first);
  expect(await secondOwner()).toBe(second);
});

test('a failed configuration read refuses the request without returning a cached instance', async () => {
  const identity = { root: 'content' };
  let unreadable = false;
  let creations = 0;
  const failure = new Error('Configuration read failed.');
  const get = createInstanceProvider({
    prepare: async () => {
      if (unreadable) throw failure;
      return prepared('same', identity);
    },
    create: async (configuration) => {
      creations += 1;
      return populated(configuration);
    },
    retain,
  });
  const current = await get();
  unreadable = true;
  await rejects(get(), (error: unknown) => error === failure);
  expect(creations).toBe(1);
  unreadable = false;
  expect(await get()).toBe(current);
});

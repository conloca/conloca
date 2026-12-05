export interface PreparedInstance<Configuration> {
  key: string;
  identity: object;
  configuration: Configuration;
}

interface InstanceProviderOptions<Configuration, Instance> {
  prepare(): Promise<PreparedInstance<Configuration>>;
  create(configuration: Configuration): Promise<Instance>;
  retain(instance: Instance): boolean;
}

type InstanceState<Instance> = { status: 'pending' } | { status: 'ready'; instance: Instance };

interface InstanceEntry<Instance> {
  key: string;
  identity: object;
  promise: Promise<Instance>;
  state: InstanceState<Instance>;
}

/** Keeps a prepared instance per provider without letting an older initialization replace its successor. */
export function createInstanceProvider<Configuration, Instance>(
  options: InstanceProviderOptions<Configuration, Instance>,
): () => Promise<Instance> {
  let current: InstanceEntry<Instance> | undefined;

  return async () => {
    const prepared = await options.prepare();
    if (
      current?.key === prepared.key &&
      current.identity === prepared.identity &&
      (current.state.status === 'pending' || options.retain(current.state.instance))
    ) {
      return current.promise;
    }

    const pending = options
      .create(prepared.configuration)
      .then((instance) => {
        if (current?.promise === pending) {
          current = options.retain(instance) ? { ...current, state: { status: 'ready', instance } } : undefined;
        }
        return instance;
      })
      .catch((error: unknown) => {
        if (current?.promise === pending) current = undefined;
        throw error;
      });
    current = { key: prepared.key, identity: prepared.identity, promise: pending, state: { status: 'pending' } };
    return pending;
  };
}

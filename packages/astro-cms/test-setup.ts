// Register Happy-DOM globals
import { GlobalRegistrator } from '@happy-dom/global-registrator';

const { setTimeout, clearTimeout } = globalThis;
GlobalRegistrator.register();
// Vite calls unref() on its timers, and not every timer of the simulated browser has it. Do not unregister the browser
// for that: a function a package kept from it, as fast-glob keeps queueMicrotask, then never calls back, and a later
// test file waits for ever.
Object.assign(globalThis, { setTimeout, clearTimeout });
// Bun prints a failing matcher's element with every property, React's internals included: 100M+ characters and
// seconds per failed try, so a retried wait times out on a busy runner. Print only the tag.
Object.defineProperty(Node.prototype, Bun.inspect.custom, {
  value(this: Node) {
    return `<${this.nodeName.toLowerCase()}>`;
  },
});

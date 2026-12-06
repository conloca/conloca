// Register Happy-DOM globals
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register();
// Bun prints a failing matcher's element with every property, React's internals included: 100M+ characters and
// seconds per failed try, so a retried wait times out on a busy runner. Print only the tag.
Object.defineProperty(Node.prototype, Bun.inspect.custom, {
  value(this: Node) {
    return `<${this.nodeName.toLowerCase()}>`;
  },
});

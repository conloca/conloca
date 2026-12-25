# @conloca/content-api

Reads and writes the content of a Conloca CMS site: pages, MDX fragments and data entries, stored as files in your
repository. The editor, the Astro integration and the CLI all use it.

## Do you need it?

- **No, for an Astro site.** Install [`@conloca/astro-cms`](https://conloca.com/packages/astro-cms/) instead; it brings
  this package along.
- **No, for code that runs in the browser.** Use
  [`@conloca/content-api-client`](https://conloca.com/packages/content-api-client/) to call the API over HTTP.
- **Yes, for your own Node.js code** that works with the content files: a script, a test, an import from another system
  or a server of your own.

## Install

```bash
npm install @conloca/content-api
```

## Example

List the English pages of the site named `default`. `./content` is the folder that holds `sites.json`.

```ts
import { createContentAPI } from '@conloca/content-api/node';

const api = await createContentAPI({ contentRoot: './content' });

for (const page of api.getSite('default')?.listPages('en') ?? []) {
  const english = page.locales.en;
  console.log(english?.pathname, english?.meta.title);
}
```

Opening a content folder can change files in it: a content file that has an ID but no dates gets them written in. Commit
your work before you run a new script. A file without an ID is left as it is: its ID comes from its path, and the first
save writes that ID into the file.

Import from `@conloca/content-api/node` in Node.js. The main entry, `@conloca/content-api`, holds the types and the
helpers that also work in a browser.

## Documentation

All entry points and more examples: [conloca.com/packages/content-api](https://conloca.com/packages/content-api/).

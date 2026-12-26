# Conloca

Conloca is a content management system (CMS) for [Astro](https://astro.build) sites: you edit pages in the browser, and
the content stays as files in your Git repository.

It is for developers who build a site with Astro and want other people to be able to edit it. It is also for those
people: they write and publish in the browser and do not need to code.

**[Read the getting started guide](https://conloca.com/getting-started/)**

## Start a new site

You need Node.js 22.23.4 or newer.

```bash
npx @conloca/cli@latest create my-site
cd my-site
npm run dev
```

Then open <http://localhost:4321/__cms> in your browser. This is the editor. It runs on your computer and needs no
account. The first start can take a few minutes.

## Add Conloca to an existing Astro site

You need Astro 7.3.1 or a later 7.x release, and the Node.js version that your Astro release asks for (22.12 or newer).

Run this in the folder of your site:

```bash
npx @conloca/cli@latest connect
```

The command shows every change and asks before it writes anything. It does not commit, push or deploy.

To edit the site online, its repository has to be on github.com and the site has to be deployed. The
[guide](https://conloca.com/getting-started/) goes through every step.

## Packages

| Package                                        | What it does                                                  |
| ---------------------------------------------- | ------------------------------------------------------------- |
| [`@conloca/cli`](packages/cli)                 | Creates, connects and checks a site from the terminal         |
| [`@conloca/astro-cms`](packages/astro-cms)     | Adds the editor on your computer and Conloca's pages to Astro |
| [`@conloca/cloud-astro`](packages/cloud-astro) | Lets you edit the deployed site online                        |

`create` and `connect` install the packages your site needs.

## Help and contributing

- Something is broken, or you have a question or an idea:
  [open an issue](https://github.com/conloca/conloca/issues/new/choose).
- You found a security problem: [report it privately](https://github.com/conloca/conloca/security/advisories/new).
- You want to change something: read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## License

[Functional Source License, Version 1.1, Apache 2.0 Future License (FSL-1.1-ALv2)](LICENSE)

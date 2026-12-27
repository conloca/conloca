// What a site's `fragmentComponentsPath` module imports. Offered here because every site lists this package: pnpm hides
// `@conloca/mdx`, which comes with it, from the site's own files.
export {
  defineFragmentComponents,
  type FragmentElementName,
  type FragmentOutlineProps,
  type FragmentVocabulary,
} from '@conloca/mdx/render';

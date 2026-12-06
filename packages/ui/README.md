# @conloca/ui

Conloca's shared design tokens, fonts and icons.

```css
@import '@conloca/ui/tokens.css'; /* --conloca-ds-* colour and font variables on :root */
@import '@conloca/ui/fonts.css'; /* "Conloca Inter" and "Conloca Roboto Mono" faces */
```

Every name lives under `--conloca-ds-`, and the font families are private names, so neither clashes with a host site's
own variables or fonts. Inter and Roboto Mono are licensed under the SIL Open Font License; the licences ship in
`dist/files/`.

## Components

```tsx
import { ConlocaButton, ConlocaDialog, ConlocaHeader } from '@conloca/ui';
```

```css
@import '@conloca/ui/components.css'; /* lets your Tailwind v4 build generate the components' classes */
```

`ConlocaButton`, `ConlocaDialog`, `ConlocaSegmentedControl`, `ConlocaCarouselProgress` and `ConlocaHeader` are
conloca.com's Base UI components and keep its look. To render them the same way, a site also provides what conloca.com
defines itself:

- the `--color-*` variables their classes read (map those names onto your own tokens);
- the `Inter Variable` and `Roboto Mono Variable` font faces (from `@fontsource-variable/inter` and
  `@fontsource-variable/roboto-mono`); `fonts.css` registers only the private Conloca names;
- a `conloca-header-appear` rule for the header's entrance animation (without it the header simply appears).

Each component's API is in `src/components/conloca-<name>.contract.md`. The editor's component kit is added alongside
them.

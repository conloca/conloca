# ConlocaButton contract

Import `ConlocaButton` and `ConlocaButtonProps` from `@conloca/ui`.

- Inputs: native/Base UI button props plus `children`, `className`, `variant`, and `size`.
- Defaults: `variant="primary"` and `size="small"`.
- Variants: `primary`, `secondary`, `iconWithBackground`, `iconOnly`, and `link`. Sizes: `default` and `small`.
- Outputs: forwards button events and a ref to the rendered element. It emits no custom events.
- Accessibility: give icon-only variants an `aria-label`; native `disabled`, focus, and keyboard behavior are preserved.
- Composition: `primary`, `secondary` and `link` render `children`; the icon-only variants render no content, so icon
  buttons apply `conlocaButtonVariants` to their own element holding a statically imported icon. The `link` variant uses
  Roboto Mono Variable, 16px line height, and uppercase text at 12px (`small`) or 14px (`default`).
- Astro usage: static HTML is supported. React event handlers require the button to be inside a hydrated React island;
  an ancestor island is sufficient.

```tsx
<ConlocaButton variant="secondary" onClick={save}>Save</ConlocaButton>

<button aria-label="Close" className={conlocaButtonVariants({ variant: 'iconOnly' })}><CloseIcon aria-hidden /></button>
```

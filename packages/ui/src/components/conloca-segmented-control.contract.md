# ConlocaSegmentedControl contract

Import `ConlocaSegmentedControl`, `ConlocaSegmentedControlProps`, `ConlocaSegmentedControlOption`, and
`ConlocaSegmentedControlOptions` from `@conloca/ui`.

- Inputs: Base UI toggle-group props plus `options`, `value`, `defaultValue`, `onValueChange`, `size`, `transparent`,
  and `className`. `options` is an array of labels and unique string values; every supplied option is rendered.
- Defaults: `options` is “Item 1” and “Item 2”, the first option is selected, `size="default"` and
  `transparent={false}`.
- Sizes: `default` is the website control. `sm` is the editor control: 28px options, 14/20 text, on the
  `bg-segment-track` role with a `bg-segment-indicator` indicator; `text-segment` carries the pressed and disabled
  colours; `transparent` has no effect. For tab semantics (a choice that swaps the content below it) use `Tabs` and
  `TabPanel`, which share the `sm` look.
- Outputs: `onValueChange` receives the newly selected string value and Base UI event details. A ref points to the
  rendered group element.
- States and variants: exactly one option remains selected whenever options exist. Selection maps to Base UI pressed
  state; Figma's `Transparent=False/True` axis maps to the `transparent` prop. Options use `appearance-none` so
  Tailwind's native `appearance: button` preflight cannot paint system chrome over the sliding indicator. All disabled
  option text uses `--color-fg-disabled-default`.
- Motion: the active background and shadow slide to the selected option over 110 milliseconds with
  `cubic-bezier(0.56, 0, 0, 0.99)`. Motion is disabled when the user prefers reduced motion.
- Accessibility: provide an accessible group name with `aria-label` or `aria-labelledby`. The options are buttons with
  `aria-pressed`; Tab enters the control, arrow keys move focus, and Enter or Space selects. Use the transparent variant
  only on a dark surface that preserves text contrast.
- Composition: labels accept React nodes, and the component renders every supplied option horizontally.
- Astro usage: the initial selection renders to static HTML. Selection changes, callbacks, keyboard state, and indicator
  measurement require the control to be inside a hydrated React island.

```tsx
<ConlocaSegmentedControl
  aria-label="Billing interval"
  options={[
    { label: 'Monthly', value: 'monthly' },
    { label: 'Annual', value: 'annual' },
  ]}
  value={interval}
  onValueChange={setInterval}
/>
```

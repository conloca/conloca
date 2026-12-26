/// <reference lib="dom" />
/** An image field keeps the address being typed in it, whatever value its form gives it meanwhile and whenever. */
import { expect, onTestFinished, spyOn, test } from 'bun:test';
import { getContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useLayoutEffect, useState } from 'react';
import { ImageFieldRender } from './ImageField.js';

const image = () => screen.getByPlaceholderText<HTMLInputElement>('Image URL or path');
const type = (value: string) => fireEvent.change(image(), { target: { value } });

/**
 * Opens the field in a form that holds `opened` and keeps what the field reports. `arrive` gives the form a value from
 * elsewhere; `onShown` runs each time the page shows a new value, before any effect of the field has run.
 */
function openField(opened: string, onShown?: () => void) {
  const reported: string[] = [];
  let setValue: (value: string) => void;
  function Form() {
    const [value, set] = useState(opened);
    setValue = set;
    useLayoutEffect(() => {
      if (value !== opened) onShown?.();
    }, [value]);
    return (
      <ImageFieldRender
        value={value}
        onChange={(next) => {
          reported.push(next);
          set(next);
        }}
      />
    );
  }
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Form />
    </QueryClientProvider>,
  );
  return { reported, arrive: (value: string) => act(() => setValue(value)) };
}

/** Types as a browser does. `fireEvent` would first let the field's effects run. */
function typeNatively(value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(image(), value);
  image().dispatchEvent(new Event('input', { bubbles: true }));
}

test('text typed the moment the stored address shows stays, and is reported once the field is left', () => {
  const { reported, arrive } = openField('', () => typeNatively('/typed.png'));

  arrive('/stored.png');
  expect(image().value).toBe('/typed.png');
  expect(reported).toEqual([]);

  fireEvent.blur(image());
  expect(reported).toEqual(['/typed.png']);
});

test.each([
  ['typed', '/typed.png'],
  ['cleared', ''],
])('a new address from elsewhere leaves a field being %s as it is, then shows once that is reported', (_, text) => {
  const { reported, arrive } = openField('/stored.png');
  type(text);

  arrive('/theirs.png');
  expect(image().value).toBe(text);
  expect(reported).toEqual([]);

  fireEvent.blur(image());
  expect(reported).toEqual([text]);
  arrive('/theirs-again.png');
  expect(image().value).toBe('/theirs-again.png');
});

test('text typed back to the stored address is nothing unfinished: the field follows a new address again', () => {
  const { reported, arrive } = openField('/stored.png');
  type('/typed.png');
  type('/stored.png');

  arrive('/theirs.png');
  expect(image().value).toBe('/theirs.png');
  fireEvent.blur(image());
  expect(reported).toEqual([]);
});

test('an address that arrived during typing shows once the text is typed back, and is not written over', () => {
  const { reported, arrive } = openField('/stored.png');
  type('/typed.png');
  arrive('/theirs.png');
  type('/stored.png');

  expect(image().value).toBe('/theirs.png');
  fireEvent.blur(image());
  expect(reported).toEqual([]);
});

test('Enter reports the text typed over a new address, once', () => {
  const { reported, arrive } = openField('/stored.png');
  type('/typed.png');
  arrive('/theirs.png');

  fireEvent.keyDown(image(), { key: 'Enter' });
  fireEvent.blur(image());
  expect(reported).toEqual(['/typed.png']);
  expect(image().value).toBe('/typed.png');
});

test('the image window of an empty library says there is nothing yet', async () => {
  const listed = spyOn(getContentAPIClient(), 'listFolder').mockResolvedValue({ assets: [], folders: [] });
  onTestFinished(() => listed.mockRestore());
  openField('');

  fireEvent.click(screen.getByRole('button', { name: 'Browse images' }));
  const picker = await screen.findByRole('dialog', { name: 'Select Image' });
  await within(picker).findByText('No assets yet. Click Upload to add your first image.');
});

test('a picked image shows at once, and so does an address from elsewhere after it', async () => {
  const client = getContentAPIClient();
  const photo = { filename: 'photo.png', originalName: 'photo.png', mimeType: 'image/png', size: 3, folder: '/' };
  const listed = spyOn(client, 'listFolder').mockResolvedValue({
    assets: [{ ...photo, uploadedAt: '2026-01-01T00:00:00.000Z' }],
    folders: [],
  });
  onTestFinished(() => listed.mockRestore());
  const { reported, arrive } = openField('/stored.png');

  fireEvent.click(screen.getByRole('button', { name: 'Browse images' }));
  fireEvent.click(await screen.findByTitle('photo.png'));
  expect(image().value).toBe('/assets/photo.png');
  expect(reported).toEqual(['/assets/photo.png']);

  arrive('/theirs.png');
  expect(image().value).toBe('/theirs.png');
});

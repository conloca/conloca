import { Button, buttonClasses, CodeBlock, Disclosure, EmptyState } from '@conloca/ui';
import { useEffect } from 'react';
import { isRouteErrorResponse, Link, useRouteError } from 'react-router-dom';
import { reportNoPage } from '../editor-chrome.js';

/**
 * A short, copyable cause for the details block. A thrown non-Error value is
 * stringified, and a value that cannot be stringified (a null-prototype object,
 * a throwing `toString`) falls back to its type tag: this page is the last
 * boundary, so a second throw here would blank the whole screen.
 *
 * The router hands over whatever was thrown, so this is the parsing boundary
 * for that value.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- the router types a route error as unknown; this function narrows it.
function describeRouteError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isRouteErrorResponse(error)) return `${error.status} ${error.statusText}`.trim();
  try {
    return String(error);
  } catch {
    return Object.prototype.toString.call(error);
  }
}

/**
 * The `errorElement` for every CMS route: replaces react-router's developer
 * screen ("Unexpected Application Error!") with a plain-language message and a
 * way out. The router already logs a render error to the console, so this page
 * does not log it a second time.
 *
 * An address that matches no route arrives here as a 404 route response and
 * gets its own wording; there is nothing to reload in that case.
 */
export function RouteErrorPage() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  // No page editor follows, so an embedding shell's toolbar holds no places for its actions.
  useEffect(reportNoPage, []);

  return (
    <div className="flex h-full min-h-[400px] items-center justify-center bg-page p-6">
      <div className="flex w-full max-w-[480px] flex-col gap-4">
        <EmptyState
          eyebrow="ERROR"
          tone="danger"
          title={notFound ? 'Page not found' : 'Something went wrong'}
          description={
            notFound
              ? 'This address does not match any screen in the CMS.'
              : 'The CMS could not show this screen. Reloading usually fixes it; changes you had not saved on this screen may be lost.'
          }
          actions={
            <>
              <Link to="/" className={buttonClasses()}>
                Back to dashboard
              </Link>
              {!notFound && (
                <Button variant="secondary" onClick={() => window.location.reload()}>
                  Reload
                </Button>
              )}
            </>
          }
        />
        {!notFound && (
          <Disclosure summary="Error details">
            <CodeBlock>{describeRouteError(error)}</CodeBlock>
          </Disclosure>
        )}
      </div>
    </div>
  );
}

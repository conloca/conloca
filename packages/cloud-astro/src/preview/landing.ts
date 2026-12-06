import type { ShareEndedKind } from './_dispatch.js';
import { PREVIEW_CACHE_HEADERS } from './headers.js';

// Stone colour values, Inter type and the sign-in layout (logo top-left, a 360px column at 20vh), inlined for the CSP.
const PAGE_STYLE = `:root{color-scheme:light dark;--page:#fafaf9;--text:#1c1917;--muted:#78716c;--line:#e7e5e4;--button:#292524;--button-text:#fafaf9;--focus:#292524;--button-hover:#44403c;--hover:#f5f5f4}
@media (prefers-color-scheme: dark){:root{--page:#1c1917;--text:#fafaf9;--muted:#d6d3d1;--line:#57534e;--button:#f5f5f4;--button-text:#1c1917;--focus:#e7e5e4;--button-hover:#e7e5e4;--hover:#292524}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;padding:0 24px 48px;font-family: "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif;font-size:0.875rem;line-height:1.5;background:var(--page);color:var(--text)}
.logo{position:absolute;top:24px;left:24px;line-height:0;color:var(--text)}
.logo-pair{display:inline-flex;align-items:center;gap:8px}
main{width:100%;max-width:360px;margin:20vh auto 0;display:flex;flex-direction:column;gap:16px}
h1{margin:0;font-size:1.25rem;font-weight:600;line-height:1.4}
p{margin:0;color:var(--muted)}
.actions{display:flex;flex-direction:column;gap:12px}
a.btn{display:flex;align-items:center;justify-content:center;padding:8px 16px;border-radius:8px;font-weight:500;text-decoration:none}
a.btn.primary{background:var(--button);color:var(--button-text)}
a.btn.secondary{color:var(--text);box-shadow:inset 0 0 0 1px var(--line)}
a.btn.primary:hover{background:var(--button-hover)}
a.btn.secondary:hover{background:var(--hover)}
a:focus-visible{outline:2px solid var(--focus);outline-offset:2px}`;

/** The app's logo: `packages/ui/icons/conloca-mark.svg` (lime) beside `conloca-wordmark.svg` in `currentColor`. */
const LOGO_SVG =
  '<span role="img" aria-label="Conloca" class="logo-pair"><svg aria-hidden="true" width="28" height="28" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg"><g><g clip-path="url(#m)"><rect width="48" height="48" rx="14.6667" fill="#bbf451"/><path d="M10.0866 15.5641C11.8018 9.16262 18.3823 5.3633 24.7838 7.07843L47.7754 13.2392C47.9667 14.9899 48.0312 17.0736 48.0527 19.6566C47.6905 19.4738 47.3044 19.325 46.8971 19.2158L23.2304 12.874C20.0298 12.0167 16.7397 13.9162 15.8821 17.1168L9.67837 40.2679L19.207 25.7601C22.8451 20.2209 30.2848 18.6796 35.8242 22.3174L48.0221 30.3278C47.9591 33.1545 47.7981 35.3077 47.3854 37.0882L32.5306 27.3323C29.7609 25.5136 26.041 26.2842 24.222 29.0537L12.431 47.0062L24.666 37.3056C29.859 33.1882 37.4065 34.06 41.5241 39.2529L44.3646 42.8356C43.1122 44.2705 41.5907 45.4627 39.8737 46.3375C39.7811 46.3847 39.6874 46.4298 39.5931 46.4743L36.8229 42.9808C34.7642 40.3843 30.9904 39.9483 28.3939 42.0068L20.875 47.9678C14.544 47.9419 11.0282 47.7511 8.25389 46.3375C6.33524 45.3599 4.66092 43.986 3.33331 42.32C3.33504 41.3983 3.44382 40.4632 3.6686 39.5303L3.74542 39.2301L10.0866 15.5641Z" fill="#303523"/></g></g><defs><clipPath id="m"><rect width="48" height="48" rx="14.6667" fill="#ffffff"/></clipPath></defs></svg><svg aria-hidden="true" width="80.6" height="16.8" viewBox="41.2698 6.4 92.0632 19.2" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M50.6574 6.78667C51.817 6.78667 52.8403 6.94981 53.7271 7.27625C54.6137 7.5855 55.4152 8.00639 56.1314 8.53896V12.3275C55.5175 11.6575 54.7757 11.1076 53.906 10.6781C53.0364 10.2486 52.0047 10.0338 50.811 10.0338C49.6344 10.0338 48.6025 10.3174 47.7158 10.8844C46.8291 11.4342 46.1469 12.1729 45.6694 13.1006C45.192 14.0284 44.9533 15.0507 44.9533 16.1675C44.9533 17.3014 45.192 18.3409 45.6694 19.2858C46.1469 20.2136 46.829 20.9525 47.7158 21.5023C48.6025 22.0521 49.6344 22.3269 50.811 22.3269C51.5783 22.3269 52.2775 22.2239 52.9084 22.0177C53.5394 21.7944 54.1363 21.4936 54.6991 21.1156C55.2788 20.7205 55.8416 20.2823 56.3872 19.8013V23.5383C55.5517 24.1912 54.6649 24.698 53.7271 25.0588C52.7892 25.4196 51.7146 25.6 50.5039 25.6C49.225 25.6 48.0228 25.368 46.8973 24.9042C45.7718 24.4231 44.7912 23.7617 43.9556 22.9198C43.1201 22.0607 42.4635 21.0642 41.986 19.9302C41.5085 18.7791 41.2698 17.5334 41.2698 16.1933C41.2698 14.8704 41.5001 13.6419 41.9606 12.5079C42.438 11.374 43.0944 10.3774 43.93 9.51833C44.7827 8.65927 45.7804 7.9892 46.923 7.50813C48.0655 7.02708 49.3103 6.78667 50.6574 6.78667Z" fill="currentColor"/><path fill-rule="evenodd" clip-rule="evenodd" d="M65.0988 11.7348C66.4801 11.7348 67.6993 12.044 68.7566 12.6625C69.8309 13.281 70.6749 14.1144 71.2889 15.1625C71.9198 16.1934 72.2355 17.3444 72.2355 18.6158C72.2355 19.6123 72.0478 20.5315 71.6727 21.3733C71.2975 22.2152 70.7773 22.9454 70.1122 23.564C69.4642 24.1825 68.7053 24.6721 67.8356 25.0329C66.966 25.3765 66.0366 25.5485 65.0475 25.5485C63.6833 25.5485 62.464 25.2391 61.3897 24.6206C60.3325 24.0021 59.4968 23.1689 58.8829 22.1208C58.269 21.0728 57.9621 19.9215 57.9621 18.6673C57.9621 17.7052 58.1412 16.8118 58.4993 15.9871C58.8574 15.1452 59.3519 14.4065 59.9828 13.7708C60.6308 13.1351 61.3897 12.6368 62.2594 12.276C63.1291 11.9152 64.0756 11.7348 65.0988 11.7348ZM65.0475 14.6985C64.3143 14.6986 63.6662 14.879 63.1035 15.2398C62.5579 15.5834 62.1315 16.0558 61.8246 16.6571C61.5347 17.2412 61.3897 17.8942 61.3897 18.6158C61.3897 19.3546 61.5518 20.0247 61.8758 20.626C62.1998 21.2102 62.6431 21.6827 63.2058 22.0435C63.7686 22.3872 64.3996 22.559 65.0988 22.559C65.832 22.559 66.4715 22.3785 67.0172 22.0177C67.5799 21.6569 68.0148 21.1844 68.3218 20.6002C68.6457 19.9989 68.8077 19.3545 68.8077 18.6673C68.8076 17.9457 68.6457 17.2929 68.3218 16.7087C67.9978 16.1074 67.5543 15.6262 66.9916 15.2654C66.4459 14.8875 65.7978 14.6985 65.0475 14.6985Z" fill="currentColor"/><path fill-rule="evenodd" clip-rule="evenodd" d="M101.059 11.7348C102.44 11.7348 103.659 12.044 104.716 12.6625C105.791 13.281 106.635 14.1144 107.249 15.1625C107.88 16.1933 108.195 17.3445 108.195 18.6158C108.195 19.6123 108.008 20.5315 107.632 21.3733C107.257 22.2152 106.737 22.9454 106.072 23.564C105.424 24.1825 104.665 24.6721 103.796 25.0329C102.926 25.3765 101.997 25.5485 101.008 25.5485C99.6434 25.5485 98.4241 25.2391 97.3497 24.6206C96.2925 24.0021 95.4568 23.1689 94.8429 22.1208C94.229 21.0728 93.922 19.9215 93.922 18.6673C93.922 17.7052 94.101 16.8118 94.4591 15.9871C94.8172 15.1452 95.3119 14.4065 95.9429 13.7708C96.5909 13.1352 97.3496 12.6368 98.2192 12.276C99.0889 11.9152 100.035 11.7348 101.059 11.7348ZM101.008 14.6985C100.274 14.6985 99.6263 14.879 99.0635 15.2398C98.5179 15.5834 98.0915 16.0558 97.7846 16.6571C97.4947 17.2412 97.3497 17.8942 97.3497 18.6158C97.3497 19.3546 97.5116 20.0247 97.8356 20.626C98.1597 21.2102 98.6031 21.6827 99.1658 22.0435C99.7286 22.3871 100.359 22.559 101.059 22.559C101.792 22.559 102.431 22.3785 102.977 22.0177C103.54 21.6569 103.975 21.1844 104.282 20.6002C104.606 19.9989 104.768 19.3545 104.768 18.6673C104.768 17.9457 104.606 17.2929 104.282 16.7087C103.958 16.1074 103.514 15.6262 102.952 15.2654C102.406 14.8874 101.758 14.6986 101.008 14.6985Z" fill="currentColor"/><path d="M116.229 11.7863C116.775 11.7863 117.329 11.8464 117.892 11.9667C118.471 12.0698 118.975 12.2502 119.401 12.5079V16.0387C118.975 15.6264 118.514 15.3084 118.02 15.085C117.542 14.8445 117.005 14.7244 116.408 14.7244C115.709 14.7244 115.078 14.8962 114.515 15.2398C113.969 15.5834 113.535 16.0473 113.211 16.6315C112.904 17.1984 112.75 17.8513 112.75 18.59C112.75 19.3116 112.912 19.9732 113.236 20.5746C113.577 21.1759 114.029 21.6569 114.592 22.0177C115.172 22.3785 115.803 22.559 116.485 22.559C117.048 22.559 117.585 22.4558 118.096 22.2496C118.608 22.0262 119.085 21.6999 119.529 21.2704V24.7238C119.068 24.9471 118.54 25.1362 117.943 25.2908C117.363 25.4454 116.758 25.5227 116.127 25.5227C115.155 25.5227 114.259 25.3509 113.441 25.0073C112.622 24.6465 111.906 24.1568 111.292 23.5383C110.678 22.9198 110.192 22.198 109.834 21.3733C109.493 20.5315 109.323 19.6294 109.323 18.6673C109.323 17.4303 109.612 16.2878 110.192 15.2398C110.772 14.1917 111.582 13.3583 112.622 12.7398C113.663 12.1041 114.865 11.7863 116.229 11.7863Z" fill="currentColor"/><path fill-rule="evenodd" clip-rule="evenodd" d="M127.066 11.8121C128.362 11.8121 129.471 12.0183 130.392 12.4306C131.33 12.843 132.054 13.4529 132.566 14.2604C133.078 15.0679 133.333 16.0645 133.333 17.25V25.3938L129.88 23.899C129.351 24.4144 128.763 24.8183 128.115 25.1104C127.467 25.3853 126.7 25.5227 125.813 25.5227C124.96 25.5227 124.159 25.3509 123.409 25.0073C122.658 24.6637 122.044 24.1567 121.567 23.4867C121.106 22.7994 120.876 21.9748 120.876 21.0127C120.876 20.2396 121.021 19.5866 121.311 19.054C121.601 18.5042 121.993 18.0574 122.488 17.7138C122.999 17.3702 123.579 17.1211 124.227 16.9665C124.875 16.8118 125.557 16.7346 126.273 16.7346C126.973 16.7346 127.638 16.7947 128.269 16.915C128.9 17.0353 129.454 17.2155 129.931 17.456V17.0696C129.931 16.1762 129.616 15.5405 128.985 15.1625C128.354 14.7845 127.484 14.5954 126.376 14.5954C125.625 14.5954 124.884 14.6727 124.15 14.8273C123.417 14.9819 122.667 15.2569 121.899 15.6521V12.8946C122.599 12.6197 123.366 12.3704 124.202 12.1471C125.054 11.9237 126.009 11.8121 127.066 11.8121ZM127.22 18.7704C126.708 18.7704 126.231 18.8563 125.787 19.0281C125.344 19.1828 124.977 19.4233 124.688 19.7498C124.415 20.0762 124.278 20.48 124.278 20.961C124.278 21.4249 124.398 21.8202 124.636 22.1467C124.892 22.473 125.225 22.7222 125.634 22.894C126.043 23.0486 126.487 23.1258 126.964 23.1258C127.578 23.1258 128.124 23.0228 128.601 22.8167C129.096 22.5933 129.539 22.2755 129.931 21.8631V19.4406C129.607 19.2688 129.215 19.1141 128.755 18.9767C128.311 18.8392 127.8 18.7704 127.22 18.7704Z" fill="currentColor"/><path d="M81.6247 11.7606C82.6137 11.7606 83.4408 11.9753 84.1059 12.4048C84.788 12.8171 85.3082 13.4013 85.6663 14.1573C86.0244 14.9132 86.2035 15.7809 86.2035 16.7602V25.2392H82.7247V17.8685C82.7247 17.1469 82.6052 16.5712 82.3665 16.1417C82.1278 15.695 81.8208 15.3687 81.4457 15.1625C81.0706 14.9563 80.6698 14.8531 80.2435 14.8531C79.8342 14.8531 79.4165 14.9563 78.9902 15.1625C78.5809 15.3515 78.2312 15.6693 77.9413 16.116C77.6685 16.5456 77.532 17.1298 77.532 17.8685V25.2392H74.0534V12.044L77.5577 13.8223C78.0181 13.2553 78.5808 12.7741 79.2458 12.379C79.9109 11.9666 80.7039 11.7606 81.6247 11.7606Z" fill="currentColor"/><path d="M92.0833 25.2392H88.6045V6.4H92.0833V25.2392Z" fill="currentColor"/></svg></span>';

/**
 * Headers of both pages below: noindex, never cached, and a tight own CSP.
 * They are Conloca-authored (only an inline <style>, no scripts), so no
 * script runs and nothing may frame them.
 */
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'x-robots-tag': 'noindex',
  ...PREVIEW_CACHE_HEADERS,
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

/** A heading, one paragraph and link buttons; the first link is the primary one. Hrefs are escaped here. */
export function renderPage(content: {
  title: string;
  heading: string;
  text: string;
  links: [string, string][];
}): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    `<title>${content.title}</title>`,
    `<style>${PAGE_STYLE}</style>`,
    '</head>',
    '<body>',
    `<div class="logo">${LOGO_SVG}</div>`,
    '<main>',
    `<h1>${content.heading}</h1>`,
    `<p>${content.text}</p>`,
    content.links.length === 0 ? '' : '<p class="actions">',
    ...content.links.map(
      ([label, href], index) =>
        `<a class="btn ${index === 0 ? 'primary' : 'secondary'}" href="${escapeHtml(href)}">${label}</a>`,
    ),
    content.links.length === 0 ? '' : '</p>',
    '</main>',
    '</body>',
    '</html>',
  ].join('');
}

/**
 * Renders the "no preview context" landing page returned when a request
 * hits the preview route but carries neither a fresh query param nor a
 * valid cookie, or carries a pass for another repository, site or branch.
 *
 * With no preview context the page must offer two routes out:
 *   - "Log in to edit" deep-link, preserving the requested pathname so
 *     the editor knows which page the user was trying to preview.
 *   - "Go to production" link pointing at the same path on the production
 *     domain. The middleware does not know the production hostname here
 *     (preview can run on a separate `previewDomain` or on the production
 *     host itself), so the link is rendered as a same-path relative URL
 *     and the user navigates from there.
 *
 * The page is wrapped with `x-robots-tag: noindex` so a leak of the URL
 * cannot get indexed.
 */
export function renderNoPreviewLanding(opts: { pathname: string; saasEndpoint: string; liveHref?: string }): Response {
  // The deep-link to the endpoint's editor preserves both the path the user
  // was trying to preview and the endpoint that issues the JWT.
  const loginUrl = new URL('/login', opts.saasEndpoint);
  loginUrl.searchParams.set('return', opts.pathname);
  const body = renderPage({
    title: 'Conloca preview',
    heading: 'This is a Conloca preview environment',
    text: 'To preview unreleased content you need to log in. Otherwise visit the production site.',
    links: [
      ['Log in to edit', loginUrl.toString()],
      ['Go to production', opts.liveHref ?? opts.pathname],
    ],
  });
  return new Response(body, { status: 200, headers: PAGE_HEADERS });
}

/**
 * The page a preview request gets when its draft could not be loaded (the
 * page-status call failed). Never the published page: under preview,
 * published bytes would pass for the draft. Retry reloads the page; Exit
 * leaves preview, since the visitor can't remove the HttpOnly cookie
 * themselves.
 */
export function renderPreviewUnavailable(opts: { retryHref: string; exitHref: string }): Response {
  const body = renderPage({
    title: 'Preview unavailable',
    heading: "Preview couldn't load the draft",
    text: 'The draft could not be fetched just now. Your published site is not affected.',
    links: [
      ['Retry', opts.retryHref],
      ['Exit preview', opts.exitHref],
    ],
  });
  return new Response(body, { status: 503, headers: PAGE_HEADERS });
}

/** Each ended link's words; the sharer's name arrives escaped. */
const SHARE_ENDED_COPY = {
  'grant-expired': (sharer) => ({
    heading: 'This preview link has expired',
    text: `Ask ${sharer || 'the person who shared it'} for a new link.`,
    link: 'View the live site',
  }),
  'grant-revoked': (sharer) => ({
    heading: 'This preview link was turned off',
    text: `${sharer || 'The person who shared it'} or a workspace admin turned it off.`,
    link: 'View the live site',
  }),
  'draft-published': () => ({
    heading: 'This draft was published',
    text: 'Its changes are on the live site now.',
    link: 'View live',
  }),
  'draft-discarded': () => ({
    heading: 'This draft was discarded',
    text: 'Its changes were thrown away, so there is nothing left to preview.',
    link: 'View the live site',
  }),
} satisfies Record<ShareEndedKind, (sharer: string) => { heading: string; text: string; link: string }>;

/**
 * The page a share viewer gets once the link no longer opens. Never the published page: under preview it would
 * pass for the draft. The one link leaves preview for the live page.
 */
export function renderShareEnded(kind: ShareEndedKind, opts: { sharedBy: string; liveHref: string }): Response {
  const copy = SHARE_ENDED_COPY[kind](escapeHtml(opts.sharedBy));
  const body = renderPage({
    title: copy.heading,
    heading: copy.heading,
    text: copy.text,
    links: [[copy.link, opts.liveHref]],
  });
  return new Response(body, { status: 410, headers: PAGE_HEADERS });
}

/**
 * Minimal HTML attribute/text escaper — enough to prevent a rendered
 * path from breaking out of an attribute or injecting markup. We do
 * not pull in a dependency for one helper.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

import { APIClientError, useCreateContent, useSitesConfig } from '@conloca/content-api-client';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { CreatePageData } from '../../types.js';
import { getUIConfig, inEditorFrame } from '../../ui-config.js';
import { releaseWindowText } from '../../unsaved-work.js';
import { contentFailureMessage } from '../../utils/content-failure.js';
import { editorWriteAccess } from '../../write-access.js';
import type { PageOpenHint } from '../editor/EditorBodySkeleton.js';
import { Button } from '../ui/index.js';
import { CreatePageDialog } from './CreatePageDialog.js';

interface CreatePageFlowProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  site: string;
  documentation?: boolean;
}

/** "New documentation page", for an editor who can write to a site with an external documentation folder. */
export function NewDocumentationPage({ site }: { site: string }) {
  const { data, isError } = useSitesConfig();
  const [open, setOpen] = useState(false);
  const offered = !isError && !!data?.sites?.[site]?.mdxPages;
  // A failed reread withdraws the offer, never a draft already open.
  if (!editorWriteAccess().writable || (!offered && !open)) return null;
  return (
    <>
      {offered && (
        <Button variant="secondary" onClick={() => setOpen(true)}>
          New documentation page
        </Button>
      )}
      <CreatePageFlow documentation open={open} onOpenChange={setOpen} site={site} />
    </>
  );
}

const createTemplateContent = (componentName: string) => [
  {
    type: componentName,
    props: {
      id: `${componentName}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    },
  },
];

/**
 * The create-page dialog together with what happens after Create: the page is created and its editor opens; a
 * refusal shows in the dialog, which stays open. Shared by the Dashboard, the Pages list and New documentation page,
 * so every create button behaves the same.
 */
export function CreatePageFlow({ open, onOpenChange, site, documentation }: CreatePageFlowProps) {
  const navigate = useNavigate();
  const createContent = useCreateContent();
  const { data: sites } = useSitesConfig();
  // Locally the integration's `locales` option wins over sites.json; in a frame the branch's own answer does.
  const answered = inEditorFrame() ? sites?.sites?.[site] : undefined;
  // An older host answers a failed reread without sites: the last languages stay, so the shown one does not change.
  const [siteConfig, setSiteConfig] = useState(answered);
  if (answered && answered !== siteConfig) setSiteConfig(answered);

  const handleCreatePage = async (data: CreatePageData) => {
    let failure: string;
    try {
      const config = getUIConfig();
      const templateConfig = data.format === 'puck' ? config.templates?.[data.template] : undefined;

      // Shared metadata. Description is only added when MDX picked it
      // up — Puck pages don't render it today, so the manifest stays
      // clean for them.
      const meta =
        data.format === 'mdx' && data.description
          ? { title: data.title, description: data.description }
          : { title: data.title };

      // Build a type-specific content payload. MDX pages send an empty
      // body — the editor opens to a blank canvas. Puck pages keep the
      // existing template-driven payload.
      const templateContent = templateConfig?.component ? createTemplateContent(templateConfig.component) : [];
      const result = await (data.format === 'mdx'
        ? createContent.mutateAsync({
            kind: 'page',
            site,
            collection: 'pages',
            type: 'mdx',
            mdxPageSource: data.mdxPageSource,
            meta,
            locales: {
              [data.locale]: {
                meta,
                pathname: data.path,
                // Empty body — backend stamps id/created/modified into
                // frontmatter automatically (see
                // filesystem-content-api.ts createContent, type === 'mdx'
                // branch).
                content: { mdx: '' },
              },
            },
          })
        : createContent.mutateAsync({
            kind: 'page',
            site,
            collection: 'pages',
            type: 'puck',
            meta,
            locales: {
              [data.locale]: {
                meta,
                pathname: data.path,
                content: {
                  puckData: {
                    root: {},
                    content: templateContent,
                    zones: {},
                  },
                },
              },
            },
          }));

      if (result.success && result.id) {
        // Navigate to the new page editor with the actual ID.
        // PageEditorWrapper dispatches by content.type so MDX pages
        // land on MdxPageEditor and Puck pages on the Puck canvas.
        const hint: PageOpenHint = { type: data.format === 'mdx' ? 'mdx' : 'puck', pathname: data.path };
        releaseWindowText();
        void navigate(`/pages/${result.id}`, { state: { page: hint } });
        return;
      }
      // Say why (a path taken since the check), not just "try again".
      failure = contentFailureMessage(result, 'Failed to create page. Please try again.');
    } catch (error) {
      console.error('Failed to create page:', error);
      // The content-API router answers a refusal, such as a path another page took since the check,
      // with an error status, which the client throws: say why, as for a refusal the result carries.
      failure = error instanceof APIClientError ? error.message : 'Failed to create page. Please try again.';
    }
    throw new Error(failure);
  };

  return (
    <CreatePageDialog
      documentation={documentation}
      open={open}
      onOpenChange={onOpenChange}
      onCreatePage={handleCreatePage}
      site={site}
      siteConfig={siteConfig}
    />
  );
}

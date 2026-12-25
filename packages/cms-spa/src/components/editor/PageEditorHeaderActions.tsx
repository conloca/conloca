import {
  Button,
  EyeIcon,
  IconButton,
  MoonStarIcon,
  Settings01Icon,
  Spinner,
  Sun01Icon,
  Tooltip,
  X01Icon,
} from '@conloca/ui';
import type { PageRef } from '../../draft-tools.js';
import { useCanvasTheme } from '../../hooks/useCanvasTheme.js';
import type { FrameLiveDoc } from '../../live/doc-channel.js';
import type { SaveState } from '../../types.js';
import { getUIConfig } from '../../ui-config.js';
import { PageDraftMenu } from '../conflicts/PageDraftMenu.js';
import { PeerAvatars } from '../conflicts/PeerAvatars.js';
import { SaveButton, SaveStatusSlot } from './EditorHeader.js';
import { LocaleSelector } from './LocaleSelector.js';

function CanvasThemeToggle() {
  const { canvasTheme, toggleCanvasTheme } = useCanvasTheme();
  const Icon = canvasTheme === 'dark' ? MoonStarIcon : Sun01Icon;
  const next = canvasTheme === 'dark' ? 'light' : 'dark';
  return (
    <IconButton
      tooltipSide="bottom"
      icon={Icon}
      onClick={toggleCanvasTheme}
      label={`Canvas theme: ${canvasTheme} (click for ${next})`}
    />
  );
}

interface PageEditorHeaderActionsProps {
  onPublish?: () => void;
  onPreview: () => void;
  /**
   * Plain-English reason the site cannot show a preview. When set,
   * the control is disabled and carries the reason — a disabled button that
   * says why beats a hidden one, and both beat a link that 404s.
   */
  previewDisabledReason?: string;
  /** A preview request is in flight: the control shows it is working and the editor ignores further clicks. */
  previewPending?: boolean;
  currentLocale: string;
  availableLocales: string[];
  onLocaleChange?: (locale: string) => void;
  /** Without `onSave` there is no Save button: a page edited live, or one that saves by itself and shows its state. */
  saveState?: SaveState;
  isDirty?: boolean;
  onSave?: () => void;
  onOpenMetadata: () => void;
  onBack: () => void;
  /** With the host's draft tools: the page the page draft menu acts on. */
  draftPage?: PageRef | null;
  /** The page's title, naming it in its recent versions. */
  draftLabel?: string;
  /** The page's live replica: its header shows who else is on it. */
  live?: Pick<FrameLiveDoc, 'docKey' | 'user'>;
}

/** PageEditor keeps preview clicks actionable so an unavailable preview can explain how to recover. */
export function PagePreviewButton({
  onPreview,
  previewDisabledReason,
  previewPending,
}: Pick<PageEditorHeaderActionsProps, 'onPreview' | 'previewDisabledReason' | 'previewPending'>) {
  return (
    // Always wrapped, so the button keeps its element (and focus) as the reason comes and goes.
    <Tooltip content={previewDisabledReason ?? ''} side="bottom" multiline>
      <Button
        variant="secondary"
        onClick={onPreview}
        // NOT the `disabled` attribute: that suppresses onClick, so the
        // handler's explanation would never fire, and a disabled control
        // takes no focus, so its tooltip could not be reached by keyboard.
        // `aria-disabled` keeps the semantics for screen readers while the
        // click still surfaces WHY.
        aria-disabled={previewDisabledReason !== undefined}
        aria-label={previewDisabledReason === undefined ? 'Preview' : `Preview unavailable. ${previewDisabledReason}`}
        // A request in flight keeps the label and the click (the editor ignores it): the person sees that
        // the click registered instead of wondering whether to press again.
        aria-busy={previewPending}
        className={previewPending ? 'cursor-progress' : undefined}
        data-testid="preview-button"
      >
        {previewPending ? <Spinner decorative /> : <EyeIcon />}
        Preview
      </Button>
    </Tooltip>
  );
}

export function PageEditorHeaderActions({
  onPublish,
  onPreview,
  previewDisabledReason,
  previewPending = false,
  currentLocale,
  availableLocales,
  onLocaleChange,
  saveState,
  isDirty,
  onSave,
  onOpenMetadata,
  onBack,
  draftPage,
  draftLabel,
  live,
}: PageEditorHeaderActionsProps) {
  const hidden = getUIConfig().hideEditorSave === true;
  const save = hidden ? undefined : onSave;
  const status = saveState ?? (save && 'idle');
  return (
    <div className="flex items-center gap-2">
      {status && !hidden && <SaveStatusSlot saveState={status} />}
      <LocaleSelector
        currentLocale={currentLocale}
        availableLocales={availableLocales}
        onChange={onLocaleChange || (() => {})}
      />
      <CanvasThemeToggle />
      <PagePreviewButton
        onPreview={onPreview}
        previewDisabledReason={previewDisabledReason}
        previewPending={previewPending}
      />
      {save && <SaveButton saveState={saveState ?? 'idle'} isDirty={isDirty === true} onSave={save} />}
      {onPublish && (
        <Button onClick={onPublish} aria-label="Publish">
          Publish
        </Button>
      )}
      {live && <PeerAvatars live={live} />}
      <IconButton tooltipSide="bottom" icon={Settings01Icon} onClick={onOpenMetadata} label="Page settings" />
      {draftPage && <PageDraftMenu page={draftPage} label={draftLabel ?? draftPage.id} />}
      <IconButton tooltipSide="bottom" icon={X01Icon} onClick={onBack} label="Exit editor" />
    </div>
  );
}

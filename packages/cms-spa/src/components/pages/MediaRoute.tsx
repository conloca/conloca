import { editorModules, useEditorModule } from '../editor/editor-modules.js';
import { useMediaFolder } from './useMediaFolder.js';

export function MediaRoute() {
  const module = useEditorModule(editorModules.mediaPage());
  const folder = useMediaFolder();
  return module ? <module.MediaPageContent {...folder} /> : <p role="status">Loading media…</p>;
}

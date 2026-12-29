import {
  DEFAULT_MAX_FILE_SIZE,
  IMAGE_EXTENSION_MIME,
  useImportAssetUrl,
  useUploadAsset,
} from '@conloca/content-api-client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadFailureMessage } from '../components/editor/load-failure-message.js';
import { prepareImageUpload } from '../media/prepare-image-upload.js';
import { useUnsavedWork } from '../unsaved-work.js';
import { buildUploadFormData } from './useUpload.js';

/**
 * The `accept` attribute for the media file pickers, derived from the allowlist
 * the upload backends enforce so the dialog never greys out a type they accept.
 * De-duplicated because several extensions share one content type (jpg/jpeg).
 */
export const ACCEPTED_TYPES = [...new Set(Object.values(IMAGE_EXTENSION_MIME))].join(',');

/** A host may refuse calls past a few dozen at once, and the editor's other requests need room among them. */
const UPLOADS_AT_ONCE = 4;

/** Why an upload or import failed, as the person reads it. Without an answer the picture may be stored all the same. */
export function uploadFailure(reason: Error): string {
  return loadFailureMessage(reason.message) === reason.message
    ? reason.message
    : 'No answer arrived. Check the media list before you try again.';
}

export interface UploadProgress {
  total: number;
  completed: number;
  /** For each file that failed, a line that names it and says why. */
  failed: string[];
  inProgress: boolean;
}

interface UseUploadFlowOptions {
  folder: string;
  /** Called once an upload or import has stored something. */
  onUploadComplete?: () => void;
  /** Called when nothing is left to read or keep: every file is stored and no typed text remains (e.g. onClose). */
  onSuccess?: () => void;
}

export interface UseUploadFlowReturn {
  // State
  altText: string;
  setAltText: (v: string) => void;
  pendingFile: File | null;
  activeTab: 'file' | 'url';
  setActiveTab: (tab: 'file' | 'url') => void;
  importUrl: string;
  setImportUrl: (v: string) => void;
  uploadProgress: UploadProgress | null;
  previewUrl: string | null;
  // Derived
  isUploading: boolean;
  error: Error | null;
  /** The picked file was refused in the browser (wrong type, too large to shrink): it cannot be uploaded as it is. */
  refused: boolean;
  uploadMutationIsPending: boolean;
  importMutationIsPending: boolean;
  // Handlers
  handleFiles: (files: ArrayLike<File>) => void;
  handleUpload: () => Promise<void>;
  handleImportUrl: () => void;
  handleCancel: () => void;
  /** Reset all hook state to initial values */
  reset: () => void;
}

export function useUploadFlow({ folder, onUploadComplete, onSuccess }: UseUploadFlowOptions): UseUploadFlowReturn {
  const [altText, setAltText] = useState('');
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [activeTab, setActiveTab] = useState<'file' | 'url'>('file');
  const [importUrl, setImportUrl] = useState('');
  const holdsText = altText !== '' || importUrl !== '';
  useUnsavedWork(holdsText, true);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  /** A file refused in the browser, before any request. */
  const [processingError, setProcessingError] = useState<Error | null>(null);
  /** True while a picked photo is shrunk, so a second click cannot send it twice. */
  const [isPreparing, setIsPreparing] = useState(false);

  const uploadMutation = useUploadAsset({ networkMode: 'always' });
  const importMutation = useImportAssetUrl();
  const { reset: resetUpload } = uploadMutation;
  const { reset: resetImport } = importMutation;

  const previewUrl = useMemo(() => {
    if (!pendingFile) return null;
    return URL.createObjectURL(pendingFile);
  }, [pendingFile]);

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const isUploading =
    isPreparing || uploadMutation.isPending || importMutation.isPending || (uploadProgress?.inProgress ?? false);
  // A batch names each file that failed; its last failure is not said twice.
  const error = uploadProgress ? null : processingError || uploadMutation.error || importMutation.error;

  /** Forgets how the last upload or import went, so none of it shows beside the next. */
  const forgetOutcome = useCallback(() => {
    setUploadProgress(null);
    setProcessingError(null);
    resetUpload();
    resetImport();
  }, [resetUpload, resetImport]);

  const reset = useCallback(() => {
    setPendingFile(null);
    setAltText('');
    setImportUrl('');
    setActiveTab('file');
    forgetOutcome();
  }, [forgetOutcome]);

  // Shown for a moment once every file is stored, then closed. A failure, typed text or a next file keeps it open.
  const finished = uploadProgress !== null && !uploadProgress.inProgress && uploadProgress.failed.length === 0;
  useEffect(() => {
    if (!finished || holdsText) return undefined;
    const timer = setTimeout(() => onSuccess?.(), 2000);
    return () => clearTimeout(timer);
  }, [finished, holdsText, onSuccess]);

  /** Uploads several files a few at a time, without asking for their alt text. */
  const uploadBatch = async (files: ArrayLike<File>) => {
    const progress: UploadProgress = { total: files.length, completed: 0, failed: [], inProgress: true };
    setUploadProgress(progress);
    // One file decoded at a time: decoding many camera photos at once can exhaust a phone's memory.
    let decoding: Promise<unknown> = Promise.resolve();
    const waiting = Array.from(files).values();
    const uploadWaiting = async () => {
      // Shared by the lanes: each takes the next file nobody has.
      for (const file of waiting) {
        const preparing = decoding.then(() => prepareImageUpload(file, DEFAULT_MAX_FILE_SIZE));
        decoding = preparing.catch(() => undefined);
        try {
          // oxlint-disable-next-line no-await-in-loop -- a lane has one file on its way at a time.
          await uploadMutation.mutateAsync(buildUploadFormData(await preparing, undefined, folder));
          progress.completed += 1;
        } catch (reason) {
          const why = uploadFailure(reason instanceof Error ? reason : new Error(String(reason)));
          progress.failed.push(why.includes(file.name) ? why : `${file.name}: ${why}`);
        }
        setUploadProgress({ ...progress });
      }
    };
    await Promise.all(Array.from({ length: UPLOADS_AT_ONCE }, uploadWaiting));
    setUploadProgress({ ...progress, inProgress: false });
    if (progress.completed > 0) onUploadComplete?.();
  };

  const handleFiles = (files: ArrayLike<File>) => {
    if (isUploading) return;
    forgetOutcome();
    if (files.length === 1) setPendingFile(files[0]);
    // Never rejects: each file's failure is counted.
    else void uploadBatch(files);
  };

  const handleUpload = async () => {
    if (!pendingFile || isUploading) return;

    forgetOutcome();
    setIsPreparing(true);
    let file: File;
    try {
      file = await prepareImageUpload(pendingFile, DEFAULT_MAX_FILE_SIZE);
    } catch (reason) {
      setProcessingError(reason instanceof Error ? reason : new Error(String(reason)));
      return;
    } finally {
      setIsPreparing(false);
    }
    const formData = buildUploadFormData(file, altText || undefined, folder);
    uploadMutation.mutate(formData, {
      onSuccess: () => {
        // Reset shared state
        setPendingFile(null);
        setAltText('');
        onUploadComplete?.();
        // An address typed under From URL waits for its own import.
        if (importUrl === '') onSuccess?.();
        else setUploadProgress({ total: 1, completed: 1, failed: [], inProgress: false });
      },
    });
  };

  const handleImportUrl = () => {
    if (!importUrl.trim()) return;

    forgetOutcome();
    importMutation.mutate(
      { url: importUrl.trim(), alt: altText || undefined, folder },
      {
        onSuccess: () => {
          // Reset shared state
          setImportUrl('');
          setAltText('');
          onUploadComplete?.();
          onSuccess?.();
        },
      },
    );
  };

  const handleCancel = () => {
    setPendingFile(null);
    setAltText('');
    forgetOutcome();
  };

  return {
    altText,
    setAltText,
    pendingFile,
    activeTab,
    setActiveTab,
    importUrl,
    setImportUrl,
    uploadProgress,
    previewUrl,
    isUploading,
    error,
    refused: pendingFile !== null && processingError !== null,
    uploadMutationIsPending: uploadMutation.isPending,
    importMutationIsPending: importMutation.isPending,
    handleFiles,
    handleUpload,
    handleImportUrl,
    handleCancel,
    reset,
  };
}

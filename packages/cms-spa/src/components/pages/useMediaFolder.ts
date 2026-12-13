import type { FolderListing } from '@conloca/content-api-client';
import type { UseQueryResult } from '@tanstack/react-query';
import { useState } from 'react';
import { useAssetFolders } from '../../hooks/index.js';

export interface MediaFolder {
  currentFolder: string;
  setCurrentFolder: (folder: string) => void;
  folderListing: UseQueryResult<FolderListing>;
}

export function useMediaFolder(): MediaFolder {
  const [currentFolder, setCurrentFolder] = useState('/');
  const folderListing = useAssetFolders(currentFolder);
  return { currentFolder, setCurrentFolder, folderListing };
}

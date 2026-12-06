import { AvatarStack } from '@conloca/ui';
import { useMemo } from 'react';
import type { FrameLiveDoc } from '../../live/doc-channel.js';
import type { PresencePeer } from '../../live/messages.js';
import { usePresencePeers } from '../../live/use-live.js';

/** One peer per person: a teammate in two tabs is one avatar, and the user's own other tabs are none. */
export function peoplePresent(peers: PresencePeer[], selfId: string): PresencePeer[] {
  const people = new Map<string, PresencePeer>();
  for (const peer of peers) if (peer.user.id !== selfId && !people.has(peer.user.id)) people.set(peer.user.id, peer);
  return [...people.values()];
}

/** The other people on the open page, from the same presence the block outlines use; past four collapse into "+N". */
export function PeerAvatars({ live }: { live: Pick<FrameLiveDoc, 'docKey' | 'user'> }) {
  const peers = usePresencePeers(live.docKey);
  const people = useMemo(() => peoplePresent(peers, live.user.id), [peers, live.user.id]);
  if (people.length === 0) return null;
  return (
    <AvatarStack
      label="People on this page"
      people={people.map((peer) => ({ id: peer.user.id, name: peer.user.name }))}
    />
  );
}

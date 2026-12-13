import {useCallback, useLayoutEffect, useMemo, useRef, type Dispatch} from 'react';
import type {PrivateTemplateDirectory} from '../../services/composition/templates/private-directory';
import type {EditorAction, EditorState} from './editor-reducer';

/** Each transition invalidates callbacks holding pixels from a previous canvas, including public → private → public. */
export function useArtworkAccess(state: EditorState, dispatch: Dispatch<EditorAction>, directory: PrivateTemplateDirectory) {
  const artwork = state.privateArtwork;
  const lease = useMemo(() => ({artwork}), [artwork]);
  const current = useRef<typeof lease | null>(lease);
  useLayoutEffect(() => {
    current.current = lease;
    return () => {current.current = null;};
  }, [lease]);

  useLayoutEffect(() => {
    if (artwork && !directory.contains(artwork.entry)) dispatch({type:'REVOKE_PRIVATE_ARTWORK'});
  }, [artwork, directory, directory.entries, dispatch]);

  const canCache = useCallback(() => current.current === lease && !artwork, [artwork, lease]);
  const authorize = useCallback(async () => {
    if (current.current !== lease) return false;
    if (!artwork) return true;
    return await directory.authorize(artwork.entry) && current.current === lease;
  }, [artwork, directory, lease]);
  return {publicDocument:artwork?.publicHistory.present ?? state.history.present, canCache, authorize};
}


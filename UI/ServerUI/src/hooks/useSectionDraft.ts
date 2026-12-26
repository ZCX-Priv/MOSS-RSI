// UI/ServerUI/src/hooks/useSectionDraft.ts
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useToast } from '../components/ui/Toast';
import type { ConfigPatch } from '../types/api';

export interface SectionDraftState<T> {
  draft: T;
  setDraft: (updater: T | ((prev: T) => T)) => void;
  dirty: boolean;
  saving: boolean;
  save: () => Promise<boolean>;
  reset: () => void;
}

interface SectionDraftOptions {
  onDirtyChange?: (dirty: boolean) => void;
}

export function useSectionDraft<T>(
  source: T,
  buildPatch: (draft: T) => ConfigPatch,
  savePatch: (patch: ConfigPatch) => Promise<unknown>,
  options: SectionDraftOptions = {},
): SectionDraftState<T> {
  const toast = useToast();
  const [draft, setDraftState] = useState<T>(source);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraftState(source);
  }, [source]);

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(source), [draft, source]);
  const onDirtyChangeRef = useRef(options.onDirtyChange);
  onDirtyChangeRef.current = options.onDirtyChange;

  useEffect(() => {
    onDirtyChangeRef.current?.(dirty);
  }, [dirty]);

  const setDraft = useCallback((updater: T | ((prev: T) => T)) => {
    setDraftState((prev) =>
      typeof updater === 'function' ? (updater as (previous: T) => T)(prev) : updater,
    );
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    try {
      const patch = buildPatch(draft);
      await savePatch(patch);
      toast.success('设置已保存');
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存设置失败');
      return false;
    } finally {
      setSaving(false);
    }
  }, [buildPatch, draft, savePatch, saving, toast]);

  const reset = useCallback(() => {
    setDraftState(source);
  }, [source]);

  return { draft, setDraft, dirty, saving, save, reset };
}

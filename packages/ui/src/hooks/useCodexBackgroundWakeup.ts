import React from 'react';
import { loadDesktopSettings, updateDesktopSettings } from '@/lib/persistence';
import { getRuntimeKey } from '@/lib/runtime-switch';

export const useCodexBackgroundWakeup = () => {
  const runtimeKey = getRuntimeKey();
  const [enabled, setEnabled] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState(false);
  const [saving, setSaving] = React.useState<{ key: string; token: number } | null>(null);
  const mounted = React.useRef(true);
  const revision = React.useRef(0);
  const saveSequence = React.useRef(0);

  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = React.useCallback(async () => {
    const request = ++revision.current;
    setLoading(true);
    setError(false);
    try {
      const settings = await loadDesktopSettings();
      if (!mounted.current || getRuntimeKey() !== runtimeKey || revision.current !== request) return;
      if (!settings) {
        setError(true);
        return;
      }
      setEnabled(settings.codexBackgroundWakeupEnabled === true);
    } catch {
      if (mounted.current && getRuntimeKey() === runtimeKey && revision.current === request) setError(true);
    } finally {
      if (mounted.current && getRuntimeKey() === runtimeKey && revision.current === request) setLoading(false);
    }
  }, [runtimeKey]);

  React.useEffect(() => { void load(); }, [load]);

  const toggle = React.useCallback(async (next: boolean) => {
    const previous = enabled;
    const request = ++revision.current;
    const token = ++saveSequence.current;
    setEnabled(next);
    setSaving({ key: runtimeKey, token });
    setError(false);
    try {
      const result = await updateDesktopSettings({ codexBackgroundWakeupEnabled: next });
      if (!result.ok && mounted.current && getRuntimeKey() === runtimeKey && revision.current === request) {
        setEnabled(previous);
      }
    } catch {
      if (mounted.current && getRuntimeKey() === runtimeKey && revision.current === request) {
        setEnabled(previous);
      }
    } finally {
      if (mounted.current) {
        setSaving((current) => (current?.token === token ? null : current));
      }
    }
  }, [enabled, runtimeKey]);

  return {
    enabled,
    loading,
    error,
    saving: saving?.key === runtimeKey,
    reload: load,
    toggle,
  };
};

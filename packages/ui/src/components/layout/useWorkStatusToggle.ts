import { useKeybind } from '@/hooks/useKeybind';
import { useUIStore } from '@/stores/useUIStore';

export function useWorkStatusToggle(available: boolean) {
  useKeybind('toggle_work_status', () => {
    if (!available) return false;
    const ui = useUIStore.getState();
    ui.setWorkStatusOverlayOpen(!ui.workStatusOverlayOpen);
  });
}

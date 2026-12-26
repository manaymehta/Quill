import { useEffect } from 'react';
import { attachHorizontalWheel } from '../utils/horizontalWheel';

// Vertical mouse-wheel scrolls a horizontal strip sideways; see utils/horizontalWheel.js.
export const useHorizontalWheel = (ref, enabled = true) => {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return undefined;
    const controller = attachHorizontalWheel(el);
    return () => controller.destroy();
  }, [ref, enabled]);
};

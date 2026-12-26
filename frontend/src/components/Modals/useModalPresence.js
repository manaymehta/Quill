import { useEffect, useRef, useState } from 'react';

// The overlay's fade is the longer half of the exit (150ms; the card settles at 140ms), so the
// dialog stays mounted that long for the reverse keyframes in index.css to finish before React
// removes it.
export const MODAL_EXIT_MS = 150;

export const useModalPresence = (isOpen) => {
  const [mounted, setMounted] = useState(isOpen);
  const [closing, setClosing] = useState(false);
  const exitTimerRef = useRef(null);

  // Opening is applied during this same render. Doing it in an effect would commit the page without
  // the dialog first and mount it one frame later, which is exactly the start-up delay this hook is
  // meant to avoid. Reopening mid-exit also cancels the fade-out here.
  if (isOpen && !mounted) {
    setMounted(true);
  }
  if (isOpen && closing) {
    setClosing(false);
  }

  useEffect(() => {
    clearTimeout(exitTimerRef.current);

    if (isOpen || !mounted) return;

    // eslint-disable-next-line react-hooks/set-state-in-effect -- starts the exit keyframes before unmounting
    setClosing(true);
    exitTimerRef.current = setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, MODAL_EXIT_MS);

    return () => clearTimeout(exitTimerRef.current);
  }, [isOpen, mounted]);

  return { mounted, closing };
};

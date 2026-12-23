'use client';
import { useEffect, useRef, useCallback } from 'react';

export function useListPosition(editing: boolean, loading: boolean) {
  const position = useRef<number | null>(null);
  useEffect(() => {
    if (editing || loading || position.current === null) return;
    const frame = requestAnimationFrame(() => {
      if (position.current !== null)
        window.scrollTo({ top: position.current, behavior: 'instant' });
      position.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [editing, loading]);
  return useCallback(() => {
    position.current = window.scrollY;
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);
}

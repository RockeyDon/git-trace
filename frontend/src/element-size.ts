import { useLayoutEffect, useRef, useState } from 'react';

export function useElementSize<T extends HTMLElement = HTMLDivElement>(enabled = true) {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    function measure() {
      if (!element) return;
      const width = element.clientWidth;
      const height = element.clientHeight;
      setSize((previous) => previous.width === width && previous.height === height ? previous : { width, height });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled]);
  return [ref, size] as const;
}

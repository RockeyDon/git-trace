import { useState } from 'react';
import { useElementSize } from '../../shared/element-size';

const splitSize = 6;

export function useSplit(axis: 'x' | 'y', initial: number, firstMin: number, secondMin: number, enabled = true) {
  const [ref, size] = useElementSize(enabled);
  const [ratio, setRatio] = useState(initial);
  const total = Math.max(0, (axis === 'x' ? size.width : size.height) - splitSize);
  const min = Math.min(firstMin, Math.floor(total / 2));
  const max = Math.max(min, total - Math.min(secondMin, Math.floor(total / 2)));
  const value = Math.max(min, Math.min(max, Math.round(total * ratio)));
  return {
    ref,
    dimension: total > 0 ? `${value}px` : `${initial * 100}%`,
    handle: { axis, min, max, value, onChange: (next: number) => { if (total > 0) setRatio(next / total); } },
  };
}

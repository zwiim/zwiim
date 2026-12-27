import { useLayoutEffect, useState, type RefObject } from "react";

/** Whether `box` is narrower than `room` pixels, as it is resized. True until it is measured. */
export function useNarrow(box: RefObject<HTMLElement | null>, room: number): boolean {
  const [narrow, setNarrow] = useState(true);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const measure = () => setNarrow(node.getBoundingClientRect().width < room);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, [box, room]);
  return narrow;
}

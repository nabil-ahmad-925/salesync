'use client';
import { KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors, type KeyboardCoordinateGetter } from '@dnd-kit/core';

/** Mouse: drag at once. Touch: hold for a moment first, so a swipe still scrolls. Keyboard: Space picks up and drops, Enter opens. */
export function useDragSensors(coordinateGetter?: KeyboardCoordinateGetter) {
  return useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, { keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space'] }, ...(coordinateGetter ? { coordinateGetter } : {}) }),
  );
}
export const columnSteps: KeyboardCoordinateGetter = (e, { currentCoordinates: c, context }) => {
  const width = [...context.droppableRects.values()][0]?.width ?? 280;
  if (e.code === 'ArrowRight') return { ...c, x: c.x + width }; if (e.code === 'ArrowLeft') return { ...c, x: c.x - width };
  if (e.code === 'ArrowDown') return { ...c, y: c.y + 60 }; if (e.code === 'ArrowUp') return { ...c, y: c.y - 60 };
  return undefined;
};
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
export const noDrag = { onPointerDown: stop, onMouseDown: stop, onTouchStart: stop, onKeyDown: stop };

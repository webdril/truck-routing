/**
 * The slider's live hour, outside React. The slider writes it; the map reads it on the next
 * animation frame. Dragging therefore re-renders neither the route list nor the map component.
 */
export class HourChannel {
  value = 0;
  private listeners = new Set<() => void>();

  set(hour: number) {
    this.value = hour;
    this.listeners.forEach((f) => f());
  }

  subscribe(f: () => void) {
    this.listeners.add(f);
    return () => {
      this.listeners.delete(f);
    };
  }
}

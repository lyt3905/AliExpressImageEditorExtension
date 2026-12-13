/** Return true when this event belongs to the canvas history. */
export function handleHistoryShortcut(event: KeyboardEvent, undo: () => void, redo: () => void): boolean {
  if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey) ||
      event.key.toLowerCase() !== 'z') return false;

  const target = event.target;
  if (target instanceof Element) {
    const editable = target.closest('[contenteditable]');
    if (target.closest('textarea,select,[role="textbox"]') ||
        (editable && editable.getAttribute('contenteditable')?.toLowerCase() !== 'false')) return false;
    if (target instanceof HTMLInputElement &&
        !['checkbox', 'radio', 'range', 'button', 'color', 'file'].includes(target.type)) return false;
  }

  event.preventDefault();
  if (event.shiftKey) redo();
  else undo();
  return true;
}

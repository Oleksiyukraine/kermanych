// Whether the keyboard is in a text field, for the window's shortcuts and for whatever would
// move the focus by itself.

export function isField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable === true);
}

/**
 * The operator is typing, so a window shortcut must leave the key alone. An empty session
 * composer does not count: opening a session puts the caret there by itself, which would switch
 * off every shortcut until the operator clicked elsewhere.
 */
export function isTyping(target: EventTarget | null): boolean {
  if (!isField(target)) return false;
  const el = target as HTMLElement;
  return !(el.classList.contains('k-composer__field') && (el as HTMLTextAreaElement).value === '');
}

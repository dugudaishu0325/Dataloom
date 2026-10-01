// js/components/dataCardEvents.js
//
// Single source of truth for data-card pointer / click interactions:
//   - long press anywhere on a data card to enter multi-select mode
//   - long press on an ALREADY-selected card while in select mode to
//     lift the multi-selection into a drag session (handled by the
//     caller via onChange({ type: 'lift-drag', id }))
//   - short tap on a data card to either open the detail page or toggle
//     selection (depending on the current selection mode)
//   - tap directly on the checkbox to toggle selection without entering
//     select mode (a small convenience that also avoids fighting with
//     the native checkbox click default)
//
// All listeners are attached to a single container element via event
// delegation. The page state and side effects (entering select mode,
// toggling selection, navigating to detail, lifting a drag) live outside
// this module; we surface them through onChange. This keeps the component
// side-effect free, easy to test, and reusable for future list pages.
//
// Why delegation instead of per-card listeners?
//   - avoids listener accumulation across re-renders
//   - no need to call "destroy then re-bind" on each list rebuild
//   - works seamlessly with the existing "innerHTML = renderListItems()"
//     pattern in dataList.js
//
// Why is long-press tracked via pointerdown → timer → pointerup?
//   - we intentionally do NOT call preventDefault on pointerdown, so the
//     native click event still fires for short taps. This is the fix for
//     the bug where tapping a card in select mode was silently ignored.

const LONG_PRESS_MS = 500;

/**
 * Bind data-card interactions on a container element.
 *
 * @param {HTMLElement} container  The list root (e.g. #data-list).
 * @param {object} opts
 * @param {object} opts.state
 * @param {() => boolean} opts.state.selectMode   whether select mode is on
 * @param {(id: number) => boolean} opts.state.isSelected
 * @param {({ type, id }) => void} opts.onChange
 *        type: 'enter-select' | 'toggle' | 'open' | 'lift-drag'
 *        id:   number (data card id)
 * @returns {{ destroy: () => void }}
 */
export function bindDataCardEvents(container, { state, onChange }) {
  if (!container) return { destroy: () => {} };

  // Long-press tracking is keyed by the originating pointerdown so a
  // pointer that drifts onto a different element doesn't accidentally
  // trigger or cancel the press.
  let activePress = null;

  // The browser fires a synthetic click event after every pointerup on
  // the primary pointer. When a long-press fires `enter-select`, that
  // trailing click would otherwise hit the `state.selectMode()` branch
  // and toggle the just-selected card off. We stash the most recent
  // long-press (card id + timestamp) and have onClick swallow any
  // click that arrives within a short window afterwards.
  let lastLongPress = { id: null, at: 0 };

  function onPointerDown(e) {
    // Clear a stale long-press marker once we're comfortably past the
    // window in which a trailing click could still be queued.
    if (lastLongPress.id !== null && Date.now() - lastLongPress.at > 800) {
      lastLongPress.id = null;
    }
    const card = e.target.closest('.data-card:not(.is-folder)');
    if (!card) return;
    // Ignore presses that originate on the checkbox label — those are
    // explicit toggle gestures and are handled in onClick below.
    if (e.target.closest('[data-action="select"]')) return;
    const id = Number(card.dataset.id);
    if (!Number.isFinite(id)) return;

    const startedAt = Date.now();
    const startX = e.clientX;
    const startY = e.clientY;
    // Track whether the pointer drifted far enough to abort the press.
    const cancelOnMove = () => {
      const dx = (currentX != null ? currentX : startX) - startX;
      const dy = (currentY != null ? currentY : startY) - startY;
      if ((dx * dx + dy * dy) > (DRAG_MOVE_THRESHOLD_PX * DRAG_MOVE_THRESHOLD_PX)) {
        if (activePress) {
          clearTimeout(activePress.timer);
          activePress = null;
        }
        card.removeEventListener('pointermove', onMoveDuringPress);
      }
    };
    let currentX = startX;
    let currentY = startY;
    function onMoveDuringPress(ev) {
      currentX = ev.clientX;
      currentY = ev.clientY;
      cancelOnMove();
    }
    card.addEventListener('pointermove', onMoveDuringPress);

    const timer = setTimeout(() => {
      card.removeEventListener('pointermove', onMoveDuringPress);
      // Mark the press as consumed so pointerup / click do not also fire
      // and open the detail page.
      if (activePress) activePress.consumed = true;

      // If we're already in select mode AND the pressed card is one of
      // the currently-selected cards, lift the entire payload into a
      // drag session. Otherwise we just entered select mode.
      const alreadySelected = state.selectMode()
        && typeof state.isSelected === 'function'
        && state.isSelected(id);
      lastLongPress = { id, at: Date.now(), lift: !!alreadySelected };
      onChange({ type: alreadySelected ? 'lift-drag' : 'enter-select', id });

      // Clear the lift marker after the synthetic click window so a
      // subsequent unrelated click on the same card behaves normally.
      setTimeout(() => {
        if (lastLongPress.id === id && lastLongPress.lift) {
          lastLongPress = { id: null, at: 0, lift: false };
        }
      }, 800);
    }, LONG_PRESS_MS);

    activePress = { id, timer, consumed: false, startedAt, startX, startY, card };
  }

  function onPointerUp(e) {
    const press = activePress;
    activePress = null;
    if (!press) return;
    clearTimeout(press.timer);
    // If long-press already fired, swallow this short-tap to avoid an
    // immediate second toggle / open.
    if (press.consumed) return;
    // Treat as cancel if pointer left the card entirely.
    const card = e.target.closest('.data-card:not(.is-folder)');
    if (!card || Number(card.dataset.id) !== press.id) return;
  }

  function onPointerCancel() {
    if (!activePress) return;
    clearTimeout(activePress.timer);
    activePress = null;
  }

  function onClick(e) {
    const card = e.target.closest('.data-card:not(.is-folder)');
    if (!card) return;
    const id = Number(card.dataset.id);
    if (!Number.isFinite(id)) return;

    // Swallow the synthetic click that follows a long-press: the press
    // already entered select mode and toggled this card on, and a second
    // toggle here would just deselect it again.
    if (lastLongPress.id === id && Date.now() - lastLongPress.at < 600) {
      return;
    }

    // If we just lifted into a drag session, swallow the synthetic click
    // so the card doesn't get toggled off underneath the dragging pointer.
    if (lastLongPress.id === id && lastLongPress.lift) {
      return;
    }

    // Tap on the visible checkbox area: toggle directly. This is the
    // explicit "use the checkbox" gesture and is independent of the
    // select-mode flag.
    if (e.target.closest('[data-action="select"]')) {
      onChange({ type: 'toggle', id });
      e.stopPropagation();
      return;
    }

    if (state.selectMode()) {
      onChange({ type: 'toggle', id });
      e.stopPropagation();
      return;
    }

    // Default gesture: open detail. Only when the user tapped the card
    // body, not the checkbox.
    const openTarget = e.target.closest('[data-action="open"]');
    if (openTarget) {
      onChange({ type: 'open', id });
      e.stopPropagation();
    }
  }

  container.addEventListener('pointerdown', onPointerDown);
  container.addEventListener('pointerup', onPointerUp);
  container.addEventListener('pointercancel', onPointerCancel);
  container.addEventListener('click', onClick);

  function destroy() {
    container.removeEventListener('pointerdown', onPointerDown);
    container.removeEventListener('pointerup', onPointerUp);
    container.removeEventListener('pointercancel', onPointerCancel);
    container.removeEventListener('click', onClick);
    if (activePress) {
      clearTimeout(activePress.timer);
      activePress = null;
    }
  }

  return { destroy };
}

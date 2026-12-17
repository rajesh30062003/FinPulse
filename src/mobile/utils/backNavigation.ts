export interface BackCoordinatorHistory {
  readonly state: any;
  pushState: (data: any, unused: string, url?: string | URL | null) => void;
  go: (delta?: number) => void;
}

export interface BackCoordinatorDeps {
  history?: BackCoordinatorHistory | null;
  addListener?: (type: string, listener: (event: any) => void) => void;
  removeListener?: (type: string, listener: (event: any) => void) => void;
  scheduleTask?: (cb: () => void) => void;
}

interface OverlayEntry {
  id: string;
  onBack: () => void;
}

/**
 * Deterministic LIFO coordinator for Android hardware back (via browser history popstate),
 * Escape key dismissal, and non-home tab fallback.
 *
 * Reconciles synthetic `history` entries in a microtask so chained modal transitions
 * (e.g. closing TransactionDetailSheet while opening TransactionFormSheet) and
 * programmatic closes do not race async `popstate` events against React tab state.
 */
export function createMobileBackCoordinator(deps?: BackCoordinatorDeps) {
  const historyObj: BackCoordinatorHistory | null =
    deps?.history !== undefined
      ? deps.history
      : typeof window !== 'undefined'
      ? window.history
      : null;

  const addListener =
    deps?.addListener ??
    ((type: string, listener: (event: any) => void) => {
      if (typeof window !== 'undefined') {
        window.addEventListener(type, listener);
      }
    });

  const removeListener =
    deps?.removeListener ??
    ((type: string, listener: (event: any) => void) => {
      if (typeof window !== 'undefined') {
        window.removeEventListener(type, listener);
      }
    });

  const scheduleTask =
    deps?.scheduleTask ??
    ((cb: () => void) => {
      if (typeof queueMicrotask === 'function') {
        queueMicrotask(cb);
      } else {
        Promise.resolve().then(cb);
      }
    });

  const stack: OverlayEntry[] = [];
  let isNonHomeTab = false;
  let onReturnHome: (() => void) | null = null;

  let pushedGuardCount = 0;
  let ignorePopCount = 0;
  let reconcileScheduled = false;
  let listenersAttached = false;

  const desiredGuardCount = () => stack.length + (isNonHomeTab ? 1 : 0);

  function reconcileHistoryNow() {
    reconcileScheduled = false;
    if (!historyObj) return;

    const target = desiredGuardCount();
    while (pushedGuardCount < target) {
      pushedGuardCount += 1;
      historyObj.pushState({ fpBackGuard: pushedGuardCount }, '');
    }

    if (pushedGuardCount > target) {
      const delta = pushedGuardCount - target;
      pushedGuardCount = target;
      ignorePopCount += delta;
      historyObj.go(-delta);
    }
  }

  function scheduleReconcile() {
    if (reconcileScheduled) return;
    reconcileScheduled = true;
    scheduleTask(reconcileHistoryNow);
  }

  function handlePopState() {
    if (ignorePopCount > 0) {
      ignorePopCount -= 1;
      if (ignorePopCount === 0 && stack.length === 0 && !isNonHomeTab) {
        syncListeners();
      }
      return;
    }

    pushedGuardCount = Math.max(0, pushedGuardCount - 1);

    if (stack.length > 0) {
      const top = stack[stack.length - 1];
      top.onBack();
      // Wait for React effects to settle; if top blocked close (e.g. unsaved discard confirm),
      // scheduleReconcile restores the history guard so a second back press still intercepts.
      scheduleReconcile();
      return;
    }

    if (isNonHomeTab && onReturnHome) {
      onReturnHome();
    }
  }

  function handleKeyDown(e: { key?: string; preventDefault?: () => void }) {
    if (e?.key !== 'Escape') return;
    if (stack.length === 0) return;
    e.preventDefault?.();
    const top = stack[stack.length - 1];
    top.onBack();
  }

  function syncListeners() {
    const needsListeners = stack.length > 0 || isNonHomeTab;
    if (needsListeners && !listenersAttached) {
      addListener('popstate', handlePopState);
      addListener('keydown', handleKeyDown);
      listenersAttached = true;
    } else if (!needsListeners && listenersAttached) {
      removeListener('popstate', handlePopState);
      removeListener('keydown', handleKeyDown);
      listenersAttached = false;
    }
  }

  function registerOverlay(id: string, onBack: () => void): () => void {
    const existingIdx = stack.findIndex((entry) => entry.id === id);
    if (existingIdx !== -1) {
      stack.splice(existingIdx, 1);
    }
    stack.push({ id, onBack });
    syncListeners();
    scheduleReconcile();

    return () => {
      const idx = stack.findIndex((entry) => entry.id === id);
      if (idx !== -1) {
        stack.splice(idx, 1);
      }
      scheduleReconcile();
      // Defer removing popstate listener until ignorePopCount drains in async popstate,
      // or clean up on next microtask when idle.
      if (stack.length === 0 && !isNonHomeTab) {
        scheduleTask(() => {
          if (stack.length === 0 && !isNonHomeTab && ignorePopCount === 0) {
            syncListeners();
          }
        });
      }
    };
  }

  function setTabState(nonHome: boolean, returnHomeCallback?: () => void) {
    isNonHomeTab = nonHome;
    onReturnHome = returnHomeCallback ?? onReturnHome;
    syncListeners();
    scheduleReconcile();
  }

  function simulateHardwareBackForTest() {
    handlePopState();
  }

  function getDebugState() {
    return {
      stackDepth: stack.length,
      stackIds: stack.map((e) => e.id),
      isNonHomeTab,
      pushedGuardCount,
      ignorePopCount,
      listenersAttached,
    };
  }

  return {
    registerOverlay,
    setTabState,
    reconcileHistoryNow,
    simulateHardwareBackForTest,
    getDebugState,
  };
}

export const mobileBackCoordinator = createMobileBackCoordinator();

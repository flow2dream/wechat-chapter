// A login session owns one automatic navigation. Page loads caused by that
// navigation must not be mistaken for a fresh logout/login cycle.
export function createWechatLoginNavigator({ navigate, onUpdate = () => {} }) {
  if (typeof navigate !== 'function') throw new TypeError('navigate must be a function');
  let generation = 0;
  let pending = true;
  let stopped = false;
  let loginRequiredSeen = false;
  let inFlight = null;
  let state = { status: 'idle', error: '' };

  const publish = (status, error = '') => {
    if (state.status === status && state.error === error) return;
    state = { status, error };
    onUpdate({ ...state });
  };

  const cancel = () => {
    generation += 1;
    pending = true;
    publish('idle');
  };

  return {
    observe(pageState, { collectionActive = false } = {}) {
      if (stopped) return inFlight;
      if (pageState?.status === 'login_required') {
        if (!loginRequiredSeen) {
          loginRequiredSeen = true;
          cancel();
        }
        return inFlight;
      }
      if (!pageState?.loggedIn) return inFlight;
      loginRequiredSeen = false;
      if (inFlight || !pending) return inFlight;
      if (collectionActive) {
        // Collection has its own page preparation. Do not race its navigation
        // or redirect the user after the collection has finished.
        pending = false;
        publish('ready');
        return null;
      }

      pending = false;
      const runGeneration = generation;
      const isCancelled = () => stopped || generation !== runGeneration;
      const task = Promise.resolve()
        .then(() => { if (!isCancelled()) return navigate(isCancelled); })
        .then(() => { if (!isCancelled()) publish('ready'); })
        .catch(error => {
          if (!isCancelled()) publish('failed', String(error?.message || error || '未能打开发表记录，请重试。').slice(0, 300));
        })
        .finally(() => { if (inFlight === task) inFlight = null; });
      // Assign before notifying: an onUpdate callback can trigger an observer.
      inFlight = task;
      publish('navigating');
      return task;
    },
    reset() {
      stopped = false;
      loginRequiredSeen = false;
      cancel();
    },
    stop() {
      stopped = true;
      generation += 1;
      pending = false;
      publish('idle');
    },
    get inFlight() { return inFlight; },
    get state() { return { ...state }; },
  };
}

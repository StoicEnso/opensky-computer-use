const actions = new Set(['click', 'fill', 'press_key', 'select_option']);

function exactSelector(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && typeof value.name === 'string' && value.name.trim().length > 0 && value.name.length <= 250
    && (value.role === undefined || typeof value.role === 'string' && value.role.length <= 100);
}

export function validateBatch(steps) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 6) return false;
  return steps.every(step => {
    if (!step || !actions.has(step.action) || !exactSelector(step.target) || !step.expect) return false;
    if (['fill', 'select_option'].includes(step.action) && (typeof step.value !== 'string' || step.value.length > 16000)) return false;
    if (step.action === 'press_key' && !['Enter','Tab','Escape','Backspace','Delete','ArrowLeft','ArrowUp','ArrowRight','ArrowDown'].includes(step.key)) return false;
    const {expect} = step;
    if (expect.text !== undefined)
      return typeof expect.text === 'string' && expect.text.trim() && expect.text.length <= 250
        && expect.name === undefined && expect.value === undefined && expect.checked === undefined;
    const value = expect.value !== undefined;
    const checked = expect.checked !== undefined;
    return exactSelector(expect) && (value || checked)
      && (!value || typeof expect.value === 'string' && expect.value.length <= 500)
      && (!checked || typeof expect.checked === 'boolean');
  });
}

function matches(elements, selector) {
  return elements.filter(element => element.name === selector.name && (!selector.role || element.role === selector.role));
}

function observed(state, expect) {
  if (state.truncated) return false;
  if (typeof expect.text === 'string' && expect.text.trim()) return state.text.includes(expect.text);
  const found = matches(state.elements, expect);
  return found.length === 1
    && (expect.value === undefined || found[0].value === expect.value)
    && (expect.checked === undefined || found[0].checked === expect.checked);
}

/** Batches reuse the regular per-tab action path and never retry a mutation. */
export async function runBatch({steps, observe, act, check, clock = performance}) {
  const results = [];
  const deadline = clock.now() + 20000;
  let state;
  let inProgress = false;
  const failure = (code, message) => {
    if (inProgress) results.push({index: results.length, effect: 'unverified'});
    return {
      ok: false, error_code: code, error: message, steps: results,
      confirmed: results.filter(result => result.effect === 'confirmed').length,
      outcome: inProgress ? 'Inspect the last step before continuing. Input may have taken effect.' : 'Stopped before the next action.'
    };
  };
  try {
    for (const step of steps) {
      if (clock.now() >= deadline) return failure('batch_deadline', 'Batch reached its time budget.');
      check();
      state ??= await observe();
      if (observed(state, step.expect)) return failure('batch_outcome_already_present', 'Expected result is already present. Observe the page before deciding whether to act.');
      const found = matches(state.elements, step.target);
      if (state.truncated || found.length !== 1) return failure('batch_target_unresolved', 'The target must match exactly one control in a complete snapshot.');
      if (clock.now() >= deadline) return failure('batch_deadline', 'Batch reached its time budget.');
      check();
      inProgress = true;
      const result = await act(step, state.snapshot_id, found[0].element_id);
      if (!result.ok) return failure(result.error_code, result.error);
      check();
      state = await observe();
      if (!observed(state, step.expect)) return failure('batch_unverified', 'The expected change was not observed. Inspect the page before continuing.');
      results.push({index: results.length, effect: 'confirmed'});
      inProgress = false;
    }
    return {ok: true, steps: results, confirmed: results.length, snapshot_id: state.snapshot_id};
  } catch (error) {
    return failure(error.code ?? 'batch_interrupted', 'Batch stopped. Inspect its result before continuing.');
  }
}

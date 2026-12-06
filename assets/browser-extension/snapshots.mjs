export function snapshotView(value, format) {
  if (format !== 'compact') return value;
  const {elements, text, ...page} = value;
  return {
    ...page, text: text.trim().slice(0, 1500),
    elements: elements.map(({element_id, role, name, value, checked, disabled, read_only, visible}) => ({
      element_id, role, name,
      ...(value ? {value} : {}),
      ...(checked === undefined ? {} : {checked}),
      ...(disabled ? {disabled} : {}),
      ...(read_only ? {read_only} : {}),
      ...(!visible ? {visible} : {})
    }))
  };
}

/** IDs refer to live DOM nodes in this document. A delta refreshes the snapshot token. */
export function snapshotDelta(previous, current) {
  const before = new Map(previous.elements.map(element => [element.element_id, JSON.stringify(element)]));
  const after = new Set(current.elements.map(element => element.element_id));
  const elements = current.elements.filter(element => before.get(element.element_id) !== JSON.stringify(element));
  const removed_ids = [...before.keys()].filter(id => !after.has(id));
  const order = Array.from(after);
  const orderChanged = JSON.stringify(order) !== JSON.stringify([...before.keys()]);
  return {
    ...current, elements, removed_ids,
    ...(orderChanged ? {element_order: order} : {}),
    ...(previous.text === current.text ? {text: undefined} : {})
  };
}

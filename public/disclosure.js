import { icon } from './controls.js';
// Only the open page remembers these choices. Shelf data and sync stay independent.
const localState = { expanded:true, choices:new Map() };

export function setDisclosureGroup(state, toggles, expanded) {
  state.expanded = expanded;
  state.choices.clear();
  for (const button of toggles) setDisclosure(button, expanded);
}
export function setDisclosure(button, expanded) {
  document.getElementById(button.getAttribute('aria-controls')).hidden = !expanded;
  button.setAttribute('aria-expanded', String(expanded));
}
let nextBody = 0;

export function sectionToggle(heading, body, { count, key, state = localState } = {}) {
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'section-toggle';
  toggle.append(...heading.childNodes);
  if (count) toggle.append(count);
  toggle.append(icon('fold'));
  heading.replaceChildren(toggle);
  if (!body.id) body.id = 'section-body-' + ++nextBody;
  toggle.setAttribute('aria-controls', body.id);
  const expand = open => {
    body.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  };
  expand((key && state.choices.get(key)) ?? state.expanded);
  toggle.addEventListener('click', () => {
    const open = body.hidden;
    expand(open);
    if (key) {
      if (open === state.expanded) state.choices.delete(key);
      else state.choices.set(key, open);
    }
  });
  return toggle;
}

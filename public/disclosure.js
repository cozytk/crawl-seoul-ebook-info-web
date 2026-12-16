import { icon } from './controls.js';
// Only the open page remembers these choices. Shelf data and sync stay independent.
const closed = new Set();
let nextBody = 0;

export function sectionToggle(heading, body, { count, key } = {}) {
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
  expand(!key || !closed.has(key));
  toggle.addEventListener('click', () => {
    const open = body.hidden;
    expand(open);
    if (key) {
      if (open) closed.delete(key);
      else closed.add(key);
    }
  });
  return toggle;
}

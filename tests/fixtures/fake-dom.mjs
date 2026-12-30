// Just enough of the DOM to run a view and press its buttons under Node. No layout.

class FakeNode {
  constructor(tag = '') {
    this.tag = tag;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.dataset = {};
    this.style = {};
  }

  append(...nodes) {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes) {
    this.children = nodes;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name.startsWith('data-')) {
      this.dataset[name.slice(5).replace(/-(\w)/g, (_, letter) => letter.toUpperCase())] = String(value);
    }
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  addEventListener(type, listener) {
    this.listeners[type] = listener;
  }

  removeEventListener(type) {
    delete this.listeners[type];
  }

  get textContent() {
    return this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join('');
  }

  set textContent(value) {
    this.children = [String(value)];
  }

  get className() {
    return this.attributes.class ?? '';
  }

  set className(value) {
    this.attributes.class = value;
  }

  /** Every element below this one that passes the test, in document order. */
  findAll(test) {
    return this.children
      .filter((child) => child instanceof FakeNode)
      .flatMap((child) => [...(test(child) ? [child] : []), ...child.findAll(test)]);
  }

  byClass(name) {
    return this.findAll((node) => node.className.split(' ').includes(name));
  }

  contains() {
    return false;
  }

  querySelector() {
    return null;
  }

  getBoundingClientRect() {
    return { top: 0 };
  }

  focus() {}

  click() {
    return this.listeners.click?.({ target: this });
  }
}

export function installFakeDom() {
  globalThis.Node = FakeNode;
  globalThis.requestAnimationFrame = () => {};
  globalThis.document = {
    activeElement: null,
    createElement: (tag) => new FakeNode(tag),
    createElementNS: (_, tag) => new FakeNode(tag),
    addEventListener() {},
    removeEventListener() {},
  };
}

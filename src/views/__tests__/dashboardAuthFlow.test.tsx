import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import type { IAnalyticsOverview, IDashboardSummary, IUser } from '../../types';

// Register lightweight ESM asset stub before importing UI modules that import .png/.css assets.
register(
  `data:text/javascript,${encodeURIComponent(
    'export async function load(url, context, nextLoad) {' +
      ' if (/\\.(png|jpe?g|svg|webp|css)$/i.test(url)) {' +
      '   return { format: "module", shortCircuit: true, source: "export default \\"asset-stub\\";" };' +
      ' }' +
      ' return nextLoad(url, context);' +
      '}'
  )}`,
  import.meta.url
);

interface StyleTarget {
  cssText: string;
  setProperty: (name: string, value: string) => void;
  removeProperty: (name: string) => void;
  getPropertyValue: (name: string) => string;
  [key: string]: unknown;
}

function createStyleProxy(): StyleTarget {
  const map = new Map<string, string>();
  const base: Record<string, unknown> = {
    cssText: '',
    setProperty(name: string, value: string) {
      map.set(name, String(value));
    },
    removeProperty(name: string) {
      map.delete(name);
    },
    getPropertyValue(name: string) {
      return map.get(name) ?? '';
    },
  };
  return new Proxy(base, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return map.get(prop) ?? '';
    },
    set(target, prop: string, val: unknown) {
      if (prop === 'cssText') {
        target.cssText = String(val ?? '');
      } else {
        map.set(prop, String(val ?? ''));
      }
      return true;
    },
  }) as StyleTarget;
}

type ListenerEntry = {
  raw: EventListenerOrEventListenerObject;
  listener: (evt: Event) => void;
  capture: boolean;
};

class MockNode {
  static readonly ELEMENT_NODE = 1;
  static readonly TEXT_NODE = 3;
  static readonly COMMENT_NODE = 8;
  static readonly DOCUMENT_NODE = 9;
  static readonly DOCUMENT_FRAGMENT_NODE = 11;

  readonly ELEMENT_NODE = 1;
  readonly TEXT_NODE = 3;
  readonly COMMENT_NODE = 8;
  readonly DOCUMENT_NODE = 9;
  readonly DOCUMENT_FRAGMENT_NODE = 11;

  readonly nodeType: number;
  readonly nodeName: string;
  ownerDocument: MockDocument | null = null;
  parentNode: MockNode | null = null;
  childNodes: MockNode[] = [];
  private listeners = new Map<string, ListenerEntry[]>();

  constructor(nodeType: number, nodeName: string, ownerDocument: MockDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }

  get parentElement(): MockElement | null {
    return this.parentNode instanceof MockElement ? this.parentNode : null;
  }

  get firstChild(): MockNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): MockNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): MockNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? this.parentNode.childNodes[idx + 1] ?? null : null;
  }

  get previousSibling(): MockNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? this.parentNode.childNodes[idx - 1] ?? null : null;
  }

  get isConnected(): boolean {
    let cur: MockNode | null = this;
    while (cur) {
      if (cur === this.ownerDocument || cur === this.ownerDocument?.documentElement) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('');
  }

  set textContent(value: string) {
    for (const child of [...this.childNodes]) {
      this.removeChild(child);
    }
    if (value !== '') {
      this.appendChild(new MockText(String(value), this.ownerDocument));
    }
  }

  hasChildNodes(): boolean {
    return this.childNodes.length > 0;
  }

  contains(target: MockNode | null): boolean {
    let cur: MockNode | null = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  getRootNode(): MockNode {
    let cur: MockNode = this;
    while (cur.parentNode) {
      cur = cur.parentNode;
    }
    return cur;
  }

  appendChild<T extends MockNode>(child: T): T {
    return this.insertBefore(child, null);
  }

  insertBefore<T extends MockNode>(child: T, refNode: MockNode | null): T {
    if (child.nodeType === MockNode.DOCUMENT_FRAGMENT_NODE) {
      const items = [...child.childNodes];
      for (const item of items) {
        child.removeChild(item);
        this.insertBefore(item, refNode);
      }
      return child;
    }
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    if (!child.ownerDocument && this.ownerDocument) {
      child.ownerDocument = this.ownerDocument;
    }
    if (refNode) {
      const idx = this.childNodes.indexOf(refNode);
      if (idx >= 0) {
        this.childNodes.splice(idx, 0, child);
        return child;
      }
    }
    this.childNodes.push(child);
    return child;
  }

  removeChild<T extends MockNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChild<T extends MockNode>(newChild: MockNode, oldChild: T): T {
    this.insertBefore(newChild, oldChild);
    return this.removeChild(oldChild);
  }

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions
  ): void {
    if (!listener) return;
    const fn =
      typeof listener === 'function'
        ? (evt: Event) => listener.call(this, evt)
        : (evt: Event) => listener.handleEvent(evt);
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ raw: listener, listener: fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions
  ): void {
    if (!listener) return;
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const next = list.filter((entry) => !(entry.raw === listener && entry.capture === capture));
    if (next.length > 0) {
      this.listeners.set(type, next);
    } else {
      this.listeners.delete(type);
    }
  }

  dispatchEvent(event: Event): boolean {
    const path: MockNode[] = [];
    let cur: MockNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }

    let propagationStopped = false;
    let immediateStopped = false;
    const origStop = event.stopPropagation.bind(event);
    const origStopImmediate = event.stopImmediatePropagation.bind(event);
    Object.defineProperties(event, {
      target: { configurable: true, value: this },
      srcElement: { configurable: true, value: this },
      stopPropagation: {
        configurable: true,
        value: () => {
          propagationStopped = true;
          origStop();
        },
      },
      stopImmediatePropagation: {
        configurable: true,
        value: () => {
          immediateStopped = true;
          propagationStopped = true;
          origStopImmediate();
        },
      },
    });

    for (let i = path.length - 1; i >= 0 && !propagationStopped; i--) {
      const node = path[i];
      Object.defineProperties(event, {
        currentTarget: { configurable: true, value: node },
        eventPhase: { configurable: true, value: i === 0 ? 2 : 1 },
      });
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (immediateStopped) break;
        if (entry.capture) entry.listener(event);
      }
    }

    for (let i = 0; i < path.length && !propagationStopped; i++) {
      if (i > 0 && !event.bubbles) break;
      const node = path[i];
      Object.defineProperties(event, {
        currentTarget: { configurable: true, value: node },
        eventPhase: { configurable: true, value: i === 0 ? 2 : 3 },
      });
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (immediateStopped) break;
        if (!entry.capture) entry.listener(event);
      }
    }

    Object.defineProperties(event, {
      currentTarget: { configurable: true, value: null },
      eventPhase: { configurable: true, value: 0 },
    });

    return !event.defaultPrevented;
  }
}

class MockCharacterData extends MockNode {
  private _data: string;

  constructor(nodeType: number, nodeName: string, data: string, ownerDocument: MockDocument | null) {
    super(nodeType, nodeName, ownerDocument);
    this._data = String(data);
  }

  get data(): string {
    return this._data;
  }
  set data(v: string) {
    this._data = String(v);
  }

  get nodeValue(): string {
    return this._data;
  }
  set nodeValue(v: string) {
    this._data = String(v);
  }

  override get textContent(): string {
    return this._data;
  }
  override set textContent(v: string) {
    this._data = String(v);
  }
}

class MockText extends MockCharacterData {
  constructor(text: string, ownerDocument: MockDocument | null) {
    super(MockNode.TEXT_NODE, '#text', text, ownerDocument);
  }
}

class MockComment extends MockCharacterData {
  constructor(text: string, ownerDocument: MockDocument | null) {
    super(MockNode.COMMENT_NODE, '#comment', text, ownerDocument);
  }
}

class MockDocumentFragment extends MockNode {
  constructor(ownerDocument: MockDocument | null) {
    super(MockNode.DOCUMENT_FRAGMENT_NODE, '#document-fragment', ownerDocument);
  }
}

class MockShadowRoot extends MockDocumentFragment {
  host: MockElement | null = null;
}

class MockElement extends MockNode {
  readonly tagName: string;
  readonly localName: string;
  readonly namespaceURI: string;
  readonly style: StyleTarget;
  readonly dataset: Record<string, string> = {};
  private attrs = new Map<string, string>();
  private classes = new Set<string>();
  protected _value = '';
  protected _checked = false;
  disabled = false;
  readOnly = false;
  required = false;
  tabIndex = 0;
  oninput: ((evt: Event) => unknown) | null = null;
  onchange: ((evt: Event) => unknown) | null = null;
  onsubmit: ((evt: Event) => unknown) | null = null;

  readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classes.add(t);
      this.attrs.set('class', Array.from(this.classes).join(' '));
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classes.delete(t);
      this.attrs.set('class', Array.from(this.classes).join(' '));
    },
    contains: (token: string) => this.classes.has(token),
    toggle: (token: string, force?: boolean) => {
      const next = force !== undefined ? force : !this.classes.has(token);
      if (next) this.classes.add(token);
      else this.classes.delete(token);
      this.attrs.set('class', Array.from(this.classes).join(' '));
      return next;
    },
  };

  constructor(tagName: string, ownerDocument: MockDocument | null, namespaceURI = 'http://www.w3.org/1999/xhtml') {
    const cleanTag = tagName.toLowerCase();
    super(MockNode.ELEMENT_NODE, cleanTag.toUpperCase(), ownerDocument);
    this.tagName = cleanTag.toUpperCase();
    this.localName = cleanTag;
    this.namespaceURI = namespaceURI;
    this.style = createStyleProxy();
  }

  get children(): MockElement[] {
    return this.childNodes.filter((n): n is MockElement => n instanceof MockElement);
  }

  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(val: string) {
    this.classes = new Set(String(val ?? '').split(/\s+/).filter(Boolean));
    this.attrs.set('class', String(val ?? ''));
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(val: string) {
    this.attrs.set('id', String(val ?? ''));
  }

  get type(): string {
    return this.attrs.get('type') ?? '';
  }
  set type(val: string) {
    this.attrs.set('type', String(val ?? ''));
  }

  get value(): string {
    return this._value;
  }
  set value(val: string) {
    this._value = String(val ?? '');
  }

  get checked(): boolean {
    return this._checked;
  }
  set checked(val: boolean) {
    this._checked = Boolean(val);
  }

  get innerHTML(): string {
    return this.textContent;
  }
  set innerHTML(val: string) {
    for (const child of [...this.childNodes]) {
      this.removeChild(child);
    }
    if (val) {
      this.appendChild(new MockText(String(val), this.ownerDocument));
    }
  }

  setAttribute(name: string, value: string): void {
    const str = String(value);
    if (name === 'class') {
      this.className = str;
    } else if (name === 'value') {
      this._value = str;
      this.attrs.set(name, str);
    } else {
      this.attrs.set(name, str);
    }
  }

  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === 'class') this.classes.clear();
  }

  removeAttributeNS(_ns: string | null, name: string): void {
    this.removeAttribute(name);
  }

  getBoundingClientRect() {
    return { top: 0, left: 0, width: 640, height: 240, right: 640, bottom: 240 };
  }

  getBBox() {
    return { x: 0, y: 0, width: 100, height: 20 };
  }

  focus(): void {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  click(): void {
    const clickEvt = new Event('click', { bubbles: true, cancelable: true });
    this.dispatchEvent(clickEvt);
    if (!clickEvt.defaultPrevented && this.localName === 'button' && this.type === 'submit') {
      let cur: MockNode | null = this.parentNode;
      while (cur) {
        if (cur instanceof MockElement && cur.localName === 'form') {
          cur.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          break;
        }
        cur = cur.parentNode;
      }
    }
  }

  querySelectorAll(selector: string): MockElement[] {
    const results: MockElement[] = [];
    const matchSingle = (el: MockElement, sel: string): boolean => {
      const s = sel.trim();
      const testIdMatch = s.match(/^\[data-testid=["']?([^"'\]]+)["']?\]$/);
      if (testIdMatch) return el.getAttribute('data-testid') === testIdMatch[1];

      const tagAttrMatch = s.match(/^([a-z0-9-]+)\[([a-z0-9-]+)=["']?([^"'\]]+)["']?\]$/i);
      if (tagAttrMatch) {
        return (
          el.localName === tagAttrMatch[1].toLowerCase() &&
          el.getAttribute(tagAttrMatch[2]) === tagAttrMatch[3]
        );
      }

      if (/^[a-z0-9-]+$/i.test(s)) {
        return el.localName === s.toLowerCase();
      }
      return false;
    };

    const visit = (node: MockNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MockElement) {
          if (matchSingle(child, selector)) results.push(child);
          visit(child);
        }
      }
    };
    visit(this);
    return results;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class MockHTMLElement extends MockElement {}

// Distinct iframe class ensures body/div elements are never treated as iframes by getActiveElementDeep().
class MockHTMLIFrameElement extends MockHTMLElement {
  contentDocument: MockDocument | null = null;
  contentWindow: unknown = null;
}

class MockHTMLInputElement extends MockHTMLElement {
  selectionStart: number | null = null;
  selectionEnd: number | null = null;
  selectionDirection: 'forward' | 'backward' | 'none' | null = null;
  defaultValue = '';
  defaultChecked = false;

  override get value(): string {
    return this._value;
  }
  override set value(val: string) {
    this._value = String(val ?? '');
  }

  override get checked(): boolean {
    return this._checked;
  }
  override set checked(val: boolean) {
    this._checked = Boolean(val);
  }

  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
}

class MockHTMLTextAreaElement extends MockHTMLElement {
  selectionStart: number | null = null;
  selectionEnd: number | null = null;
  defaultValue = '';

  override get value(): string {
    return this._value;
  }
  override set value(val: string) {
    this._value = String(val ?? '');
  }

  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
}

class MockHTMLOptionElement extends MockHTMLElement {
  selected = false;
  defaultSelected = false;

  override get value(): string {
    return this.hasAttribute('value') ? this._value : this.textContent;
  }
  override set value(val: string) {
    this._value = String(val ?? '');
  }
}

class MockHTMLSelectElement extends MockHTMLElement {
  multiple = false;
  selectedIndex = 0;

  get options(): MockHTMLOptionElement[] {
    return this.querySelectorAll('option') as MockHTMLOptionElement[];
  }

  get selectedOptions(): MockHTMLOptionElement[] {
    return this.options.filter((opt) => opt.selected);
  }

  override get value(): string {
    const selected = this.options.find((opt) => opt.selected);
    return selected ? selected.value : this._value;
  }
  override set value(val: string) {
    this._value = String(val ?? '');
    for (const opt of this.options) {
      opt.selected = opt.value === this._value;
    }
  }
}
class MockHTMLButtonElement extends MockHTMLElement {}
class MockHTMLFormElement extends MockHTMLElement {}
class MockHTMLImageElement extends MockHTMLElement {}
class MockHTMLAnchorElement extends MockHTMLElement {}
class MockSVGElement extends MockElement {}
class MockWindow {}

class MockUIEvent extends Event {}
class MockMouseEvent extends MockUIEvent {}
class MockKeyboardEvent extends MockUIEvent {}
class MockFocusEvent extends MockUIEvent {}
class MockInputEvent extends MockUIEvent {}

class MockDocument extends MockNode {
  readonly documentElement: MockElement;
  readonly head: MockElement;
  readonly body: MockElement;
  activeElement: MockElement;
  defaultView: unknown = null;
  visibilityState = 'visible';
  oninput: ((evt: Event) => unknown) | null = null;
  onchange: ((evt: Event) => unknown) | null = null;
  onsubmit: ((evt: Event) => unknown) | null = null;

  constructor() {
    super(MockNode.DOCUMENT_NODE, '#document', null);
    this.ownerDocument = this;
    this.documentElement = new MockHTMLElement('html', this);
    this.head = new MockHTMLElement('head', this);
    this.body = new MockHTMLElement('body', this);
    this.documentElement.parentNode = this;
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): MockElement {
    const t = tag.toLowerCase();
    if (t === 'iframe') return new MockHTMLIFrameElement(t, this);
    if (t === 'input') return new MockHTMLInputElement(t, this);
    if (t === 'textarea') return new MockHTMLTextAreaElement(t, this);
    if (t === 'select') return new MockHTMLSelectElement(t, this);
    if (t === 'option') return new MockHTMLOptionElement(t, this);
    if (t === 'button') return new MockHTMLButtonElement(t, this);
    if (t === 'form') return new MockHTMLFormElement(t, this);
    if (t === 'img') return new MockHTMLImageElement(t, this);
    if (t === 'a') return new MockHTMLAnchorElement(t, this);
    return new MockHTMLElement(t, this);
  }

  createElementNS(ns: string, tag: string): MockElement {
    if (ns === 'http://www.w3.org/2000/svg') {
      return new MockSVGElement(tag, this, ns);
    }
    return this.createElement(tag);
  }

  createTextNode(text: string): MockText {
    return new MockText(text, this);
  }

  createComment(text: string): MockComment {
    return new MockComment(text, this);
  }

  createDocumentFragment(): MockDocumentFragment {
    return new MockDocumentFragment(this);
  }

  getSelection() {
    return null;
  }

  getElementById(id: string): MockElement | null {
    const visit = (node: MockNode): MockElement | null => {
      for (const child of node.childNodes) {
        if (child instanceof MockElement) {
          if (child.id === id) return child;
          const nested = visit(child);
          if (nested) return nested;
        }
      }
      return null;
    };
    return visit(this.documentElement);
  }

  querySelector(selector: string): MockElement | null {
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(selector: string): MockElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
}

const mockDoc = new MockDocument();
const mockStorage = new MemoryStorage();
const mockLocation = {
  _url: new URL('https://fin-pulse-bay.vercel.app/'),
  get href() {
    return this._url.toString();
  },
  set href(val: string) {
    this._url = new URL(val, 'https://fin-pulse-bay.vercel.app');
  },
  get origin() {
    return this._url.origin;
  },
  get hostname() {
    return this._url.hostname;
  },
  get pathname() {
    return this._url.pathname;
  },
  get search() {
    return this._url.search;
  },
  get protocol() {
    return this._url.protocol;
  },
};

const mockResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const mockWindow: Record<string, unknown> = {
  document: mockDoc,
  location: mockLocation,
  history: {
    replaceState: (_data: unknown, _title: string, url?: string | URL | null) => {
      if (url) {
        mockLocation._url = new URL(String(url), 'https://fin-pulse-bay.vercel.app');
      }
    },
    pushState: (_data: unknown, _title: string, url?: string | URL | null) => {
      if (url) {
        mockLocation._url = new URL(String(url), 'https://fin-pulse-bay.vercel.app');
      }
    },
  },
  innerWidth: 1280,
  innerHeight: 800,
  localStorage: mockStorage,
  sessionStorage: new MemoryStorage(),
  navigator: globalThis.navigator,
  addEventListener: mockDoc.addEventListener.bind(mockDoc),
  removeEventListener: mockDoc.removeEventListener.bind(mockDoc),
  dispatchEvent: mockDoc.dispatchEvent.bind(mockDoc),
  getComputedStyle: () => createStyleProxy(),
  getSelection: () => null,
  Window: MockWindow,
  Node: MockNode,
  CharacterData: MockCharacterData,
  Text: MockText,
  Comment: MockComment,
  Element: MockElement,
  HTMLElement: MockHTMLElement,
  HTMLIFrameElement: MockHTMLIFrameElement,
  HTMLInputElement: MockHTMLInputElement,
  HTMLTextAreaElement: MockHTMLTextAreaElement,
  HTMLSelectElement: MockHTMLSelectElement,
  HTMLOptionElement: MockHTMLOptionElement,
  HTMLButtonElement: MockHTMLButtonElement,
  HTMLFormElement: MockHTMLFormElement,
  HTMLImageElement: MockHTMLImageElement,
  HTMLAnchorElement: MockHTMLAnchorElement,
  SVGElement: MockSVGElement,
  Document: MockDocument,
  DocumentFragment: MockDocumentFragment,
  ShadowRoot: MockShadowRoot,
  Event: globalThis.Event,
  UIEvent: MockUIEvent,
  MouseEvent: MockMouseEvent,
  KeyboardEvent: MockKeyboardEvent,
  FocusEvent: MockFocusEvent,
  InputEvent: MockInputEvent,
  ResizeObserver: mockResizeObserver,
};
mockWindow.window = mockWindow;
mockWindow.self = mockWindow;
mockDoc.defaultView = mockWindow;

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
function setGlobal(key: string, value: unknown) {
  const existing = Object.getOwnPropertyDescriptor(globalThis, key);
  if (existing && existing.configurable === false) return;
  if (!savedGlobals.has(key)) {
    savedGlobals.set(key, existing);
  }
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value,
  });
}

function installDomEnvironment() {
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  setGlobal('window', mockWindow);
  setGlobal('document', mockDoc);
  setGlobal('localStorage', mockStorage);
  setGlobal('Window', MockWindow);
  setGlobal('Node', MockNode);
  setGlobal('CharacterData', MockCharacterData);
  setGlobal('Text', MockText);
  setGlobal('Comment', MockComment);
  setGlobal('Element', MockElement);
  setGlobal('HTMLElement', MockHTMLElement);
  setGlobal('HTMLIFrameElement', MockHTMLIFrameElement);
  setGlobal('HTMLInputElement', MockHTMLInputElement);
  setGlobal('HTMLTextAreaElement', MockHTMLTextAreaElement);
  setGlobal('HTMLSelectElement', MockHTMLSelectElement);
  setGlobal('HTMLOptionElement', MockHTMLOptionElement);
  setGlobal('HTMLButtonElement', MockHTMLButtonElement);
  setGlobal('HTMLFormElement', MockHTMLFormElement);
  setGlobal('HTMLImageElement', MockHTMLImageElement);
  setGlobal('HTMLAnchorElement', MockHTMLAnchorElement);
  setGlobal('SVGElement', MockSVGElement);
  setGlobal('Document', MockDocument);
  setGlobal('DocumentFragment', MockDocumentFragment);
  setGlobal('ShadowRoot', MockShadowRoot);
  setGlobal('UIEvent', MockUIEvent);
  setGlobal('MouseEvent', MockMouseEvent);
  setGlobal('KeyboardEvent', MockKeyboardEvent);
  setGlobal('FocusEvent', MockFocusEvent);
  setGlobal('InputEvent', MockInputEvent);
  setGlobal('getComputedStyle', mockWindow.getComputedStyle);
  setGlobal('ResizeObserver', mockResizeObserver);
}

// Install DOM globals BEFORE importing react-dom/client, react-dom/server, or App components.
installDomEnvironment();

type ReactDomClientMod = typeof import('react-dom/client');
type ReactDomServerMod = typeof import('react-dom/server');
type AppMod = typeof import('../../App');

let createRootFn: ReactDomClientMod['createRoot'];
let renderToStaticMarkupFn: ReactDomServerMod['renderToStaticMarkup'];
let AppComponent: AppMod['default'];

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeJsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const TEST_USER: IUser = {
  id: 'user-react-300-test',
  name: 'Rajesh Pal',
  email: 'rajesh@finpulse.local',
  role: 'user',
  isAdmin: false,
  isVerified: true,
  currency: 'INR',
  monthlyBudgetInPaise: 4000000,
  reminderDayOfMonth: 25,
  emailNotificationsEnabled: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const TEST_ACCOUNTS = [
  {
    id: 'acc-hdfc-1',
    userId: TEST_USER.id,
    bankName: 'HDFC Bank',
    accountHolderName: TEST_USER.name,
    accountType: 'Savings' as const,
    accountNickname: 'Primary Salary',
    accountNumberMasked: '•••• 4821',
    balanceInPaise: 525000,
    openingBalanceInPaise: 300000,
    isActive: true,
    status: 'Active' as const,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

const TEST_CASH = {
  id: 'cash-1',
  userId: TEST_USER.id,
  balanceInPaise: 125000,
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const TEST_CARDS = [
  {
    id: 'cc-icici-1',
    userId: TEST_USER.id,
    cardName: 'ICICI Amazon Pay',
    bankName: 'ICICI Bank',
    cardNickname: 'Everyday Card',
    lastFourDigits: '9042',
    creditLimitInPaise: 15000000,
    outstandingBalanceInPaise: 425000,
    availableCreditInPaise: 14575000,
    statementDay: 15,
    dueDay: 5,
    billingCycle: '15th - 14th',
    isActive: true,
    status: 'Active' as const,
  },
];

const TEST_FDS = [
  {
    id: 'fd-sbi-1',
    userId: TEST_USER.id,
    bankName: 'State Bank of India',
    fdName: 'Tax Saver Term Deposit',
    principalInPaise: 10000000,
    interestRate: 7.1,
    compoundingFrequency: 'Quarterly' as const,
    startDate: '2026-01-15',
    maturityDate: '2027-01-15',
    durationMonths: 12,
    maturityAmountInPaise: 10729000,
    interestEarnedInPaise: 729000,
    autoRenewal: false,
    status: 'Active' as const,
    remindersSent: [],
  },
];

function buildTransactions(monthYear: string) {
  return [
    {
      id: `tx-inc-${monthYear}`,
      userId: TEST_USER.id,
      date: `${monthYear}-05`,
      type: 'income' as const,
      mainCategory: 'Other' as const,
      subCategory: 'Salary',
      amountInPaise: 12500000,
      paymentMethod: 'Bank Account' as const,
      destinationAccountId: 'acc-hdfc-1',
      description: 'Monthly Payroll Credit',
      status: 'Completed' as const,
      createdAt: `${monthYear}-05T09:00:00.000Z`,
    },
    {
      id: `tx-exp-${monthYear}`,
      userId: TEST_USER.id,
      date: `${monthYear}-10`,
      type: 'expense' as const,
      mainCategory: 'Essential' as const,
      subCategory: 'Groceries',
      amountInPaise: 645000,
      paymentMethod: 'UPI' as const,
      sourceAccountId: 'acc-hdfc-1',
      description: 'Supermarket Provisions',
      status: 'Completed' as const,
      createdAt: `${monthYear}-10T12:00:00.000Z`,
    },
  ];
}

function buildSummary(monthYear: string, bankPaise = 525000): IDashboardSummary {
  const cashPaise = TEST_CASH.balanceInPaise;
  return {
    selectedMonthYear: monthYear,
    totalAvailableMoneyPaise: bankPaise + cashPaise,
    totalBankPaise: bankPaise,
    totalCashPaise: cashPaise,
    totalCCOutstandingPaise: 425000,
    totalMonthlyIncomePaise: 12500000,
    totalMonthlyExpensesPaise: 645000,
    totalMonthlyInvestmentDepositsPaise: 1500000,
    totalInvestedPaise: 15000000,
    totalCurrentInvestmentsPaise: 16850000,
    emergencyFundBalancePaise: 3500000,
    emergencyFundTargetPaise: 10000000,
    totalSavingsPaise: 2500000,
    monthlyBudgetPaise: 4000000,
    remainingBudgetPaise: 3355000,
    upcomingBills: [
      {
        cardId: 'cc-icici-1',
        cardName: 'ICICI Amazon Pay',
        lastFourDigits: '9042',
        outstandingPaise: 425000,
        dueDay: 5,
      },
    ],
    upcomingFDs: [
      {
        fdId: 'fd-sbi-1',
        fdName: 'Tax Saver Term Deposit',
        bankName: 'State Bank of India',
        principalPaise: 10000000,
        maturityAmountPaise: 10729000,
        maturityDate: '2027-01-15',
        daysRemaining: 28,
      },
    ],
    recentTransactions: buildTransactions(monthYear),
    monthlySpendingSummary: { essentialPaise: 0, funPaise: 0, otherPaise: 0 },
  };
}

function buildAnalytics(monthYear: string): IAnalyticsOverview {
  const year = parseInt(monthYear.slice(0, 4), 10) || 2026;
  const month = parseInt(monthYear.slice(5, 7), 10) || 12;
  return {
    period: 'monthly',
    selectedMonthYear: monthYear,
    year,
    month,
    dateRange: {
      startDate: `${monthYear}-01`,
      endDate: `${monthYear}-31`,
      daysInMonth: 31,
    },
    summary: {
      totalIncomePaise: 0,
      totalExpensePaise: 0,
      netSurplusPaise: 0,
      savingsRatePercent: 0,
      transactionCount: 0,
      incomeCount: 0,
      expenseCount: 0,
      investmentDepositPaise: 0,
      ccSpendPaise: 0,
      ccPaymentPaise: 0,
      transferPaise: 0,
    },
    expenseByMainCategory: [],
    expenseBySubCategory: [],
    incomeBySource: [],
    yearlyMonthlySeries: [],
    spendingTimeline: [],
    budgetAnalytics: {
      selectedMonthYear: monthYear,
      totalBudgetPaise: 4000000,
      totalPlannedAllocationPaise: 0,
      eligibleExpensesPaise: 0,
      remainingBudgetPaise: 4000000,
      exceededPaise: 0,
      utilizationPercent: 0,
      buckets: [],
    },
    paymentMethodBreakdown: [],
    creditCardAnalytics: {
      cards: [],
      activeCount: 0,
      totalLimitPaise: 0,
      totalOutstandingPaise: 0,
      totalAvailablePaise: 0,
      periodSpendPaise: 0,
      periodPaymentPaise: 0,
    },
    investmentAnalytics: {
      byType: [],
      holdingsCount: 0,
      totalInvestedInPaise: 0,
      totalCurrentValueInPaise: 0,
      totalGainLossInPaise: 0,
      returnPercentage: 0,
      periodInvestmentDepositPaise: 0,
      fixedDeposits: {
        count: 0,
        totalPrincipalPaise: 0,
        totalMaturityPaise: 0,
      },
    },
    accountBalanceAnalytics: {
      holdings: [],
      activeBankCount: 0,
      totalBankPaise: 250000,
      totalCashPaise: 0,
      totalLiquidPaise: 250000,
    },
  };
}

function setControlledInputValue(input: MockElement, nextVal: string) {
  const proto = Object.getPrototypeOf(input);
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  desc?.set?.call(input, nextVal);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

async function flushAsyncTurns(turns = 3) {
  for (let i = 0; i < turns; i++) {
    await flushMicrotasks(12);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

async function actWaitFor(
  predicate: () => boolean,
  errorMessage: string,
  maxAttempts = 40
): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (predicate()) return;
    await act(async () => {
      await flushAsyncTurns(1);
    });
  }
  if (!predicate()) {
    throw new Error(errorMessage);
  }
}

let activeContainer: MockElement | null = null;
let activeRoot: Root | null = null;

before(async () => {
  installDomEnvironment();
  const [clientMod, serverMod, appMod] = await Promise.all([
    import('react-dom/client'),
    import('react-dom/server'),
    import('../../App'),
  ]);
  createRootFn = clientMod.createRoot;
  renderToStaticMarkupFn = serverMod.renderToStaticMarkup;
  AppComponent = appMod.default;
});

beforeEach(async () => {
  if (activeRoot) {
    const prevRoot = activeRoot;
    activeRoot = null;
    await act(async () => {
      prevRoot.unmount();
      await flushMicrotasks(2);
    });
  }
  activeContainer = null;
  mockStorage.clear();
  mockLocation._url = new URL('https://fin-pulse-bay.vercel.app/');
  mockDoc.activeElement = mockDoc.body;
  while (mockDoc.body.firstChild) {
    mockDoc.body.removeChild(mockDoc.body.firstChild);
  }
});

after(async () => {
  if (activeRoot) {
    const prevRoot = activeRoot;
    activeRoot = null;
    await act(async () => {
      prevRoot.unmount();
      await flushMicrotasks(2);
    });
  }
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test('Auth -> Loading -> Dashboard -> Month Switch -> Refresh -> Logout -> Re-login never triggers React Error #300', async () => {
  const reactErrors: unknown[] = [];
  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    const joined = args.map((a) => String(a)).join(' ');
    if (/error #300|rendered fewer hooks|rendered more hooks|Minified React error/i.test(joined)) {
      reactErrors.push(joined);
    }
  };

  let refreshShouldSucceed = false;
  let deferredRefresh: ReturnType<typeof createDeferred<Response>> | null = null;
  let deferredSummary: ReturnType<typeof createDeferred<Response>> | null = null;
  let deferredLogin: ReturnType<typeof createDeferred<Response>> | null = null;
  let loginCallCount = 0;
  let summaryCallCount = 0;
  let activeMonthYear = '2026-12';

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);

    if (url.includes('/releases/app-releases.json')) {
      return makeJsonRes(200, { schemaVersion: 1, latestVersion: '3.0.0', releases: [] });
    }
    if (url.includes('/releases/website-releases.json')) {
      return makeJsonRes(200, { schemaVersion: 1, currentVersion: '3.0.0', releases: [] });
    }

    if (url.endsWith('/auth/refresh')) {
      if (deferredRefresh) {
        const d = deferredRefresh;
        deferredRefresh = null;
        return d.promise;
      }
      if (!refreshShouldSucceed) {
        return makeJsonRes(401, { error: 'Refresh token required' });
      }
      return makeJsonRes(200, {
        success: true,
        accessToken: 'access-tok-refreshed',
        refreshToken: 'refresh-tok-refreshed',
        user: TEST_USER,
      });
    }

    if (url.endsWith('/auth/login')) {
      loginCallCount++;
      refreshShouldSucceed = true;
      if (deferredLogin) {
        const d = deferredLogin;
        deferredLogin = null;
        return d.promise;
      }
      return makeJsonRes(200, {
        success: true,
        accessToken: 'access-tok-1',
        refreshToken: 'refresh-tok-1',
        user: TEST_USER,
      });
    }

    if (url.endsWith('/auth/logout')) {
      refreshShouldSucceed = false;
      return makeJsonRes(200, { success: true });
    }

    if (url.includes('/dashboard/summary')) {
      summaryCallCount++;
      const mMatch = url.match(/month=([0-9-]+)/);
      const month = mMatch?.[1] || activeMonthYear;
      activeMonthYear = month;
      if (deferredSummary) {
        const d = deferredSummary;
        deferredSummary = null;
        return d.promise;
      }
      return makeJsonRes(200, buildSummary(month, 525000));
    }

    if (url.includes('/analytics/overview')) {
      const mMatch = url.match(/month=([0-9-]+)/);
      const month = mMatch?.[1] || activeMonthYear;
      return makeJsonRes(200, buildAnalytics(month));
    }

    if (url.includes('/budget')) {
      return makeJsonRes(200, {
        selectedMonthYear: activeMonthYear,
        totalBudgetPaise: 4000000,
        eligibleExpensesPaise: 645000,
        remainingBudgetPaise: 3355000,
        actuals: { Essential: 645000, Fun: 0, Investment: 1500000, Emergency: 0, Savings: 0 },
      });
    }
    if (url.includes('/accounts')) return makeJsonRes(200, TEST_ACCOUNTS);
    if (url.includes('/cash')) return makeJsonRes(200, TEST_CASH);
    if (url.includes('/credit-cards')) return makeJsonRes(200, TEST_CARDS);
    if (url.includes('/transactions')) return makeJsonRes(200, buildTransactions(activeMonthYear));
    if (url.includes('/investments')) {
      return makeJsonRes(200, {
        investments: [
          {
            id: 'inv-mf-1',
            userId: TEST_USER.id,
            name: 'Nifty 50 Index Fund',
            type: 'Mutual Funds',
            investedAmountInPaise: 15000000,
            currentValueInPaise: 16850000,
            investmentDate: '2026-02-01',
            riskLevel: 'Moderate Risk',
          },
        ],
        totalInvestedInPaise: 15000000,
        totalCurrentValueInPaise: 16850000,
        totalGainLossInPaise: 1850000,
        returnPercentage: 12.33,
      });
    }
    if (url.includes('/fixed-deposits')) return makeJsonRes(200, TEST_FDS);
    if (url.includes('/emergency-fund')) {
      return makeJsonRes(200, {
        id: 'ef-1',
        userId: TEST_USER.id,
        targetAmountInPaise: 10000000,
        currentBalanceInPaise: 3500000,
        remainingAmountInPaise: 6500000,
        progressPercent: 35,
        updatedAt: '2026-12-01T00:00:00.000Z',
      });
    }
    if (url.includes('/savings-goals')) return makeJsonRes(200, []);
    if (url.includes('/notifications')) return makeJsonRes(200, { notifications: [], unreadCount: 0 });

    return makeJsonRes(200, {});
  };

  setGlobal('fetch', mockFetch);

  const mountApp = () => {
    activeContainer = mockDoc.createElement('div');
    mockDoc.body.appendChild(activeContainer);
    activeRoot = createRootFn(activeContainer as unknown as Element, {
      onUncaughtError: (err) => reactErrors.push(err),
      onCaughtError: (err) => reactErrors.push(err),
      onRecoverableError: (err) => reactErrors.push(err),
    });
    return activeRoot;
  };

  try {
    // 1. Initial load -> SessionLoader checking -> failed 401 refresh -> unauthenticated AuthView
    const initialRefreshDeferred = createDeferred<Response>();
    deferredRefresh = initialRefreshDeferred;
    const root1 = mountApp();
    await act(async () => {
      root1.render(React.createElement(AppComponent));
      await flushAsyncTurns(1);
    });
    assert.ok(
      activeContainer?.textContent.includes('Securing Financial Session'),
      'Expected SessionLoader while initial refresh check is pending'
    );

    await act(async () => {
      initialRefreshDeferred.resolve(makeJsonRes(401, { error: 'Refresh token required' }));
      await flushAsyncTurns(2);
    });
    await actWaitFor(
      () => Boolean(activeContainer?.textContent.includes('Sign In')),
      'Expected AuthView Sign In after 401 refresh check'
    );

    // 2. Valid login transition -> hold Dashboard summary to test skeleton -> loaded DashboardView & wealth banner
    const initialSummaryDeferred = createDeferred<Response>();
    const loginDeferred = createDeferred<Response>();
    deferredSummary = initialSummaryDeferred;
    deferredLogin = loginDeferred;
    loginCallCount = 0;
    summaryCallCount = 0;

    const emailInput = activeContainer?.querySelector('input[type="email"]');
    const passInput = activeContainer?.querySelector('input[type="password"]');
    const loginForm = activeContainer?.querySelector('form');
    assert.ok(emailInput && passInput && loginForm, 'Expected login form inputs');

    await act(async () => {
      setControlledInputValue(emailInput, TEST_USER.email);
      setControlledInputValue(passInput, 'ValidPass123!');
      await flushAsyncTurns(1);
    });

    await act(async () => {
      loginForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushAsyncTurns(1);
    });
    await actWaitFor(() => loginCallCount === 1, 'Expected login form submit to call /auth/login');

    // Complete login -> mounts FinancialProvider & DashboardView (renders loading skeleton while initialSummaryDeferred pends)
    await act(async () => {
      loginDeferred.resolve(
        makeJsonRes(200, {
          success: true,
          accessToken: 'access-tok-1',
          refreshToken: 'refresh-tok-1',
          user: TEST_USER,
        })
      );
      await flushAsyncTurns(2);
    });
    await actWaitFor(
      () => summaryCallCount === 1,
      'Expected FinancialProvider to request /dashboard/summary after login'
    );
    assert.ok(
      !activeContainer?.textContent.includes('TOTAL LIQUID AVAILABLE WEALTH'),
      'Expected DashboardView loading skeleton while /dashboard/summary is pending'
    );

    // Resolve dashboard summary -> transitions from skeleton to loaded DashboardView (previously threw React Error #300)
    await act(async () => {
      initialSummaryDeferred.resolve(makeJsonRes(200, buildSummary('2026-12', 525000)));
      await flushAsyncTurns(2);
    });
    await actWaitFor(
      () => Boolean(activeContainer?.textContent.includes('TOTAL LIQUID AVAILABLE WEALTH')),
      `Expected DashboardView wealth banner after login (rendered: ${activeContainer?.textContent.slice(0, 200) || ''})`
    );
    assert.equal(reactErrors.length, 0, `Unexpected React errors after login: ${reactErrors.map(String).join('; ')}`);

    // 3. Month-switch transition while authenticated (triggers skeleton -> loaded in DashboardView)
    const prevMonthBtn = activeContainer?.querySelector('[data-testid="prev-month-btn"]');
    assert.ok(prevMonthBtn, 'Expected prev-month button in MonthYearNavigator');
    const monthSwitchSummaryDeferred = createDeferred<Response>();
    deferredSummary = monthSwitchSummaryDeferred;
    summaryCallCount = 0;
    await act(async () => {
      prevMonthBtn.click();
      await flushAsyncTurns(2);
    });
    await actWaitFor(
      () => summaryCallCount === 1,
      'Expected prev-month click to request /dashboard/summary for previous month'
    );
    await act(async () => {
      monthSwitchSummaryDeferred.resolve(makeJsonRes(200, buildSummary('2026-11', 410000)));
      await flushAsyncTurns(2);
    });
    await actWaitFor(
      () => Boolean(activeContainer?.textContent.includes('TOTAL LIQUID AVAILABLE WEALTH')),
      'Expected DashboardView to stay rendered after month switch'
    );
    assert.equal(reactErrors.length, 0, `Unexpected React errors on month switch: ${reactErrors.map(String).join('; ')}`);

    // 4. Simulated page refresh while authenticated (valid offline-first local session opens Dashboard immediately without waiting for Render; background refresh still completes cleanly)
    await act(async () => {
      activeRoot = null;
      root1.unmount();
      await flushAsyncTurns(1);
    });
    refreshShouldSucceed = true;
    const authenticatedRefreshDeferred = createDeferred<Response>();
    const refreshedSummaryDeferred = createDeferred<Response>();
    deferredRefresh = authenticatedRefreshDeferred;
    deferredSummary = refreshedSummaryDeferred;
    summaryCallCount = 0;
    const root2 = mountApp();
    await act(async () => {
      root2.render(React.createElement(AppComponent));
      await flushAsyncTurns(3);
    });
    await actWaitFor(
      () => Boolean(activeContainer?.textContent.includes('TOTAL LIQUID AVAILABLE WEALTH')),
      'Expected DashboardView to restore immediately from local offline session on authenticated page refresh without waiting for backend'
    );
    await actWaitFor(
      () => summaryCallCount === 1,
      'Expected background /dashboard/summary fetch during authenticated page refresh'
    );
    await act(async () => {
      authenticatedRefreshDeferred.resolve(
        makeJsonRes(200, {
          success: true,
          accessToken: 'access-tok-refreshed',
          refreshToken: 'refresh-tok-refreshed',
          user: TEST_USER,
        })
      );
      refreshedSummaryDeferred.resolve(makeJsonRes(200, buildSummary(activeMonthYear, 630000)));
      await flushAsyncTurns(2);
    });
    await actWaitFor(
      () => Boolean(activeContainer?.textContent.includes('TOTAL LIQUID AVAILABLE WEALTH')),
      'Expected DashboardView after background revalidation completes'
    );
    assert.equal(reactErrors.length, 0, `Unexpected React errors on authenticated refresh: ${reactErrors.map(String).join('; ')}`);

    // 5. Logout and subsequent re-login
    const headerAccountBtn = activeContainer
      ?.querySelectorAll('button')
      .find((b) => b.textContent.includes('Rajesh Pal'));
    assert.ok(headerAccountBtn, 'Expected Header account button to open AuthModal');

    await act(async () => {
      headerAccountBtn.click();
      await flushAsyncTurns(1);
    });

    const signOutBtn = activeContainer
      ?.querySelectorAll('button')
      .find((b) => b.textContent.includes('Sign Out'));
    assert.ok(signOutBtn, 'Expected Sign Out button inside AuthModal');

    await act(async () => {
      signOutBtn.click();
      await flushAsyncTurns(2);
    });
    await actWaitFor(
      () => Boolean(activeContainer?.textContent.includes('Sign In')),
      'Expected AuthView after logout'
    );

    // Re-login after logout
    const emailInput2 = activeContainer?.querySelector('input[type="email"]');
    const passInput2 = activeContainer?.querySelector('input[type="password"]');
    const loginForm2 = activeContainer?.querySelector('form');
    assert.ok(emailInput2 && passInput2 && loginForm2, 'Expected login form after logout');

    const reloginSummaryDeferred = createDeferred<Response>();
    deferredSummary = reloginSummaryDeferred;
    summaryCallCount = 0;
    await act(async () => {
      setControlledInputValue(emailInput2, TEST_USER.email);
      setControlledInputValue(passInput2, 'ValidPass123!');
      await flushAsyncTurns(1);
    });
    await act(async () => {
      loginForm2.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushAsyncTurns(2);
    });
    await actWaitFor(
      () => summaryCallCount === 1,
      'Expected /dashboard/summary fetch after re-login'
    );
    await act(async () => {
      reloginSummaryDeferred.resolve(makeJsonRes(200, buildSummary(activeMonthYear, 715000)));
      await flushAsyncTurns(2);
    });
    await actWaitFor(
      () => Boolean(activeContainer?.textContent.includes('TOTAL LIQUID AVAILABLE WEALTH')),
      'Expected DashboardView after logout and re-login'
    );

    assert.equal(reactErrors.length, 0, `Unexpected React errors on re-login: ${reactErrors.map(String).join('; ')}`);
  } finally {
    console.error = origConsoleError;
  }
});

test('DashboardView executes all hooks before conditional loading returns and SSR renders cleanly', () => {
  const ssrHtml = renderToStaticMarkupFn(React.createElement(AppComponent));
  assert.ok(ssrHtml.includes('Securing Financial Session'), 'Expected SessionLoader SSR output on initial check');

  const dashboardSrc = fs.readFileSync(new URL('../DashboardView.tsx', import.meta.url), 'utf8');
  const earlyReturnMarker = 'if ((isLoading && !summary) || isSwitchingMonth)';
  const markerIdx = dashboardSrc.indexOf(earlyReturnMarker);
  assert.ok(markerIdx > 0, 'Expected early loading guard in DashboardView.tsx');

  const afterEarlyReturn = dashboardSrc.slice(markerIdx);
  const hookAfterReturnMatch = afterEarlyReturn.match(
    /\b(useState|useEffect|useMemo|useCallback|useRef|useContext|useFinancial|useAuth)\s*\(/
  );
  assert.equal(
    hookAfterReturnMatch,
    null,
    `DashboardView must not invoke React hooks after its conditional return: found ${hookAfterReturnMatch?.[0]}`
  );
});

test('getEnvApiUrl and getApiBase fall back safely when import.meta.env is undefined', async () => {
  const { getEnvApiUrl, getApiBase, setCustomApiUrl } = await import('../../services/api');
  try {
    setCustomApiUrl(null);
    assert.equal(getEnvApiUrl(), '');
    assert.equal(getApiBase(), '/api');

    setCustomApiUrl('https://custom.finpulse.local/');
    assert.equal(getApiBase(), 'https://custom.finpulse.local/api');
  } finally {
    setCustomApiUrl(null);
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { JSDOM } from 'jsdom';
import { compile } from 'sass';

import { PresentationLayer } from '../../../../../shared/application/rendering/presentation-layer/presentation-layer.ts';

const stylesheet = compile(fileURLToPath(new URL('./default.module.scss', import.meta.url))).css;
const layers = Object.values(PresentationLayer).filter((layer) => layer !== PresentationLayer.Application);

function createDocument() {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>');
  const style = dom.window.document.createElement('style');

  style.textContent = stylesheet;
  dom.window.document.head.append(style);

  return dom;
}

function createLayer(document, layer) {
  const element = document.createElement('div');

  element.className = 'wrapper';
  element.dataset.tiynOverlayLayer = layer;
  document.body.append(element);

  return element;
}

function assertLayerOrder(window) {
  const priorities = new Map();

  for (const layer of layers) {
    const element = window.document.querySelector(`[data-tiyn-overlay-layer="${layer}"]`);
    const style = window.getComputedStyle(element);

    assert.equal(style.isolation, 'isolate', `${layer} must contain its nested portals and their z-index`);
    assert.equal(style.position, 'relative', `${layer} must establish a positioned stacking context`);
    assert.match(
      style.zIndex,
      /^-?\d+$/,
      `${layer} needs an explicit numeric priority, received ${style.zIndex || 'auto'}`,
    );
    priorities.set(layer, Number(style.zIndex));
  }

  assert.ok(
    priorities.get(PresentationLayer.Frame) < priorities.get(PresentationLayer.Modal),
    'Modals must be above route frames',
  );
  assert.ok(
    priorities.get(PresentationLayer.Modal) < priorities.get(PresentationLayer.Notification),
    'Notifications must be above modals',
  );
}

test('compiled overlay styles give every portal layer an isolated, explicit priority', () => {
  const dom = createDocument();

  try {
    for (const layer of layers) createLayer(dom.window.document, layer);
    assertLayerOrder(dom.window);
  } finally {
    dom.window.close();
  }
});

test('route replacement and portal insertion order cannot place a page above a modal', () => {
  const dom = createDocument();
  const { document } = dom.window;

  try {
    const frame = createLayer(document, PresentationLayer.Frame);
    const modal = createLayer(document, PresentationLayer.Modal);
    const notification = createLayer(document, PresentationLayer.Notification);
    const content = document.createElement('div');

    content.style.position = 'fixed';
    content.style.zIndex = '2147483647';
    frame.append(content);
    assertLayerOrder(dom.window);

    // A session transition may replace the route portal after modal hosts already exist.
    frame.remove();
    const replacement = createLayer(document, PresentationLayer.Frame);

    replacement.append(content);
    assertLayerOrder(dom.window);

    for (const order of [
      [replacement, modal, notification],
      [replacement, notification, modal],
      [modal, replacement, notification],
      [modal, notification, replacement],
      [notification, replacement, modal],
      [notification, modal, replacement],
    ]) {
      document.body.append(...order);
      assertLayerOrder(dom.window);
    }
  } finally {
    dom.window.close();
  }
});

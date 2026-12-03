import type { PanvasAiExtension, PanvasAiUiSnapshot } from './types';

const noopSnapshot: PanvasAiUiSnapshot = Object.freeze({
  isAvailable: false,
  isOpen: false,
  layoutMode: 'docked',
  entitlement: 'locked',
  promoVisible: false,
});

const noop = () => {};
const noopSubscribe = () => noop;
const NoopHost = () => null;

export const noopExtension: PanvasAiExtension = Object.freeze({
  isAvailable: false,
  Host: NoopHost,
  open: noop,
  close: noop,
  toggle: noop,
  showPromo: noop,
  hidePromo: noop,
  getSnapshot: () => noopSnapshot,
  subscribe: noopSubscribe,
});

export const panvasAiExtension: PanvasAiExtension = noopExtension;
export default noopExtension;

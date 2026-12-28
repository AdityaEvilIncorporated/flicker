import { peerFn } from '@flicker/dock-peer';
import { otherFn } from '../../peer/api/index';

export async function loadBad() {
  const dyn = await import('@flicker/dock-dyn');
  const req = require('@flicker/dock-req');
  return [peerFn, otherFn, dyn, req];
}

/// <reference path="../../peer/api/index.ts" />
/// <reference types="@flicker/dock-peer" />
import { createRequire } from 'node:module';
import { peerFn } from '@flicker/dock-peer';
import { otherFn } from '../../peer/api/index';

export type PeerSecret = import('../../peer/api').Secret;
export type DockPkgSecret = import('@flicker/dock-pkg-type').Secret;

export async function loadBad(dynamicName: string) {
  const dyn = await import('@flicker/dock-dyn');
  const wrapped = await import('@flicker/dock-wrap' as string);
  const unknownDyn = await import(dynamicName);
  const req = require('@flicker/dock-req');
  const localReq = createRequire(import.meta.url);
  const globbed = import.meta.glob('../../peer/**/*.ts');
  return [peerFn, otherFn, dyn, wrapped, unknownDyn, req, localReq, globbed];
}

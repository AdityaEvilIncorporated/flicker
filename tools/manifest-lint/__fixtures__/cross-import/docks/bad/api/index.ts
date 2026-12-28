/// <reference path="../../peer/api/index.ts" />
/// <reference path="/repo/docks/peer/api/index.ts" />
/// <reference types="@flicker/dock-peer" />
import { createRequire as makeReq } from 'node:module';
import * as nodeModule from 'node:module';
import { peerFn } from '@flicker/dock-peer';
import { otherFn } from '../../peer/api/index';

export type PeerSecret = import('../../peer/api').Secret;
export type DockPkgSecret = import('@flicker/dock-pkg-type').Secret;

export async function loadBad(dynamicName: string) {
  const dyn = await import('@flicker/dock-dyn');
  const wrapped = await import('@flicker/dock-wrap' as string);
  const unknownDyn = await import(dynamicName);
  const req = require('@flicker/dock-req');
  const memberReq = globalThis.require('@flicker/dock-global-req');
  const bracketReq = globalThis['require']('@flicker/dock-bracket-req');
  const reqResolve = require['resolve']('@flicker/dock-resolve');
  const localReq = makeReq(import.meta.url);
  const bracketCreate = nodeModule['createRequire'](import.meta.url);
  const globbed = import.meta.glob('../../peer/**/*.ts');
  const globbedEager = import.meta['globEager']('../../peer/**/*.ts');
  return [
    peerFn,
    otherFn,
    dyn,
    wrapped,
    unknownDyn,
    req,
    memberReq,
    bracketReq,
    reqResolve,
    localReq,
    bracketCreate,
    globbed,
    globbedEager,
  ];
}

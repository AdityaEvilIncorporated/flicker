import { startDockWorld } from './dock-world';

/** The server of `qr-load.ts`, as a program of its own so that it can be measured and held back. */
const world = await startDockWorld(0);
const answers: Record<string, (arg: never) => unknown> = {
  addRestaurant: (docks: readonly string[]) => world.addRestaurant(docks),
  otp: (email: string) => world.otp(email),
};
process.on('message', async ({ id, ask, arg }: { id: number; ask: string; arg: never }) => {
  process.send?.({ id, answer: await answers[ask]?.(arg) });
});
process.on('disconnect', () => void world.stop().then(() => process.exit(0)));
process.send?.({ port: world.api.port });

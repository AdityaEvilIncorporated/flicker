import { randomUUID } from 'node:crypto';
import type { DockWorld } from './dock-world';

/** Phones and tills that talk to the real server as browsers do, for the tests of QR ordering. */

export const DINER_ORIGIN = 'http://127.0.0.1:4174';
const STAFF_ORIGIN = 'http://localhost:4173';

export interface Answer {
  readonly status: number;
  readonly headers: Headers;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly body: any;
}

/** One browser: its cookies, and the internet address it comes from. */
export function browser(base: string, origin: string, address: string) {
  const jar = new Map<string, string>();
  async function send(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Answer> {
    const res = await fetch(base + path, {
      method,
      headers: {
        origin,
        'cf-connecting-ip': address,
        cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; '),
        'x-record-id': (body as { id?: string } | undefined)?.id ?? randomUUID(),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const header of res.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
      if (value === '') jar.delete(name);
      else jar.set(name, value);
    }
    const text = await res.text();
    let json: unknown = text;
    try {
      json = JSON.parse(text);
    } catch {
      // Not every refusal is JSON.
    }
    return { status: res.status, headers: res.headers, body: json };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function ok(method: string, path: string, body?: unknown): Promise<any> {
    const res = await send(method, path, body);
    if (res.status < 200 || res.status > 299) {
      throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    }
    return res.body;
  }
  return { jar, send, ok };
}
export type Browser = ReturnType<typeof browser>;

/** A phone that scanned a code. `visit` is its table. */
export async function scan(base: string, code: string, address: string) {
  const phone = browser(base, DINER_ORIGIN, address);
  await phone.ok('GET', `/api/public/${code}`);
  await phone.ok('GET', `/api/public/${code}/docks/qr/place`);
  const { visitId } = await phone.ok('POST', '/api/visits', { code });
  const at = `/api/visits/${visitId}/docks/qr`;
  return {
    ...phone,
    visitId: visitId as string,
    at,
    call: (method: string, path: string, body?: unknown) => phone.send(method, at + path, body),
    get: (path: string) => phone.ok('GET', at + path),
    post: (path: string, body: unknown) => phone.ok('POST', at + path, body),
  };
}
export type Phone = Awaited<ReturnType<typeof scan>>;

export const dish = (itemId: string, count = 1) => ({
  lineId: randomUUID(),
  itemId,
  variantId: null,
  choices: [],
  amount: { unit: 'piece', count },
  note: null,
});

/** A `DockWorld`, or one in another program. */
export interface TestServer extends Pick<DockWorld, 'addRestaurant'> {
  otp(email: string): string | undefined | Promise<string | undefined>;
}

let networks = 0;

/** A restaurant with a menu, its tables and their codes, set up by its owner over the network. */
export async function openRestaurant(
  world: TestServer,
  base: string,
  docks: readonly string[],
  { tables = 1, dishes = 2 } = {},
) {
  networks += 1;
  const network = `100.64.${networks >> 8}.${networks & 255}`;
  const made = await world.addRestaurant(['menu', 'qr', ...docks]);
  const signInOwner = async () => {
    const owner = browser(base, STAFF_ORIGIN, network);
    await owner.ok('POST', '/api/auth/email-otp/send', { email: made.email });
    let otp: string | undefined;
    for (let i = 0; i < 100 && otp === undefined; i++) {
      otp = await world.otp(made.email);
      if (otp === undefined) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await owner.ok('POST', '/api/auth/email-otp/verify', { email: made.email, otp });
    await owner.ok('POST', '/api/auth/select-tenant', { tenantId: made.tenantId });
    return owner;
  };
  const owner = await signInOwner();
  await owner.ok('POST', '/api/staff', {
    id: randomUUID(),
    name: 'Meera',
    role: 'owner',
    pin: '2580',
  });
  const waiterId = randomUUID();
  await owner.ok('POST', '/api/staff', {
    id: waiterId,
    name: 'Ravi',
    role: 'waiter',
    pin: '4826',
  });

  const [categoryId, taxId] = [randomUUID(), randomUUID()];
  await owner.ok('POST', '/api/docks/menu/categories', {
    id: categoryId,
    record: { name: 'Food' },
  });
  await owner.ok('POST', '/api/docks/menu/taxes', {
    id: taxId,
    record: { name: 'GST 5%', taxClass: 'gst_5' },
  });
  const addDish = async (name: string, paise: number) => {
    const id = randomUUID();
    await owner.ok('POST', '/api/docks/menu/items', {
      id,
      record: {
        categoryId,
        taxId,
        photoId: null,
        name,
        description: null,
        diet: 'veg',
        soldBy: 'piece',
        channels: ['dine_in'],
        prices: { pricePaise: paise, parcelPaise: null, deliveryPaise: null },
        variants: [],
        groups: [],
        parts: [],
      },
    });
    return id;
  };
  const items: { id: string; paise: number }[] = [];
  for (let i = 0; i < dishes; i++) {
    const paise = 10_000 + i * 100;
    items.push({ id: await addDish(`Dish ${i + 1}`, paise), paise });
  }

  const places = Array.from({ length: tables }, (_, i) => ({
    id: randomUUID(),
    name: `T${i + 1}`,
  }));
  let codes: { placeId: string; code: string }[];
  if (docks.includes('tables')) {
    const sectionId = randomUUID();
    await owner.ok('POST', '/api/docks/tables/tables', {
      id: randomUUID(),
      sections: [{ id: sectionId, name: 'Hall' }],
      tables: places.map((p) => ({ ...p, sectionId, seats: 4, shape: 'square' })),
    });
    const placeIds = places.map((p) => p.id);
    codes = (await owner.ok('POST', '/api/docks/qr/places/codes', { placeIds })).codes;
  } else {
    codes = [];
    for (const place of places) {
      const body = await owner.ok('POST', '/api/docks/qr/places', { ...place, kind: 'table' });
      codes.push({ placeId: place.id, code: body.code.code });
    }
  }
  return {
    ...made,
    owner,
    items,
    addDish,
    tables: places.map((place) => {
      const code = codes.find((c) => c.placeId === place.id)?.code;
      if (code === undefined) throw new Error('No code');
      return { ...place, code };
    }),
    /** Another till, with the waiter signed in by PIN. Two at most: emails with a code are limited. */
    async waiter() {
      const till = await signInOwner();
      await till.ok('POST', '/api/devices', {
        id: randomUUID(),
        name: `Till ${randomUUID().slice(0, 4)}`,
        outletId: made.outletId,
      });
      await till.ok('POST', '/api/staff-session', { staffId: waiterId, pin: '4826' });
      return till;
    },
  };
}
export type Restaurant = Awaited<ReturnType<typeof openRestaurant>>;

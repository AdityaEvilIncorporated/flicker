import type { Look } from './look';

/**
 * What a diner's phone gets, all of it in one answer so that a visit costs one request. Prices are
 * in paise. `price` is for eating here and `parcel` for taking away; null where it is not sold so.
 *
 * Phones keep a copy. When a shape here changes, change the version in `ui/public/load.ts`.
 */
export interface PublicPrices {
  readonly price: number | null;
  readonly parcel: number | null;
}

export interface PublicVariant extends PublicPrices {
  readonly id: string;
  readonly name: string;
  readonly soldOut: boolean;
}

export interface PublicChoice {
  readonly id: string;
  readonly name: string;
  readonly price: number;
  readonly soldOut: boolean;
}

export interface PublicGroup {
  readonly id: string;
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly choices: readonly PublicChoice[];
}

/** An item with variants has no price of its own: both of its prices are null. */
export interface PublicItem extends PublicPrices {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly diet: 'veg' | 'egg' | 'non_veg';
  /** By weight, prices are for one kilogram. */
  readonly unit: 'piece' | 'weight';
  readonly photo: string | null;
  readonly soldOut: boolean;
  readonly taxIncluded: boolean;
  readonly variants: readonly PublicVariant[];
  readonly groups: readonly PublicGroup[];
  /** What a combo holds, such as "2 x Idli". */
  readonly parts: readonly string[];
}

export interface PublicMenu {
  readonly restaurant: string;
  /** What else has pages for guests here. Missing in a copy from before. */
  readonly docks?: readonly string[];
  readonly look: Look;
  /** Digits with the country code, or null while WhatsApp ordering is off. */
  readonly whatsapp: string | null;
  /** Which orders the restaurant takes on that number. */
  readonly orders: {
    readonly takeaway: boolean;
    /** The restaurant chose to take takeaway orders on its own screens. */
    readonly takeawayInApp: boolean;
    readonly table: boolean;
  };
  readonly categories: readonly {
    readonly id: string;
    readonly name: string;
    readonly items: readonly PublicItem[];
  }[];
}

/**
 * The number as `wa.me` takes it, or null when it cannot be one. Ten digits are an Indian mobile
 * number; any other number needs its country code.
 */
export function whatsappDigits(typed: string): string | null {
  const bare = typed.replace(/[\s().-]/g, '');
  if (/^[6-9]\d{9}$/.test(bare)) return `91${bare}`;
  const digits = bare.replace(/^\+/, '');
  return /^[1-9]\d{10,14}$/.test(digits) ? digits : null;
}

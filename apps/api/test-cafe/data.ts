/** Everything in the test restaurant. All of it is invented: no real person, number or business. */

export const CAFE = {
  name: 'TEST CAFE (made-up data)',
  city: 'Jaipur',
  legal: {
    legalName: 'Test Cafe, not a real business',
    address: '1 Example Road, Jaipur 302001',
    fssai: '12345678901234',
  },
} as const;

export const ROLES = ['owner', 'manager', 'cashier', 'waiter', 'kitchen'] as const;
export type Role = (typeof ROLES)[number];
export const NAMES: Readonly<Record<Role, string>> = {
  owner: 'Test Owner',
  manager: 'Test Manager',
  cashier: 'Test Cashier',
  waiter: 'Test Waiter',
  kitchen: 'Test Kitchen',
};

export interface Dish {
  readonly name: string;
  /** Rupees: one price, or one for each size. */
  readonly price: number | Readonly<Record<string, number>>;
  readonly parcel?: number;
  readonly diet?: 'veg' | 'egg' | 'non_veg';
  readonly about?: string;
  /** Sold by weight, priced for a kilogram. */
  readonly weight?: true;
  readonly pick?: {
    readonly name: string;
    readonly min: number;
    readonly max: number;
    readonly from: Readonly<Record<string, number>>;
  };
  /** A combo: what is always in it. */
  readonly parts?: readonly string[];
}

export const MENU: Readonly<Record<string, readonly Dish[]>> = {
  Starters: [
    { name: 'Paneer tikka', price: { Half: 160, Full: 280 }, about: 'Grilled, with mint chutney' },
    { name: 'Masala papad', price: 45 },
    { name: 'Chicken 65', price: 260, diet: 'non_veg', about: 'Hot' },
    { name: 'Egg bhurji', price: 120, diet: 'egg' },
  ],
  'Main course': [
    { name: 'Dal makhani', price: 220, parcel: 230 },
    { name: 'Paneer butter masala', price: 270, parcel: 280 },
    { name: 'Veg biryani', price: { Half: 150, Full: 240 } },
    { name: 'Chicken curry', price: 320, diet: 'non_veg' },
  ],
  Breads: [
    {
      name: 'Butter naan',
      price: 50,
      pick: { name: 'Extras', min: 0, max: 2, from: { Garlic: 10, Cheese: 35 } },
    },
    { name: 'Tandoori roti', price: 20 },
  ],
  Drinks: [
    { name: 'Masala chai', price: 30, parcel: 35 },
    {
      name: 'Lassi',
      price: { Small: 60, Large: 90 },
      pick: { name: 'Flavour', min: 1, max: 1, from: { Sweet: 0, Salted: 0 } },
    },
    { name: 'Fresh lime soda', price: 70 },
  ],
  Sweets: [
    { name: 'Gulab jamun', price: 80, about: 'Two pieces' },
    { name: 'Kaju katli', price: 960, weight: true },
  ],
  Combos: [
    {
      name: 'Lunch thali',
      price: 240,
      about: 'Dal makhani, two rotis and gulab jamun',
      parts: ['Dal makhani', 'Tandoori roti', 'Tandoori roti', 'Gulab jamun'],
    },
  ],
};

/** Name of the section, then its tables with their seats. */
export const FLOOR: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'Ground floor': { T1: 2, T2: 4, T3: 4, T4: 6 },
  Terrace: { R1: 4, R2: 8 },
};

export const STATIONS = [
  { name: 'Tandoor', minutes: 12, categories: ['Breads'] },
  { name: 'Drinks counter', minutes: 5, categories: ['Drinks'] },
] as const;

/** What the server answers and the screens show. All amounts are whole paise. Nothing here runs Zod. */
export const EXPENSE_KINDS = [
    'ingredients',
    'salaries',
    'rent',
    'power',
    'supplies',
    'repairs',
    'advertising',
    'fees',
    'other',
];
/** Also the names of the ledgers in Tally. */
export const EXPENSE = {
    ingredients: 'Ingredients',
    salaries: 'Salaries',
    rent: 'Rent',
    power: 'Electricity, gas and water',
    supplies: 'Packing and cleaning',
    repairs: 'Repairs',
    advertising: 'Advertising',
    fees: 'Fees and licences',
    other: 'Other expenses',
};
export const PAID_BY = ['cash', 'upi', 'card', 'bank'];
export const PAID = {
    cash: 'Cash',
    upi: 'UPI',
    card: 'Card',
    bank: 'Bank transfer',
};

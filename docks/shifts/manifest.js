export const shiftsManifest = {
    id: 'shifts',
    number: 9,
    name: 'Shifts and cash',
    screens: [],
    tables: [
        'dk_shifts_accounts',
        'dk_shifts_shifts',
        'dk_shifts_cash',
        'dk_shifts_moves',
        'dk_shifts_handovers',
        'dk_shifts_events',
    ],
    capabilities: {
        provides: ['shifts.records'],
        requires: [],
    },
    requiresDocks: [],
    usesDocks: ['payments', 'billing', 'orders', 'tables'],
    events: {
        sends: [],
        consumes: [],
    },
    settings: {
        pettyCashLimit: {
            label: 'Petty cash a cashier may pay out at once without a manager, in rupees',
            type: 'number',
            default: 500,
        },
    },
    setupQuestions: [],
    offline: {
        mode: 'queue',
        qrSupported: false,
    },
    behaviour: {
        alone: 'Staff count the drawer and type the cash sales. With Payments, those are known.',
        whenOff: 'No shift can be opened or changed. Old ones stay readable.',
    },
};

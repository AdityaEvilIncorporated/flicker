export const barManifest = {
    id: 'bar',
    number: 20,
    name: 'Bar',
    screens: [],
    tables: [
        'dk_bar_rules',
        'dk_bar_dry_days',
        'dk_bar_drinks',
        'dk_bar_sizes',
        'dk_bar_tabs',
        'dk_bar_lines',
        'dk_bar_bills',
        'dk_bar_payments',
        'dk_bar_moves',
    ],
    capabilities: {
        provides: ['bar.money'],
        requires: [],
    },
    requiresDocks: [],
    usesDocks: ['tables'],
    events: {
        sends: [],
        consumes: [],
    },
    settings: {},
    setupQuestions: [],
    offline: {
        mode: 'queue',
        qrSupported: false,
    },
    behaviour: {
        alone: 'A tab is named by staff, and the bar makes and takes its own bills.',
        whenOff: 'Nothing is sold, billed or counted. Tabs, bills and bottles stay readable.',
    },
};

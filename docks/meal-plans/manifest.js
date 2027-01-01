export const mealPlansManifest = {
    id: 'meal-plans',
    number: 21,
    name: 'Meal plans',
    screens: [],
    tables: [
        'dk_meal_plans_plans',
        'dk_meal_plans_guests',
        'dk_meal_plans_passes',
        'dk_meal_plans_meals',
        'dk_meal_plans_taken_back',
        'dk_meal_plans_pauses',
        'dk_meal_plans_resumes',
        'dk_meal_plans_ends',
        'dk_meal_plans_reminders',
    ],
    capabilities: {
        provides: [],
        requires: [],
    },
    requiresDocks: [],
    usesDocks: [],
    events: {
        sends: [],
        consumes: [],
    },
    settings: {},
    setupQuestions: [],
    offline: {
        mode: 'none',
        qrSupported: false,
    },
    behaviour: {
        alone: 'Plans are sold and meals are used without any other feature.',
        whenOff: 'Nothing is sold and no meal is used. Plans and meals stay readable for staff.',
    },
};

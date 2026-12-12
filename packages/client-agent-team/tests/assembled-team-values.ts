/**
 * The fixture's two named models and the provider route they belong to.
 *
 * A separate module because the jsdom journey shares these names with the node-side Host setup,
 * and that setup imports `profile-boot`, which cannot be loaded under the jsdom transform.
 */

/** The fixture-owned provider route: a throwaway home holds no credentials, and this journey needs a choice. */
export const FIXTURE_PROVIDER = 'assembled-fixture'
/** The model the seeded profile pins, i.e. what the revision alone would give the Member. */
export const TEMPLATE_MODEL = 'fixture-template'
/** The model the Human picks in the dialog, i.e. the explicit target the read-back must show. */
export const CHOSEN_MODEL = 'fixture-chosen'

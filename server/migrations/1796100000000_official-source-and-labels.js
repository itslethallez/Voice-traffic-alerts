/**
 * Stage 6: official state road-agency alerts.
 *
 * - source 'official' (Transport for NSW, DTP Victoria, TMR Queensland...).
 * - street: the road the alert is on, so the app can say "on Hume Highway"
 *   instead of guessing a suburb. A place name - a location fact, never a
 *   person's detail.
 * - subtype: what kind of hazard ('FLOOD', 'FIRE', 'ROAD_DAMAGE'...), which
 *   the reroute offer and the wording key on.
 * - authority: who published it, for "Official · Transport for NSW".
 *
 * All three nullable: every existing source keeps writing what it wrote.
 */
exports.up = (pgm) => {
  pgm.sql(`ALTER TABLE alerts DROP CONSTRAINT alerts_source_check`);
  pgm.sql(`
    ALTER TABLE alerts ADD CONSTRAINT alerts_source_check
      CHECK (source IN ('crowd_api', 'police_notice', 'fixed_db', 'fb_agent', 'user_report', 'official'))
  `);
  pgm.sql(`ALTER TABLE alerts ADD COLUMN street TEXT, ADD COLUMN subtype TEXT, ADD COLUMN authority TEXT`);
  // The runner closes an authority's alerts that dropped out of its feed.
  pgm.sql(`CREATE INDEX alerts_authority_live_idx ON alerts (authority, expires_at) WHERE source = 'official'`);
};

exports.down = (pgm) => {
  pgm.sql(`DELETE FROM alerts WHERE source = 'official'`);
  pgm.sql(`DROP INDEX alerts_authority_live_idx`);
  pgm.sql(`ALTER TABLE alerts DROP COLUMN street, DROP COLUMN subtype, DROP COLUMN authority`);
  pgm.sql(`ALTER TABLE alerts DROP CONSTRAINT alerts_source_check`);
  pgm.sql(`
    ALTER TABLE alerts ADD CONSTRAINT alerts_source_check
      CHECK (source IN ('crowd_api', 'police_notice', 'fixed_db', 'fb_agent', 'user_report'))
  `);
};

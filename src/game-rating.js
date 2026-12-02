function isZaizaiLadder(gameId, season) {
  return gameId === 'zaizai' && season === 'alltime';
}

function initialRating(gameId, season) {
  return isZaizaiLadder(gameId, season) || (gameId === 'siege' && season === 'alltime') ? 1200 : 1000;
}

function zaizaiMigrationReview(db) {
  return db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM results r JOIN matches m USING (game_id, match_id)
        WHERE r.game_id = 'zaizai' AND m.season = 'alltime' AND r.rating_delta <> 0) AS nonzeroResults,
      (SELECT COUNT(*) FROM profiles
        WHERE game_id = 'zaizai' AND season = 'alltime' AND rating <> 1000) AS unexpectedProfiles
  `).get();
}

function migrateZaizaiLadder(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    let ready = db.prepare('PRAGMA user_version').get().user_version === 2;
    if (!ready) {
      const { nonzeroResults, unexpectedProfiles } = zaizaiMigrationReview(db);
      if (nonzeroResults || unexpectedProfiles) {
        console.warn(`Zaizai ladder migration blocked: ${nonzeroResults} nonzero results, ${unexpectedProfiles} unexpected profiles. Run zaizai:check before migrating.`);
      } else {
        db.prepare("UPDATE profiles SET rating = ? WHERE game_id = 'zaizai' AND season = 'alltime' AND rating = 1000")
          .run(initialRating('zaizai', 'alltime'));
        db.exec('PRAGMA user_version = 2');
        ready = true;
      }
    }
    db.exec('COMMIT');
    return ready;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = { isZaizaiLadder, initialRating, zaizaiMigrationReview, migrateZaizaiLadder };

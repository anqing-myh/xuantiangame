const { initialRating } = require('./game-rating');

const GROUPS = [
  { id: 'expert', name: '专家' },
  { id: 'tongxuan', name: '通玄' },
  { id: 'p2p', name: '联机' }
];

function siegeProfile(store, userId) {
  const rows = store.all(`
    WITH classified AS (
      SELECT r.match_id AS matchId, r.outcome, r.rating_delta AS ratingDelta,
        CASE
          WHEN json_extract(r.details, '$.mode') = 'pve'
            AND json_extract(r.details, '$.difficulty') IN ('expert', 'tongxuan')
            THEN json_extract(r.details, '$.difficulty')
          WHEN json_extract(r.details, '$.mode') = 'p2p'
            AND json_extract(r.details, '$.difficulty') IS NULL THEN 'p2p'
        END AS bucket,
        CASE WHEN json_type(r.details, '$.playedAt') = 'integer'
          AND json_extract(r.details, '$.playedAt') BETWEEN 0 AND 8640000000000000
          THEN json_extract(r.details, '$.playedAt') ELSE m.created_at END AS playedAt,
        CASE WHEN json_type(r.details, '$.selfArea') IN ('integer', 'real')
          THEN json_extract(r.details, '$.selfArea') END AS selfArea,
        CASE WHEN json_type(r.details, '$.opponentArea') IN ('integer', 'real')
          THEN json_extract(r.details, '$.opponentArea') END AS opponentArea
      FROM results r JOIN matches m USING (game_id, match_id)
      WHERE r.user_id = ? AND r.game_id = 'siege' AND m.season = 'alltime'
    ), ranked AS (
      SELECT *,
        ROW_NUMBER() OVER (PARTITION BY bucket ORDER BY playedAt DESC, matchId DESC) AS position,
        COUNT(*) OVER grouped AS games,
        SUM(outcome = 'win') OVER grouped AS wins,
        SUM(outcome = 'loss') OVER grouped AS losses,
        SUM(outcome = 'draw') OVER grouped AS draws
      FROM classified WHERE bucket IS NOT NULL
      WINDOW grouped AS (PARTITION BY bucket)
    )
    SELECT * FROM ranked WHERE position <= 20 ORDER BY bucket, position
  `, userId);

  const groups = GROUPS.map(({ id, name }) => {
    const records = rows.filter((row) => row.bucket === id);
    const { games, wins, losses, draws } = records[0] ?? { games: 0, wins: 0, losses: 0, draws: 0 };
    const recent = records.map(({ outcome, playedAt, ratingDelta, selfArea, opponentArea }) => ({
      outcome, playedAt, ratingDelta: id === 'p2p' ? ratingDelta : 0, selfArea, opponentArea
    }));
    return { id, name, games, wins, losses, draws, winRate: games ? wins / games : null, recent };
  });
  return { id: 'siege', name: '围城', ladder: initialRating('siege', 'alltime'), groups };
}

module.exports = { siegeProfile };

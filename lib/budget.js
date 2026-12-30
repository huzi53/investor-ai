// The site's daily limit on paid AI calls, counted in the Cloudflare D1 database (binding DB). D1 runs one query at a
// time and this is one statement, so two visitors asking at once can never both take the last call.
// The dollar limit in the Claude Console is the second lock: this one counts calls, not money.
export const AI_CALLS_PER_DAY = 200;

// True when this call is within today's limit. Throws when the database does not answer, so no uncounted call is made.
export async function takeAiCall(db, limit = AI_CALLS_PER_DAY, day = new Date().toISOString().slice(0, 10)) {
  const [, row] = await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS ai_calls (day TEXT PRIMARY KEY, n INTEGER NOT NULL)'),
    db.prepare('INSERT INTO ai_calls (day, n) VALUES (?1, 1) ON CONFLICT (day) DO UPDATE SET n = n + 1 WHERE n < ?2 RETURNING n').bind(day, limit),
  ]);
  return row.results.length === 1;
}

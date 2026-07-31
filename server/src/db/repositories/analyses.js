import { query } from '../pool.js';

export async function insertAnalysis(frameId, analysis) {
  const { rows } = await query(
    `INSERT INTO frame_analyses (
        frame_id, provider, model, source, reused_from_frame_id,
        category, activity, app_guess, summary, entities, confidence,
        sensitive, latency_ms
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     ON CONFLICT (frame_id) DO UPDATE SET
        provider   = EXCLUDED.provider,
        model      = EXCLUDED.model,
        source     = EXCLUDED.source,
        category   = EXCLUDED.category,
        activity   = EXCLUDED.activity,
        app_guess  = EXCLUDED.app_guess,
        summary    = EXCLUDED.summary,
        entities   = EXCLUDED.entities,
        confidence = EXCLUDED.confidence,
        sensitive  = EXCLUDED.sensitive,
        latency_ms = EXCLUDED.latency_ms
     RETURNING id, frame_id, category, source, sensitive`,
    [
      frameId,
      analysis.provider,
      analysis.model ?? null,
      analysis.source ?? 'model',
      analysis.reusedFromFrameId ?? null,
      analysis.category,
      analysis.activity ?? null,
      analysis.appGuess ?? null,
      analysis.summary ?? null,
      JSON.stringify(analysis.entities ?? []),
      analysis.confidence ?? null,
      analysis.sensitive ?? false,
      analysis.latencyMs ?? null,
    ],
  );
  return rows[0];
}

export async function getAnalysisByFrame(frameId) {
  const { rows } = await query('SELECT * FROM frame_analyses WHERE frame_id = $1', [frameId]);
  return rows[0] ?? null;
}

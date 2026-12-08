# Career Radar — preview

This branch adds an outlined Radar button beside Today and a one-card review queue. Live opportunities are stored in a private per-user table; explicitly labelled sample mode remains available when the live table is unavailable. Adding a sample task never writes to the real task database.

The intended live feed contract is a per-user `career_opportunities` table, with `id`, `user_id`, `title`, `organization`, `category`, `description`, `relevance`, `deadline`, `source_url`, `suggested_goal_id`, `decision`, and `created_at`. Agents should use a stable source identity to deduplicate, update listing facts without overwriting decisions, and write only verified Career opportunities. Decision values are `later`, `dismissed`, `added`, or null for unreviewed.

The live task path uses a transactional, authenticated `career_opportunity_add_task` database function that checks ownership, active Career goal membership, and idempotency (using the existing task `source_ref` contract), then inserts one task and marks the opportunity added. The additive `career_opportunity_radar` migration is installed, but no scheduler or automatic task creation is enabled.

Demo decisions persist per signed-in account on the device and can be reset in Radar. Live decisions sync to the private database table. Imported Portal records keep their original score (`portal_fit` and `portal_assessment`), stage (`source_stage`) and timing text (`closing_note`); closed, applied, in-progress and expired records appear in Archive. No private listing data is committed to Git.

The queue defaults to one card or switches to a ranked list. The card shows one short description. Name the opportunity and give a concrete reason it matters in one or two sentences. Keep decisions, deadlines, and application logistics in their own fields. Source links should resolve to the original listing; sample source links and sample dates are illustrative. The optional `timeline` array uses `{ label, date }` entries with ISO dates; `deadline` is the official application cutoff. The optional `assessment` object contains 0–100 ratings for goalFit (40%), strategicValue (25%), feasibility (20%), timing (15%). The UI calculates the weighted overall score; unassessed listings stay unscored. The ranking is independent of Align goal health.

Radar-created tasks snapshot the source URL, score, assessment, relevance, description and official timing in `habits.note`. Notes remain editable and are not refreshed when Radar listings change. Task due dates remain separate from official deadlines.

Removing a listing deletes its Radar record. A future search can add the same verified listing again if no existing task covers it. Searches retain decisions on records that still exist.

# Career Radar — preview

This branch adds an outlined Radar button beside Today and a one-card review queue. It starts with explicitly labelled sample opportunities; adding a sample task does not write to Align's real task database.

The intended live feed contract is a per-user `career_opportunities` table, with `id`, `user_id`, `title`, `organization`, `category`, `description`, `relevance`, `deadline`, `source_url`, `suggested_goal_id`, `decision`, and `created_at`. Agents should use a stable source identity to deduplicate, update listing facts without overwriting decisions, and write only verified Career opportunities. Decision values are `later`, `dismissed`, `added`, or null for unreviewed.

The live task path expects a transactional, authenticated `career_opportunity_add_task` database function that checks ownership, active Career goal membership, and idempotency (using the existing task `source_ref` contract), then inserts one task and marks the opportunity added. No production database migration or scheduler is enabled by this preview; these require verification before merge.

Demo decisions persist per signed-in account on the device and can be reset in Radar. Live decisions will be synced by the database once the contract is implemented.

The queue defaults to one card or switches to a ranked list. Source links should resolve to the original listing; sample source links and sample dates are illustrative. The optional `timeline` array uses `{ label, date }` entries with ISO dates; `deadline` is the official application cutoff. The optional `assessment` object contains 0–100 ratings for goalFit (40%), strategicValue (25%), feasibility (20%), timing (15%). The UI calculates the weighted overall score; unassessed listings stay unscored. The ranking is independent of Align goal health.

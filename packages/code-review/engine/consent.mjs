// Adapted from sarashina-reviewers (MIT); see packages/code-review/NOTICE.

// Repository policy must come from its trusted default branch. Owner policy must
// come from the receiver's own settings, never from the reviewed checkout/job.
// The runner supplies these loaders; re-read on every attempt (including retries).
export async function requireConsent(engine, loadRepository, loadOwner) {
  if (engine.trainsOnInput === false) return;
  if (engine.trainsOnInput !== true) throw new Error('unknown_training_policy');
  let repo, owner;
  try {
    repo = await loadRepository();
    owner = await loadOwner();
  } catch { throw new Error('consent_unavailable'); }
  if (repo?.engines?.[engine.id]?.allowTraining !== true ||
      owner?.engines?.[engine.id]?.allowTraining !== true) {
    throw new Error('training_consent_required');
  }
}

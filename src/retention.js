export const MODES = {
  none: 'Retain none (delete everything)',
  lastRuns: 'Retain last X runs',
  lastSuccessfulRuns: 'Retain last X successful runs',
  lastSuccessfulRunsWithArtifacts: 'Retain last X successful runs that have artifacts',
  lastDays: 'Retain runs from last X days',
  lastDaysWithArtifacts: 'Retain runs from last X days that have artifacts',
};

export const TARGETS = {
  runs: 'Workflow runs (removes logs and artifacts with them)',
  logs: 'Logs only (keeps runs and artifacts)',
  artifacts: 'Artifacts only (keeps runs and logs)',
};

const needsCount = (mode) => ['lastRuns', 'lastSuccessfulRuns', 'lastSuccessfulRunsWithArtifacts'].includes(mode);
const needsDays = (mode) => ['lastDays', 'lastDaysWithArtifacts'].includes(mode);
export const modeUsesArtifacts = (mode) => mode.endsWith('WithArtifacts');

export function validatePolicy(policy) {
  if (!MODES[policy.mode]) throw new Error(`Unknown retention mode "${policy.mode}". Valid: ${Object.keys(MODES).join(', ')}`);
  if (needsCount(policy.mode) && !(Number.isInteger(policy.count) && policy.count >= 0)) {
    throw new Error(`Retention mode "${policy.mode}" needs a non-negative integer "count"`);
  }
  if (needsDays(policy.mode) && !(Number(policy.days) >= 0)) {
    throw new Error(`Retention mode "${policy.mode}" needs a non-negative "days"`);
  }
}

function pickRetained(runs, artifactRunIds, policy, now) {
  const retained = new Set();
  const hasArtifacts = (r) => artifactRunIds.has(r.id);
  const isSuccess = (r) => r.conclusion === 'success';
  const isSettled = (r) => r.status === 'completed';

  runs.filter((r) => !isSettled(r)).forEach((r) => retained.add(r.id));

  const settled = runs.filter(isSettled);
  const take = (list) => list.slice(0, policy.count).forEach((r) => retained.add(r.id));

  switch (policy.mode) {
    case 'none':
      break;
    case 'lastRuns':
      take(settled);
      break;
    case 'lastSuccessfulRuns':
      take(settled.filter(isSuccess));
      break;
    case 'lastSuccessfulRunsWithArtifacts':
      take(settled.filter((r) => isSuccess(r) && hasArtifacts(r)));
      break;
    case 'lastDays':
    case 'lastDaysWithArtifacts': {
      const cutoff = now - policy.days * 86400000;
      const needArtifacts = policy.mode === 'lastDaysWithArtifacts';
      settled
        .filter((r) => new Date(r.created_at).getTime() >= cutoff)
        .filter((r) => !needArtifacts || hasArtifacts(r))
        .forEach((r) => retained.add(r.id));
      break;
    }
  }
  return retained;
}

export function applyRetention(runs, artifactRunIds, policy, now = Date.now()) {
  const sorted = [...runs].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const groups = policy.perWorkflow
    ? Object.values(Object.groupBy(sorted, (r) => r.workflow_id))
    : [sorted];

  const keep = [];
  const remove = [];
  for (const group of groups) {
    const retained = pickRetained(group, artifactRunIds, policy, now);
    for (const run of group) (retained.has(run.id) ? keep : remove).push(run);
  }
  return { keep, remove };
}

export function describePolicy(policy) {
  const scope = policy.perWorkflow ? ' (per workflow)' : '';
  const base = MODES[policy.mode].replace('X', policy.mode.startsWith('lastDays') ? policy.days : policy.count);
  return `${base}${scope}`;
}

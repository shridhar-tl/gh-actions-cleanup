import { applyRetention, modeUsesArtifacts } from './retention.js';
import { listRuns, listArtifacts, deleteRun, deleteLogs, deleteArtifact } from './github.js';

const CONCURRENCY = 5;

async function pool(items, worker) {
  let index = 0;
  const results = [];
  async function lane() {
    while (index < items.length) {
      const item = items[index++];
      results.push(await worker(item));
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, lane));
  return results;
}

const ignorable = (err) => err.status === 404 || err.status === 410;

async function safely(fn) {
  try {
    await fn();
    return { ok: true };
  } catch (err) {
    if (ignorable(err)) return { ok: true, skipped: true };
    return { ok: false, error: err.message };
  }
}

export async function planRepo(octokit, fullName, policy, target) {
  const [owner, repo] = fullName.split('/');
  const runs = await listRuns(octokit, owner, repo);
  const needArtifacts = modeUsesArtifacts(policy.mode) || target === 'artifacts';
  const artifacts = needArtifacts ? await listArtifacts(octokit, owner, repo) : [];
  const artifactRunIds = new Set(artifacts.map((a) => a.workflow_run?.id).filter(Boolean));
  const { keep, remove } = applyRetention(runs, artifactRunIds, policy);
  const removeIds = new Set(remove.map((r) => r.id));
  const artifactsToDelete = target === 'artifacts' ? artifacts.filter((a) => removeIds.has(a.workflow_run?.id)) : [];
  return { owner, repo, fullName, total: runs.length, keep, remove, artifactsToDelete };
}

export async function executePlan(octokit, plan, target) {
  const { owner, repo } = plan;
  let jobs;
  if (target === 'runs') jobs = plan.remove.map((r) => () => deleteRun(octokit, owner, repo, r.id));
  else if (target === 'logs') jobs = plan.remove.map((r) => () => deleteLogs(octokit, owner, repo, r.id));
  else jobs = plan.artifactsToDelete.map((a) => () => deleteArtifact(octokit, owner, repo, a.id));

  let done = 0;
  const failures = [];
  await pool(jobs, async (job) => {
    const result = await safely(job);
    if (result.ok) done++;
    else failures.push(result.error);
    process.stdout.write(`\r  ${done + failures.length}/${jobs.length}`);
  });
  if (jobs.length) process.stdout.write('\n');
  return { done, failures };
}

export function plannedCount(plan, target) {
  return target === 'artifacts' ? plan.artifactsToDelete.length : plan.remove.length;
}

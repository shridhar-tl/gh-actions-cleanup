import { Octokit } from '@octokit/rest';
import { throttling } from '@octokit/plugin-throttling';

const ThrottledOctokit = Octokit.plugin(throttling);

export function createClient(token) {
  return new ThrottledOctokit({
    auth: token,
    userAgent: 'gh-actions-cleaner',
    throttle: {
      onRateLimit: (retryAfter, options, _octokit, retryCount) => {
        console.log(`  Rate limit hit on ${options.method} ${options.url}. Waiting ${retryAfter}s...`);
        return retryCount < 5;
      },
      onSecondaryRateLimit: (retryAfter, options, _octokit, retryCount) => {
        console.log(`  Secondary rate limit on ${options.method} ${options.url}. Waiting ${retryAfter}s...`);
        return retryCount < 5;
      },
    },
  });
}

export async function authenticate(octokit) {
  const res = await octokit.rest.users.getAuthenticated();
  const scopes = (res.headers['x-oauth-scopes'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return { login: res.data.login, scopes };
}

export async function listAccountRepos(octokit, account, me) {
  if (account.toLowerCase() === me.toLowerCase()) {
    return octokit.paginate(octokit.rest.repos.listForAuthenticatedUser, { affiliation: 'owner', per_page: 100 });
  }
  try {
    return await octokit.paginate(octokit.rest.repos.listForOrg, { org: account, type: 'all', per_page: 100 });
  } catch (err) {
    if (err.status !== 404) throw err;
    return octokit.paginate(octokit.rest.repos.listForUser, { username: account, type: 'owner', per_page: 100 });
  }
}

export async function listRuns(octokit, owner, repo) {
  return octokit.paginate(octokit.rest.actions.listWorkflowRunsForRepo, { owner, repo, per_page: 100 });
}

export async function listArtifacts(octokit, owner, repo) {
  const artifacts = await octokit.paginate(octokit.rest.actions.listArtifactsForRepo, { owner, repo, per_page: 100 });
  return artifacts.filter((a) => !a.expired);
}

export const deleteRun = (octokit, owner, repo, runId) =>
  octokit.rest.actions.deleteWorkflowRun({ owner, repo, run_id: runId });

export const deleteLogs = (octokit, owner, repo, runId) =>
  octokit.rest.actions.deleteWorkflowRunLogs({ owner, repo, run_id: runId });

export const deleteArtifact = (octokit, owner, repo, artifactId) =>
  octokit.rest.actions.deleteArtifact({ owner, repo, artifact_id: artifactId });

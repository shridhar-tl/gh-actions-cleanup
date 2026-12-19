# gh-actions-cleaner

CLI that bulk-deletes GitHub Actions workflow runs, logs and artifacts across multiple repositories, retaining recent ones according to a policy.

## Requirements

- Node.js 18+ (20+ recommended)
- GitHub personal access token
  - Classic: `repo` and `workflow` scopes
  - Fine-grained: Actions read/write on the target repositories

## Install

```
npm install
```

## Usage

```
npm start                              # interactive
npm run dry                            # force dry run (nothing deleted)
node src/index.js --config my.json     # use a specific config file
```

Flow:

1. Prompts for the token (masked, never stored) and verifies it.
2. Resolves repositories:
   - `accounts`: lists every non-archived repository of the account/org and lets you tick the ones to clean.
   - `repositories`: used directly.
3. Applies the retention policy to each repository and prints how many items would be deleted.
4. Dry run: stops there. Live run: asks for confirmation, then deletes.

## Config (optional)

`config.json` in the project folder is loaded automatically if present. Without it, every value is asked at runtime. Values missing from the config are asked at runtime.

```json
{
  "accounts": ["my-org-or-username"],
  "repositories": ["owner/repo-one", "owner/repo-two"],
  "retention": { "mode": "lastSuccessfulRuns", "count": 5, "perWorkflow": false },
  "target": "runs",
  "dryRun": true
}
```

| Key | Description |
| --- | --- |
| `accounts` | Users/orgs whose repositories are listed for selection. |
| `repositories` | `owner/repo` entries cleaned without selection. Also pre-ticked if they appear in an account list. |
| `retention` | See below. |
| `target` | `runs`, `logs` or `artifacts`. |
| `dryRun` | `true` previews only. |

See `config.example.json`.

## Retention modes

Everything not retained is deleted.

| `mode` | Extra field | Retains |
| --- | --- | --- |
| `none` | | Nothing: deletes every completed run |
| `lastRuns` | `count` | Newest X completed runs |
| `lastSuccessfulRuns` | `count` | Newest X successful runs |
| `lastSuccessfulRunsWithArtifacts` | `count` | Newest X successful runs that still have artifacts |
| `lastDays` | `days` | Runs created in the last X days |
| `lastDaysWithArtifacts` | `days` | Runs created in the last X days that have artifacts |

- To clear everything, use `"mode": "none"` (or pick "Retain none" at the prompt). Combine with `target`: `runs` wipes runs, logs and artifacts; `logs` or `artifacts` wipes only that part.
- `perWorkflow: true` applies the policy to each workflow separately instead of across the whole repository.
- Queued and in-progress runs are never deleted, even with `none`.
- Expired artifacts are ignored when checking for artifacts.

## Targets

| `target` | Deletes (for runs not retained) |
| --- | --- |
| `runs` | The run, including its logs and artifacts |
| `logs` | Logs only |
| `artifacts` | Artifacts only |

## Notes

- Deletions are permanent.
- Requests are rate-limit aware and retried automatically.
- A 404/410 on delete (already removed) is treated as success.

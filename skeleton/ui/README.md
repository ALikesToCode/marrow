# @marrow/ui

The shared review screens. Each screen shows what the person can check and decide: every criterion,
each claim with its evidence, each check result, and each verdict with its reason. Only a person
records a verdict.

- `JobList`: every job with its id, title and status. Polls every 30 seconds.
- `ReviewQueue`: jobs with claims awaiting review, each claim with its evidence, checks and the
  verdict form. Polls every 5 seconds and refetches at once after a verdict.
- `JobDetail`: one job's spec, agent run, criteria and claims, with the verdict form on claims
  awaiting review. Polls every 5 seconds until the job is done.

## Wiring it into an app

Create the acting-as store and the API client once, outside render:

```tsx
import {
  createActingAsStore,
  createApiClient,
  JobDetail,
  LabelsProvider,
} from '@marrow/ui';
import '@marrow/ui/styles.css';

const actingAs = createActingAsStore({
  storageKey: 'my-app.acting-as',
  defaultActingAs: { identity: 'reviewer-1', role: 'reviewer' },
});
const client = createApiClient({ baseUrl: '/api', getActingAs: actingAs.get });

<LabelsProvider labels={appDef.labels}>
  <JobDetail
    client={client}
    jobId={jobId}
    actingAsStore={actingAs}
    allowedRoles={appDef.gatePolicy.allowedRoles}
    evidenceRenderers={{ 'quoted-passage': (e) => <blockquote>{String(e.payload)}</blockquote> }}
  />
</LabelsProvider>;
```

- `baseUrl` is where the marrow server is mounted. The client sends the acting identity and role in
  the `X-Acting-Identity` and `X-Acting-Role` headers that the server's demo identity provider
  reads. The switcher is for demos only; it is not an authentication control.
- Links default to `/jobs/<id>` and `/jobs/<id>#marrow-claim-<claimId>`. Pass `jobHref` to
  `JobList` and `claimHref` to `ReviewQueue` to match the app's routes, and `focusClaimId` to
  `JobDetail` when the claim id is not in the URL fragment.
- Wording comes from `LabelsProvider`. Any key the app leaves out falls back to `DEFAULT_LABELS`.
  Spec fields, checks and evidence kinds can be named with `field.<name>`, `check.<name>` and
  `evidenceKind.<name>` keys.
- `styles.css` is plain CSS driven by custom properties (`--marrow-*` and `--focus-ring`). Override
  them, or leave the file out and style the `marrow-*` classes yourself.

## Run the checks

```sh
pnpm --filter @marrow/ui test
pnpm --filter @marrow/ui typecheck
```

The package has no build step. Apps import its TypeScript source through their bundler.

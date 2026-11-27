# @marrow/ui

The shared review screens. Each screen shows what the person can check and decide: every criterion,
each claim with its evidence, each check result, and each verdict with its reason. Only a person
records a verdict.

- `JobList`: every job with its id, title and status. Polls every 30 seconds.
- `ReviewQueue`: jobs with claims awaiting review, each claim with its evidence, checks and the
  verdict form. Polls every 5 seconds and refetches at once after a verdict.
- `JobDetail`: one job, opening with a summary of where each criterion stands (each linking to its
  criterion, with the names of the checks that failed), then its agent run, spec, criteria and
  claims, with the verdict form on claims awaiting review. On a job left running it offers to start
  a new run, which the server allows only once the run is older than its time limit. Polls every 5
  seconds until the job is done.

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
  `evidenceKind.<name>` keys. The job summary uses `overviewHeading` (default "Where each
  criterion stands") and `overviewFailedChecks` (default "Failed:", before the failed checks'
  names). The offer of a new run uses `replaceRunHint` and `replaceRunButton` (default "Start a new
  run").

## Theming

`styles.css` is plain CSS. Its colours, its fonts, the base, title and label sizes, the radius, the
gap and the screen width are custom properties, so an app gives the screens its own look by setting
them on `:root`. Neither app's stylesheet selects a `marrow-*` class. The defaults sit in
`:where(:root)`, so any app rule wins. Newer tokens fall back to older ones, such as `--marrow-link`
to `--marrow-accent` and `--marrow-card-bg` to `--marrow-bg`, so an app that sets only the older
ones still gets a consistent look. The vetting desk and the done-checker each set their own in
`src/web/styles.css`.

| Group | Custom properties |
| --- | --- |
| Type | `--marrow-font`, `--marrow-mono`, `--marrow-heading-font`, `--marrow-heading-weight`, `--marrow-heading-tracking`, `--marrow-reading-font` for criterion wording and quotes, `--marrow-label-font`, `--marrow-label-size`, `--marrow-label-transform`, `--marrow-label-tracking`, `--marrow-font-size`, `--marrow-line-height`, `--marrow-title-size` |
| Colour | `--marrow-text`, `--marrow-muted`, `--marrow-bg`, `--marrow-surface`, `--marrow-border`, `--marrow-control-border`, `--marrow-accent`, `--marrow-accent-text`, `--marrow-link`, and a text and background pair for each status: `--marrow-danger`, `--marrow-success`, `--marrow-attention` and `--marrow-neutral`, each with a `-bg` partner |
| Cards and code | `--marrow-card-bg`, `--marrow-card-shadow`, `--marrow-code-bg`, `--marrow-code-text` |
| Check reasons | `--marrow-check-reason-font`, `-size`, `-space`, `-bg`, `-text` and `-pad`, for the reason under each check's name. The done-checker sets them to show reasons as code blocks |
| Demo controls | `--marrow-demo-bg` and `--marrow-demo-border`, for the "Act as" switch, so it stands apart from the product |
| Shape | `--marrow-radius`, `--marrow-gap`, `--marrow-screen-max`, and `--focus-ring` for the focus outline |

Two more are optional and have no default in `:root`: `--marrow-field-font` and
`--marrow-field-size`, for the values in the job spec's field list. Leave `styles.css` out to style the
`marrow-*` classes yourself.

## Run the checks

```sh
pnpm --filter @marrow/ui test
pnpm --filter @marrow/ui typecheck
```

The package has no build step. Apps import its TypeScript source through their bundler.

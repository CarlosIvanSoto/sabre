# Contributing to sabre-client

Thanks for your interest. `sabre-client` is an independent TypeScript SDK for the Sabre APIs; it is not
an official Sabre product. To report a vulnerability, follow [SECURITY.md](SECURITY.md) instead of
opening an issue.

## Setup

You need Node `>=22.12`.

```sh
npm ci
npm run build
npm test
```

Tests run without Sabre credentials and without network access.

## Branches and pull requests

One task is one issue, one branch, one pull request and one commit on `main`.

1. Open an issue, or pick an existing one, before writing code.
2. Branch from `main` as `<type>/<issue>-<slug>`, for example `fix/123-retry-after-header`.
   External contributors do this in a fork. Do not base work on `legacy/0.2`: it is the previous
   implementation and shares no history with `main`.
3. Use [Conventional Commits](https://www.conventionalcommits.org/):
   `<type>(<scope>): <summary>`, with the scope optional. Add `!` and a `BREAKING CHANGE:` footer for
   breaking changes.
4. Run the [checks](#scripts) locally.
5. Open the pull request against `main` and fill in the template, starting with `Closes #<issue>`.
   Pull requests are squash merged, and the title of the commit on `main` comes from the pull request
   title or, if the branch has a single commit, from that commit. Keep both the same.
6. CI must pass. The maintainer reviews and merges.

The issue and pull request templates are written in Spanish. Their sections about the wiki refer to
a private design wiki; if you do not have access to it, leave them empty and put anything worth
recording in the review notes.

## Scripts

| Script | What it does |
| - | - |
| `npm run lint` | Lints the code |
| `npm run format` | Formats the code |
| `npm run check:portable` | Fails if `src/` uses anything outside Web Standard APIs |
| `npm run typecheck` | Type-checks without emitting |
| `npm run build` | Builds `dist/` |
| `npm test` | Runs the tests once |
| `npm run test:watch` | Runs the tests in watch mode |
| `npm run api:check` | Builds, then fails if the public API differs from the reports in `etc/` |
| `npm run api:update` | Builds, then rewrites the reports in `etc/` |
| `npm run lint:package` | Builds, then checks the package with `publint` and `attw` |

Before opening a pull request:

```sh
npm run lint && npm run check:portable && npm run typecheck && npm run build && npm test
```

CI also runs `api:check` and `lint:package`.

## Source code

- `src/` uses only Web Standard APIs: no `node:*` imports, `Buffer`, `process.env`, `require()` or
  `console`.
- The package is ESM only.
- No secrets or passenger data may reach the logger unredacted.

## Public API

`etc/*.api.md` holds the API Extractor reports for the three entry points: `sabre-client`,
`sabre-client/testing` and `sabre-client/anonymize`. If you change the public API on purpose, run
`npm run api:update` and commit the reports in the same pull request. If a report changed and you did
not expect it, fix the code instead.

## Dependencies and CI

- [Renovate](.github/renovate.json) opens the dependency update pull requests. Nothing is merged
  automatically.
- GitHub Actions are pinned to a full commit SHA, with the release tag in a comment
  (`uses: owner/action@<sha> # v1.2.3`). Pin new ones the same way.
- Workflows run with a read-only token. A job that needs to write declares its own `permissions`.
- `@microsoft/api-extractor` is held to a minor version because an upgrade can change the reports in
  `etc/` without any code change.

## Language

- Exported JSDoc and error messages are written in English.
- Internal comments are written in Spanish. When you touch one, translate it to English.

## Documentation

- [README.md](README.md) and [README.es.md](README.es.md) are both complete. A change that affects
  what they describe updates **both in the same pull request**.
- Changes that users can notice get an entry under `[Unreleased]` in [CHANGELOG.md](CHANGELOG.md).
- Design decisions are recorded as ADRs and cited by ID (`ADR-NNN`) in code, issues and pull
  requests. The full ADRs live in the private design wiki. If a change contradicts one, or needs a
  decision that does not exist yet, raise it in the issue first.

## Tests and fixtures

Tests mock `fetch`. Neither the tests nor CI ever call Sabre.

Responses recorded from Sabre live in `test/fixtures/`, named `<service>.<source>-<case>.json`, where
the source is `sandbox`, `production`, `synthetic` or `wiki-example`.

### Recording

Recording needs your own Sabre credentials and is never required to run the tests.

1. Copy `.env.example` to `.env` and fill it in. Never commit `.env*` files other than
   `.env.example`.
2. `npm run build`.
3. Run the script, for example `node --env-file=.env scripts/record-bfm.mjs`.

**Read the header of a script (`scripts/record-*.mjs`, `scripts/validate-*.mjs`) before running it.**
It says whether it runs against the sandbox (cert) or production, and what it changes: some create
real bookings, issue real tickets in cert, write to queues or modify real reservations in
production.

### Anonymizing

The repository is public, so a fixture must be anonymized before it is committed:

- Passenger data (names, emails, phone numbers, identity documents, birth dates) is replaced with
  synthetic values such as `TEST`/`PASSENGER` and `test@example.com`.
- Credentials, tokens, PCCs, EPR user names, agent sines and agency numbers are removed.
- For data recorded in production, record locators and ticket numbers are replaced too, and dates,
  times and airlines are made fictional.

The recording scripts anonymize before writing, but not all of them cover everything above. Only
`record-daily-sales.mjs`, `validate-daily-sales.mjs`, `validate-queue-process.mjs` and
`validate-update-reservation.mjs` make dates, times and airlines fictional. For data recorded in
production with any other script, or by hand, **do that yourself before committing**.

For SOAP responses and PNR host lines, use `createAnonymizer` from `sabre-client/anonymize` and check
the result with `leaks()`. Automatic anonymization does not replace reading the diff: check every
fixture yourself.

**Keep the original, unanonymized responses outside the repository.** Never commit them, not even on
a branch you plan to squash.

## Publishing

Only the maintainer publishes. A pull request may prepare the version number and the CHANGELOG entry;
starting a publication, approving it and pushing the tag are up to the maintainer.

Releases go out from the [Publish workflow](.github/workflows/publish.yml) with npm
[trusted publishing](https://docs.npmjs.com/trusted-publishers) and provenance. There is no npm token
in the repository or in GitHub.

1. Merge the pull request that sets the version in `package.json` and `src/index.ts` and dates its
   CHANGELOG section.
2. In Actions, open **Publish** and choose **Run workflow** on `main`, with `publish`, the version and
   the dist-tag (`next` by default). If `main` has moved on since the release commit, push the
   `v<version>` tag on that commit first and run the workflow on the tag. Either way the commit must
   be on `main`.
3. Before approving the deployment to the `npm` environment, open the commit whose SHA ends the run
   title and check that it is the one you mean to release. A run executes the workflow and the scripts
   of its own commit, so its checks cannot vouch for that commit.
4. Check the result with `npm view sabre-client dist-tags`, and check the provenance with
   `npm view sabre-client@<version> dist.attestations` (it prints nothing for a version without it) or
   on the version's page on npmjs.com. Install the published version, and push the `v<version>` tag if
   it does not exist yet.

To move a published version to `latest`, run the same workflow with `promote`, that version and
`latest`.

`publish` never moves a dist-tag backwards. `promote` can, on purpose: it is how `next` or `latest`
goes back to an earlier version.

### When a run fails or waits

- Check `npm view sabre-client versions` first, to know whether the version went out.
- If it did not, and the cause is outside the repository (the trusted publisher settings, an outage),
  use **Re-run failed jobs**: it publishes the tarball that was already built. If the fix is a commit,
  start a new run.
- If it did, do not use **Re-run all jobs**: it stops at the first check because the version is
  already published.
- Only one run goes at a time, and a run waiting for approval holds its turn. Approve or cancel it
  before starting another: a newer pending run cancels the older pending one.

### One-time setup

In this order. npm does not validate a trusted publisher when you save it, and a new one expires if
nothing is published with it within two days, so do step 3 when a release is ready.

1. GitHub, **Settings → Environments → New environment**, named `npm`. Do it before the first run:
   a workflow that names a missing environment creates it with no protection.
   - **Required reviewers**: the maintainer. Leave **Prevent self-review** off, or a single
     maintainer cannot approve their own run.
   - **Deployment branches and tags → Selected branches and tags**: branch `main` and tag `v*`.
   - Turn off **Allow administrators to bypass configured protection rules**.
2. GitHub, **Settings → Rules → Rulesets**, two rulesets with enforcement status **Active**. Without
   them, anyone with write access can put a `v*` tag on any commit, or push to `main`.
   - **New tag ruleset**, target pattern `v*`: **Restrict creations**, **Restrict updates** and
     **Restrict deletions**. Add **Repository admin** to the bypass list, so that the maintainer can
     still push release tags.
   - **New branch ruleset**, target the default branch: **Require a pull request before merging**
     (with no required approvals, or a single maintainer cannot merge), **Block force pushes** and
     **Restrict deletions**. Leave its bypass list empty.
3. npmjs.com, **sabre-client → Settings → Trusted Publisher → GitHub Actions**:
   - Organization or user `CarlosIvanSoto`, repository `sabre`, workflow filename `publish.yml`,
     environment `npm`. All fields are case-sensitive.
   - Allowed actions: **`npm publish`** and **`npm dist-tag`**. Both are off by default.
   - Make the first run a `publish`: npm asks for a successful publication within those two days, and
     does not say that a `promote` counts.
4. After the first successful publication, npmjs.com, **Settings → Publishing access → Require
   two-factor authentication and disallow tokens**, and revoke any npm automation token that is left.

Renaming `publish.yml` or the environment breaks publishing until the trusted publisher is created
again.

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
| `npm run size:check` | Builds, then fails if a small utility gets heavier or imports the XML parser |

Before opening a pull request:

```sh
npm run lint && npm run check:portable && npm run typecheck && npm run build && npm test
```

CI also runs `api:check`, `size:check` and `lint:package`.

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

- Exported JSDoc and error messages are written in English. `test/language.test.ts` fails if Spanish
  comes back.
- Internal comments are written in Spanish. When you touch one, translate it to English.

## Documentation

- [README.md](README.md) and [README.es.md](README.es.md) are both complete. A change that affects
  what they describe updates **both in the same pull request**.
- Changes that users can notice get an entry under `[Unreleased]` in [CHANGELOG.md](CHANGELOG.md).
- Design decisions are recorded as ADRs and cited by ID (`ADR-NNN`) in code, issues and pull
  requests. [docs/decisions/](docs/decisions/README.md) has a short summary (in Spanish) of every ADR
  the repository cites; the full ADRs live in the private design wiki. If a change contradicts one,
  or needs a decision that does not exist yet, raise it in the issue first.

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

Only the maintainer publishes. A pull request may prepare the version number and the CHANGELOG entry.
Starting the workflow, approving its deployment, approving the staged version on npm, moving a
dist-tag and pushing the release tag are up to the maintainer. **An agent does not start the publish
workflow and does not approve anything**, neither the deployment on GitHub nor the staged version on
npm, even if it can use the maintainer's credentials. **The maintainer pushes the `v<version>` tag,
never an agent.**

Releases go out from the [Publish workflow](.github/workflows/publish.yml) with npm
[trusted publishing](https://docs.npmjs.com/trusted-publishers),
[staged publishing](https://docs.npmjs.com/staged-publishing) and provenance. The workflow does not
publish: it uploads the package with `npm stage publish`, and nobody can install it until the
maintainer approves it on npm with 2FA. There is no npm token in the repository or in GitHub.

1. Merge the pull request that sets the version in `package.json` and `src/index.ts` and dates its
   CHANGELOG section.
2. In Actions, open **Publish** and choose **Run workflow** on `main`, with the version and the
   dist-tag (`next` by default). If `main` has moved on since the release commit, push the
   `v<version>` tag on that commit first and run the workflow on the tag. Either way the commit must
   be on `main`. The workflow refuses a version that would move the dist-tag backwards.
3. Before approving the deployment to the `npm` environment, open the commit whose SHA ends the run
   title and check that it is the one you mean to release. A run executes the workflow and the scripts
   of its own commit, so its checks cannot vouch for that commit.
4. Approve the staged version, on npmjs.com (**Staged Packages** tab) or with npm 11.15.0 or later,
   logged in to your account. The log of the `stage` job shows its stage id.

   ```sh
   npm stage list sabre-client
   npm stage view <stage-id>
   npm stage download <stage-id>   # optional: the exact tarball that would be published
   npm stage approve <stage-id>    # asks for 2FA
   ```

5. Check the result with `npm view sabre-client dist-tags`, and check that the version's page on
   npmjs.com shows its provenance (`npm view sabre-client@<version> dist.attestations` prints nothing
   for a version without it). Install the published version, and push the `v<version>` tag if it does
   not exist yet.

The workflow only stages new versions. Once a version has been tested, move `latest` to it by hand,
with `npm dist-tag add sabre-client@<version> latest`. The same command takes `next` or `latest` back
to an earlier version.

### Staged versions

- The first check of the workflow reads the public registry, which does not list staged versions, so
  it cannot warn about them. `npm stage list sabre-client` shows them.
- A staged version holds its number: staging the same version again fails, at the last step of the
  run.
- To replace one (wrong commit, or wrong dist-tag, which cannot be changed after staging), reject it
  and start a new run. Reject it on npmjs.com or with `npm stage reject <stage-id>`; both ask for 2FA,
  and the staged tarball is deleted.
- The dist-tag is applied on approval, after the backwards check has run. With two versions waiting
  for the same dist-tag, approve the older one first or reject it: approving it last can move the tag
  back.

### When a run fails or waits

- Check `npm stage list sabre-client` and `npm view sabre-client versions` first, to know whether the
  version was staged or published.
- If it was not, and the cause is outside the repository (the trusted publisher settings, an outage),
  use **Re-run failed jobs**, but only if no other version has gone out since that run started: it
  stages the tarball that was already built and does not repeat the first check, so it could move a
  dist-tag backwards. If another version has gone out, or the fix is a commit, start a new run.
- The same applies to a run that has waited days for the deployment approval: if another version has
  gone out in the meantime, cancel it and start a new run.
- If it was, do not re-run: approve or reject the staged version.
- Only one run goes at a time, and a run waiting for the deployment approval holds its turn. Approve
  or cancel it before starting another: a newer pending run cancels the older pending one. Once the
  version is staged the run is over, even if the version is still waiting on npm.

### One-time setup

In this order. npm does not validate a trusted publisher when you save it, and a new one expires if
nothing is published with it within two days. npm does not say whether staging a version counts, so do
step 3 when a release is ready, and stage **and approve** that release within those two days.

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
     (with no required approvals, or a single maintainer cannot merge), **Require status checks to
     pass** with `test (22)`, `test (24)`, `lint` and `package`, **Block force pushes** and
     **Restrict deletions**. Leave its bypass list empty.
3. npmjs.com, **sabre-client → Settings → Trusted Publisher → GitHub Actions**:
   - Organization or user `CarlosIvanSoto`, repository `sabre`, workflow filename `publish.yml`,
     environment `npm`. All fields are case-sensitive.
   - Allowed actions: only `npm stage publish`, which is always allowed. Leave **`npm publish`** and
     **`npm dist-tag`** off: with either one on, a workflow run could change what people install with
     no 2FA approval.
4. After the first successful publication, npmjs.com, **Settings → Publishing access → Require
   two-factor authentication and disallow tokens**, and revoke any npm automation token that is left.

Renaming `publish.yml` or the environment breaks publishing until the trusted publisher is created
again.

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
the tag, `npm publish` and `npm dist-tag` are run by the maintainer.
